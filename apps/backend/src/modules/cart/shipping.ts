import { toMinor } from '@roopelle/shared';
import type { Tx } from '../../infra/prisma.service.js';

type Money = { toString(): string };
/** The Zone columns the resolver reads; a Prisma `Zone` row fits. */
export interface ZoneLike { id: string; name: string; charge: Money; freeOverAmount: Money | null; estimatedDays: string | null; codAllowed: boolean; isFallback: boolean }
export type ChargeSource = 'station' | 'zone' | 'fallback';
export interface StationPrice<Z extends ZoneLike = ZoneLike> { zone: Z; baseMinor: number; source: ChargeSource }

/** What a customer pays for delivery. `baseMinor` is the charge before any free-delivery rule, `costMinor` what is added to the total. */
export interface Charge { zoneId: string; zoneName: string; source: ChargeSource; baseMinor: number; costMinor: number; freeOverMinor: number | null; estimatedDays: string | null; codAllowed: boolean }
export interface DeliveryZone { id: string; name: string; costMinor: number; isSelected: boolean }

/** The one pricing rule for a Police station: its own override, else its Zone's charge, else the fallback Zone's charge. A station's Zone supplies free-over, estimate and COD even when the station overrides the charge. */
export function resolveStation<Z extends ZoneLike>(station: { zoneId: string | null; chargeOverride: Money | null }, zones: Z[]): StationPrice<Z> | null {
  const fallback = zones.find((z) => z.isFallback);
  const own = station.zoneId ? zones.find((z) => z.id === station.zoneId) : undefined;
  const zone = own ?? fallback;
  if (!zone) return null;
  if (station.chargeOverride !== null) return { zone, baseMinor: toMinor(station.chargeOverride), source: 'station' };
  return { zone, baseMinor: toMinor(zone.charge), source: own && !own.isFallback ? 'zone' : 'fallback' };
}

/**
 * The single place delivery is priced. A selected active Police station decides (see resolveStation). With only a district, its stations'
 * shared Zone applies, otherwise the fallback Zone. Without either, no charge is chosen yet. Free when a coupon gives free delivery or the
 * order total reaches the Zone's free-over amount.
 */
export async function delivery(db: Tx, where: { district: string | null; policeStationId: string | null }, subtotalMinor: number, freeShipping = false): Promise<{ charge: Charge | null; zones: DeliveryZone[] }> {
  const priced = (await db.zone.findMany({ orderBy: [{ isFallback: 'asc' }, { createdAt: 'asc' }, { name: 'asc' }] })).map((zone) => {
    const freeOverMinor = zone.freeOverAmount === null ? null : toMinor(zone.freeOverAmount);
    return { zone, freeOverMinor, isFree: freeShipping || (freeOverMinor !== null && subtotalMinor >= freeOverMinor) };
  });
  const zones = priced.map((p) => p.zone);
  let price: StationPrice | null = null;
  const station = where.policeStationId ? await db.policeStation.findFirst({ where: { id: where.policeStationId, isActive: true }, select: { zoneId: true, chargeOverride: true } }) : null;
  if (station) price = resolveStation(station, zones);
  else if (where.district?.trim()) {
    const rows = await db.policeStation.findMany({ where: { isActive: true, district: { name: { equals: where.district.trim(), mode: 'insensitive' } } }, select: { zoneId: true } });
    const shared = rows.length && rows.every((r) => r.zoneId === rows[0].zoneId) ? zones.find((z) => z.id === rows[0].zoneId && !z.isFallback) : undefined;
    price = resolveStation({ zoneId: shared?.id ?? null, chargeOverride: null }, zones);
  }
  const hit = price && priced.find((p) => p.zone.id === price.zone.id)!;
  const charge: Charge | null = price && hit && { zoneId: price.zone.id, zoneName: price.zone.name, source: price.source, baseMinor: price.baseMinor, costMinor: hit.isFree ? 0 : price.baseMinor, freeOverMinor: hit.freeOverMinor, estimatedDays: price.zone.estimatedDays, codAllowed: price.zone.codAllowed };
  const deliveryZones = priced.map(({ zone, isFree }) => {
    const isSelected = zone.id === charge?.zoneId;
    const costMinor = isSelected ? charge.costMinor : isFree ? 0 : toMinor(zone.charge);
    return { id: zone.id, name: zone.name, costMinor, isSelected };
  });
  return { charge, zones: deliveryZones };
}

export interface Packaging { id: string; name: string; imageUrl: string | null; priceMinor: number; costMinor: number; freeOverMinor: number | null; features: string[] }
export async function packagingOptions(db: Tx, subtotalMinor: number): Promise<Packaging[]> {
  const rows = await db.packagingOption.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  return rows.map((p) => {
    const priceMinor = toMinor(p.price); const freeOverMinor = p.freeOverAmount ? toMinor(p.freeOverAmount) : null;
    return { id: p.id, name: p.name, imageUrl: p.imageUrl, priceMinor, costMinor: freeOverMinor !== null && subtotalMinor >= freeOverMinor ? 0 : priceMinor, freeOverMinor, features: p.features };
  });
}
