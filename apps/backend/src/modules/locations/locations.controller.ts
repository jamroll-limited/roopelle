import { BadRequestException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { fromMinor, PERMISSIONS as P, stationInputSchema, stationUpdateSchema, toMinor, zoneInputSchema, zoneStationsSchema, type LocationDivisionDTO } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { dup, pageQuery } from '../admin/admin-catalog.controller.js';
import { resolveStation } from '../cart/shipping.js';
import { assertAssignable, resolvePartners } from '../delivery/partners.js';

const stationQuery = pageQuery.pick({ q: true, page: true }).extend({
  perPage: z.coerce.number().int().min(1).max(200).default(50),
  divisionId: z.string().max(64).optional(),
  districtId: z.string().max(64).optional(),
  /** A Zone id, or `none` for Police stations that are priced by the fallback Zone. */
  zoneId: z.string().max(64).optional(),
});
type PartnerRef = { id: string; name: string; isActive: boolean } | null;
const partnerSelect = { select: { id: true, name: true, isActive: true } } as const;
const zoneRow = (z: { id: string; name: string; charge: { toString(): string }; freeOverAmount: { toString(): string } | null; estimatedDays: string | null; codAllowed: boolean; isFallback: boolean; deliveryPartnerId: string | null; deliveryPartner: PartnerRef }, stationCount: number) =>
  ({ id: z.id, name: z.name, charge: fromMinor(toMinor(z.charge)), freeOverAmount: z.freeOverAmount === null ? null : fromMinor(toMinor(z.freeOverAmount)), estimatedDays: z.estimatedDays, codAllowed: z.codAllowed, isFallback: z.isFallback, stationCount, deliveryPartnerId: z.deliveryPartnerId, deliveryPartner: z.deliveryPartner });

@Controller()
export class LocationsController {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService, private readonly redis: RedisService) {}
  private log(req: AppRequest, action: string, type: string, id: string | null, after?: unknown) { return this.audit.log(req.user!.id, action, type, id, undefined, after, req.ip); }

  /** Division > District > active Police stations, for the address pickers. */
  @Get('locations') tree(): Promise<LocationDivisionDTO[]> {
    return this.redis.cached(['locations'], 'tree', 600, () => this.db.division.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, districts: { orderBy: { name: 'asc' }, select: { id: true, name: true, stations: { where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } } } } } }));
  }

  /* ---------- Police stations ---------- */
  @RequirePermission(P.LOCATION_MANAGE) @Get('admin/locations/districts') async districts() {
    const rows = await this.db.district.findMany({ orderBy: [{ division: { name: 'asc' } }, { name: 'asc' }], select: { id: true, name: true, division: { select: { id: true, name: true } }, _count: { select: { stations: true } } } });
    return rows.map(({ _count, ...d }) => ({ ...d, stationCount: _count.stations }));
  }

  @RequirePermission(P.LOCATION_MANAGE) @Get('admin/locations/stations') async stations(@ZQuery(stationQuery) q: z.infer<typeof stationQuery>) {
    const where: Prisma.PoliceStationWhereInput = {
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { bnName: { contains: q.q, mode: 'insensitive' } }, { district: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
      ...(q.districtId ? { districtId: q.districtId } : q.divisionId ? { district: { divisionId: q.divisionId } } : {}),
      ...(q.zoneId ? { zoneId: q.zoneId === 'none' ? null : q.zoneId } : {}),
    };
    const [zones, total, rows] = await Promise.all([
      this.db.zone.findMany(),
      this.db.policeStation.count({ where }),
      this.db.policeStation.findMany({ where, orderBy: [{ district: { name: 'asc' } }, { name: 'asc' }], skip: (q.page - 1) * q.perPage, take: q.perPage, include: { district: { select: { id: true, name: true, division: { select: { id: true, name: true } } } }, zone: { select: { id: true, name: true } }, deliveryPartner: partnerSelect } }),
    ]);
    const assigned = await resolvePartners(this.db, rows, zones);
    const ids = (pick: (s: (typeof rows)[number]) => number | null) => [...new Set(rows.flatMap((s) => pick(s) ?? []))];
    const [cities, pZones, areas] = await Promise.all([
      this.db.pathaoCity.findMany({ where: { id: { in: ids((s) => s.pathaoCityId) } } }),
      this.db.pathaoZone.findMany({ where: { id: { in: ids((s) => s.pathaoZoneId) } } }),
      this.db.pathaoArea.findMany({ where: { id: { in: ids((s) => s.pathaoAreaId) } } }),
    ]);
    const names = (list: { id: number; name: string }[]) => new Map(list.map((x) => [x.id, x.name]));
    const [cityName, zoneName, areaName] = [names(cities), names(pZones), names(areas)];
    const items = rows.map((s, i) => {
      const price = resolveStation(s, zones);
      return {
        id: s.id, name: s.name, bnName: s.bnName, kind: s.kind, isActive: s.isActive, district: s.district, zone: s.zone, chargeOverride: s.chargeOverride === null ? null : fromMinor(toMinor(s.chargeOverride)), effectiveCharge: price ? fromMinor(price.baseMinor) : null, chargeSource: price?.source ?? null, pricedBy: price?.zone.name ?? null, deliveryPartnerId: s.deliveryPartnerId, deliveryPartner: s.deliveryPartner, assignedPartner: assigned[i],
        pathao: { cityId: s.pathaoCityId, zoneId: s.pathaoZoneId, areaId: s.pathaoAreaId, cityName: s.pathaoCityId ? cityName.get(s.pathaoCityId) ?? null : null, zoneName: s.pathaoZoneId ? zoneName.get(s.pathaoZoneId) ?? null : null, areaName: s.pathaoAreaId ? areaName.get(s.pathaoAreaId) ?? null : null },
      };
    });
    return { items, total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }

  @RequirePermission(P.LOCATION_MANAGE) @Post('admin/locations/stations') async createStation(@ZBody(stationInputSchema) b: z.infer<typeof stationInputSchema>, @Req() req: AppRequest) {
    if (!(await this.db.district.count({ where: { id: b.districtId } }))) throw new BadRequestException('Choose a district');
    const s = await this.db.policeStation.create({ data: { districtId: b.districtId, name: b.name, bnName: b.bnName ?? null, kind: 'CUSTOM' } }).catch((e) => { throw dup(e); });
    await this.log(req, 'station.create', 'PoliceStation', s.id, s);
    await this.redis.invalidate('locations');
    return s;
  }

  @RequirePermission(P.LOCATION_MANAGE) @Patch('admin/locations/stations/:id') async updateStation(@Param('id') id: string, @ZBody(stationUpdateSchema) b: z.infer<typeof stationUpdateSchema>, @Req() req: AppRequest) {
    if (b.pathaoCityId !== undefined) await this.assertPathaoMapping(b.pathaoCityId ?? null, b.pathaoZoneId ?? null, b.pathaoAreaId ?? null);
    if (b.zoneId) {
      const zone = await this.db.zone.findUnique({ where: { id: b.zoneId }, select: { isFallback: true } });
      if (!zone) throw new BadRequestException('This Zone does not exist');
      if (zone.isFallback) throw new BadRequestException('Police stations without a Zone are already priced by the fallback Zone');
    }
    if (b.deliveryPartnerId) await assertAssignable(this.db, b.deliveryPartnerId, (await this.db.policeStation.findUnique({ where: { id }, select: { deliveryPartnerId: true } }))?.deliveryPartnerId ?? null);
    const s = await this.db.policeStation.update({ where: { id }, data: b }).catch((e) => { throw dup(e); });
    await this.log(req, 'station.update', 'PoliceStation', id, b);
    await this.redis.invalidate('locations');
    return s;
  }

  /** A mapping is a stored Pathao city, one of its zones, and optionally one of that zone's areas; or nothing at all. */
  private async assertPathaoMapping(cityId: number | null, zoneId: number | null, areaId: number | null) {
    if (cityId === null && zoneId === null && areaId === null) return;
    if (cityId === null || zoneId === null) throw new BadRequestException('Choose the Pathao city and zone (the area is optional)');
    const zone = await this.db.pathaoZone.findUnique({ where: { id: zoneId }, select: { cityId: true } });
    if (!zone) throw new BadRequestException('This Pathao zone is not in the stored lists. Fetch the Pathao locations first');
    if (zone.cityId !== cityId) throw new BadRequestException('This Pathao zone is not in that Pathao city');
    if (areaId !== null && (await this.db.pathaoArea.findUnique({ where: { id: areaId }, select: { zoneId: true } }))?.zoneId !== zoneId) throw new BadRequestException('This Pathao area is not in that Pathao zone');
  }

  /* ---------- Zones ---------- */
  @RequirePermission(P.LOCATION_MANAGE) @Get('admin/zones') async zones() {
    const rows = await this.db.zone.findMany({ orderBy: [{ isFallback: 'asc' }, { createdAt: 'asc' }, { name: 'asc' }], include: { _count: { select: { stations: true } }, deliveryPartner: partnerSelect } });
    return rows.map(({ _count, ...z }) => zoneRow(z, _count.stations));
  }

  @RequirePermission(P.LOCATION_MANAGE) @Post('admin/zones') async createZone(@ZBody(zoneInputSchema) b: z.infer<typeof zoneInputSchema>, @Req() req: AppRequest) {
    const z = await this.db.$transaction(async (tx) => {
      await assertAssignable(tx, b.deliveryPartnerId, null);
      if (b.isFallback) await this.demoteFallback(tx, null);
      return tx.zone.create({ data: b, include: { deliveryPartner: partnerSelect } });
    }).catch((e) => { throw dup(e); });
    await this.log(req, 'zone.create', 'Zone', z.id, z);
    return zoneRow(z, 0);
  }

  @RequirePermission(P.LOCATION_MANAGE) @Put('admin/zones/:id') async updateZone(@Param('id') id: string, @ZBody(zoneInputSchema) b: z.infer<typeof zoneInputSchema>, @Req() req: AppRequest) {
    const z = await this.db.$transaction(async (tx) => {
      const cur = await tx.zone.findUnique({ where: { id } });
      if (!cur) throw new NotFoundException();
      await assertAssignable(tx, b.deliveryPartnerId, cur.deliveryPartnerId);
      if (cur.isFallback && !b.isFallback) throw new BadRequestException('There must always be a fallback Zone. Make another Zone the fallback instead.');
      if (b.isFallback && !cur.isFallback) {
        await this.demoteFallback(tx, id);
        await tx.policeStation.updateMany({ where: { zoneId: id }, data: { zoneId: null } });
      }
      return tx.zone.update({ where: { id }, data: b, include: { deliveryPartner: partnerSelect } });
    }).catch((e) => { throw dup(e); });
    await this.log(req, 'zone.update', 'Zone', id, z);
    return zoneRow(z, await this.db.policeStation.count({ where: { zoneId: id } }));
  }

  @RequirePermission(P.LOCATION_MANAGE) @Delete('admin/zones/:id') async deleteZone(@Param('id') id: string, @Req() req: AppRequest) {
    const z = await this.db.zone.findUnique({ where: { id } });
    if (!z) throw new NotFoundException();
    if (z.isFallback) throw new BadRequestException('The fallback Zone cannot be deleted. Make another Zone the fallback first.');
    await this.db.zone.delete({ where: { id } });
    await this.log(req, 'zone.delete', 'Zone', id, z);
    return { ok: true };
  }

  /** Moves Police stations (or every station of a district) into this Zone. A station is in at most one Zone. */
  @RequirePermission(P.LOCATION_MANAGE) @Post('admin/zones/:id/stations') async addStations(@Param('id') id: string, @ZBody(zoneStationsSchema) b: z.infer<typeof zoneStationsSchema>, @Req() req: AppRequest) {
    const z = await this.db.zone.findUnique({ where: { id }, select: { isFallback: true } });
    if (!z) throw new NotFoundException();
    if (z.isFallback) throw new BadRequestException('The fallback Zone prices every Police station that has no Zone. Remove stations from their Zone instead.');
    const r = await this.db.policeStation.updateMany({ where: b.districtId ? { districtId: b.districtId } : { id: { in: b.stationIds } }, data: { zoneId: id } });
    await this.log(req, 'zone.stations.add', 'Zone', id, b);
    return { moved: r.count };
  }

  @RequirePermission(P.LOCATION_MANAGE) @Delete('admin/zones/:id/stations') async removeStations(@Param('id') id: string, @ZBody(zoneStationsSchema) b: z.infer<typeof zoneStationsSchema>, @Req() req: AppRequest) {
    if (!(await this.db.zone.count({ where: { id } }))) throw new NotFoundException();
    const r = await this.db.policeStation.updateMany({ where: { zoneId: id, ...(b.districtId ? { districtId: b.districtId } : { id: { in: b.stationIds } }) }, data: { zoneId: null } });
    await this.log(req, 'zone.stations.remove', 'Zone', id, b);
    return { removed: r.count };
  }

  /** Only one Zone is the fallback (partial unique index): the old one is demoted before another is promoted. */
  private demoteFallback(tx: Prisma.TransactionClient, except: string | null) {
    return tx.zone.updateMany({ where: { isFallback: true, ...(except ? { id: { not: except } } : {}) }, data: { isFallback: false } });
  }
}
