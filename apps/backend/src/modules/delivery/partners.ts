import { BadRequestException } from '@nestjs/common';
import type { PartnerKind, PartnerSource, StationPartnerDTO } from '@roopelle/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Tx } from '../../infra/prisma.service.js';
import { resolveStation, type ZoneLike } from '../cart/shipping.js';

export const DELIVERY_MAN_ROLE = 'DELIVERY_MAN';

/**
 * A Delivery partner that can take new assignments: switched on and, for an in-house partner, still an active Employee who holds the
 * Delivery man Role. Deactivated partners (and partners whose Employee left) keep their history but fall out of every lookup and picker.
 */
export const assignablePartner: Prisma.DeliveryPartnerWhereInput = {
  isActive: true,
  OR: [{ kind: 'COURIER' }, { employee: { status: 'ACTIVE', isStaff: true, roles: { some: { role: { name: DELIVERY_MAN_ROLE } } } } }],
};

export interface PartnerPick { partnerId: string; source: PartnerSource }
type StationLike = { zoneId: string | null; deliveryPartnerId: string | null };
type PartnerZone = ZoneLike & { deliveryPartnerId: string | null };

/**
 * Which Delivery partner carries to a Police station, resolved like the delivery charge (resolveStation picks the Zone):
 * the station's own override, else its Zone's default, where a station without a Zone uses the fallback Zone. A partner that is not
 * assignable is skipped, so a deactivated override hands the station back to its Zone's default and a deactivated default leaves it unassigned.
 */
export function resolvePartner<Z extends PartnerZone>(station: StationLike, zones: Z[], assignable: ReadonlySet<string>): PartnerPick | null {
  if (station.deliveryPartnerId && assignable.has(station.deliveryPartnerId)) return { partnerId: station.deliveryPartnerId, source: 'station' };
  const price = resolveStation({ zoneId: station.zoneId, chargeOverride: null }, zones);
  const id = price?.zone.deliveryPartnerId;
  return price && id && assignable.has(id) ? { partnerId: id, source: price.source } : null;
}

/** The ids among `ids` that can take new assignments. */
export async function assignableIds(db: Tx, ids: (string | null | undefined)[]): Promise<Set<string>> {
  const wanted = [...new Set(ids.filter((i): i is string => !!i))];
  if (!wanted.length) return new Set();
  return new Set((await db.deliveryPartner.findMany({ where: { id: { in: wanted }, ...assignablePartner }, select: { id: true } })).map((p) => p.id));
}

/** The partner of every station in `stations`, in the same order, for the zones already loaded. One query for eligibility, one for names. */
export async function resolvePartners<Z extends PartnerZone>(db: Tx, stations: StationLike[], zones: Z[]): Promise<(StationPartnerDTO | null)[]> {
  const assignable = await assignableIds(db, [...stations.map((s) => s.deliveryPartnerId), ...zones.map((z) => z.deliveryPartnerId)]);
  const picks = stations.map((s) => resolvePartner(s, zones, assignable));
  const named = new Map((await db.deliveryPartner.findMany({ where: { id: { in: [...new Set(picks.flatMap((p) => (p ? [p.partnerId] : [])))] } }, select: { id: true, name: true, kind: true } })).map((p) => [p.id, p]));
  return picks.map((p) => { const n = p && named.get(p.partnerId); return p && n ? { partner: { id: n.id, name: n.name, kind: n.kind as PartnerKind }, source: p.source } : null; });
}

/** The one lookup: who delivers to this Police station, and from which level. Null when nobody is assigned or the station does not exist. */
export async function partnerForStation(db: Tx, stationId: string): Promise<StationPartnerDTO | null> {
  const station = await db.policeStation.findUnique({ where: { id: stationId }, select: { zoneId: true, deliveryPartnerId: true } });
  if (!station) return null;
  return (await resolvePartners(db, [station], await db.zone.findMany()))[0];
}

/** A new assignment must name a partner that exists and can take work; keeping the one already set is always allowed. */
export async function assertAssignable(db: Tx, id: string | null | undefined, current: string | null): Promise<void> {
  if (!id || id === current) return;
  if (!(await assignableIds(db, [id])).has(id)) throw new BadRequestException('Choose an active Delivery partner');
}
