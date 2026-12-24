import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { addressSchema, BD_PHONE_REGEX, CUSTOMER_TAGS, customerUpdateSchema, normalizeBdPhone, PERMISSIONS as P, type AddressInput } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { pageQuery } from '../admin/admin-catalog.controller.js';
import { CustomersService } from './customers.service.js';

const SORTS = {
  orders: Prisma.sql`u."ordersCount"`, delivered: Prisma.sql`u."deliveredCount"`, returned: Prisma.sql`u."returnedCount"`, rejected: Prisma.sql`u."rejectedCount"`,
  totalSpent: Prisma.sql`u."totalSpent"`, lastOrderAt: Prisma.sql`u."lastOrderAt"`, createdAt: Prisma.sql`u."createdAt"`, name: Prisma.sql`u.name`,
  successRate: Prisma.sql`u."deliveredCount"::numeric / NULLIF(u."deliveredCount" + u."returnedCount", 0)`,
  returnRate: Prisma.sql`u."returnedCount"::numeric / NULLIF(u."ordersCount", 0)`,
};
const customerQuery = pageQuery.extend({
  tag: z.enum(CUSTOMER_TAGS).optional().catch(undefined),
  divisionId: z.string().max(64).optional(),
  districtId: z.string().max(64).optional(),
  policeStationId: z.string().max(64).optional(),
  sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS, ...(keyof typeof SORTS)[]]).catch('createdAt'),
  dir: z.enum(['asc', 'desc']).catch('desc'),
});
const phoneBody = z.object({ phone: z.string().trim().min(1).max(30) });
const COUNTS = { tag: true, ordersCount: true, deliveredCount: true, returnedCount: true, rejectedCount: true, totalSpent: true, lastOrderAt: true } as const;
type ListedCustomer = Pick<User, 'id' | 'name' | 'email' | 'phone' | 'status' | 'createdAt' | keyof typeof COUNTS> & { registered: boolean; policeStation: string | null; district: string | null };

/** Success = delivered of those that were delivered or returned; return rate = returned of all orders. Whole percents, null with no data. */
export function rates(u: { ordersCount: number; deliveredCount: number; returnedCount: number }) {
  const finished = u.deliveredCount + u.returnedCount;
  return { successRate: finished ? Math.round((u.deliveredCount / finished) * 100) : null, returnRate: u.ordersCount ? Math.round((u.returnedCount / u.ordersCount) * 100) : null };
}

@Controller('admin/customers')
export class CustomersController {
  constructor(private readonly db: PrismaService, private readonly customers: CustomersService, private readonly audit: AuditService) {}
  private log(req: AppRequest, action: string, id: string, after?: unknown) { return this.audit.log(req.user!.id, action, 'User', id, undefined, after, req.ip); }
  private async mustExist(id: string) { if (!(await this.db.user.count({ where: { id, isStaff: false } }))) throw new NotFoundException(); }

  @RequirePermission(P.CUSTOMER_VIEW) @Get() async list(@ZQuery(customerQuery) q: z.infer<typeof customerQuery>) {
    const filters = [Prisma.sql`NOT u."isStaff"`];
    if (q.status === 'ACTIVE' || q.status === 'DISABLED') filters.push(Prisma.sql`u.status = ${q.status}::"UserStatus"`);
    if (q.tag) filters.push(Prisma.sql`u.tag = ${q.tag}::"CustomerTag"`);
    if (q.q) {
      const term = `%${q.q.replace(/[\\%_]/g, '\\$&')}%`; const digits = normalizeBdPhone(q.q);
      const phone = digits ? Prisma.sql`OR u.phone LIKE ${`%${digits}%`} OR EXISTS (SELECT 1 FROM "CustomerPhone" cp WHERE cp."userId" = u.id AND cp."phoneKey" LIKE ${`%${digits}%`})` : Prisma.empty;
      filters.push(Prisma.sql`(u.name ILIKE ${term} OR u.email ILIKE ${term} ${phone})`);
    }
    // Match every saved or shipped address, independently of the single area displayed on this page.
    if (q.policeStationId || q.districtId || q.divisionId) {
      const station: Prisma.Sql[] = [];
      if (q.policeStationId) station.push(Prisma.sql`s.id = ${q.policeStationId}`);
      if (q.districtId) station.push(Prisma.sql`s."districtId" = ${q.districtId}`);
      if (q.divisionId) station.push(Prisma.sql`d."divisionId" = ${q.divisionId}`);
      filters.push(Prisma.sql`u.id IN (
        WITH area AS (SELECT s.id FROM "PoliceStation" s JOIN "District" d ON d.id = s."districtId" WHERE ${Prisma.join(station, ' AND ')})
        SELECT a."userId" FROM "Address" a JOIN area ON area.id = a."policeStationId"
        UNION ALL SELECT o."userId" FROM "Order" o JOIN "OrderAddress" a ON a."orderId" = o.id AND a.type = 'SHIPPING' JOIN area ON area.id = a."policeStationId"
      )`);
    }
    const where = Prisma.join(filters, ' AND ');
    const orderBy = Prisma.sql`${SORTS[q.sort]} ${q.dir === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`} NULLS LAST, u.id`;
    // Rank by the unrounded fractions; fetch addresses only for the requested page.
    const [[{ total }], rows] = await Promise.all([
      this.db.$queryRaw<{ total: number }[]>(Prisma.sql`SELECT count(*)::int AS total FROM "User" u WHERE ${where}`),
      this.db.$queryRaw<ListedCustomer[]>(Prisma.sql`
        WITH page AS (
          SELECT u.id, u.name, u.email, u.phone, u.status::text, u."createdAt", u.tag::text, u."ordersCount", u."deliveredCount", u."returnedCount",
            u."rejectedCount", u."totalSpent", u."lastOrderAt", u."passwordHash" IS NOT NULL AS registered
          FROM "User" u WHERE ${where} ORDER BY ${orderBy} LIMIT ${q.perPage} OFFSET ${(q.page - 1) * q.perPage}
        )
        SELECT u.*, s.name AS "policeStation", COALESCE(d.name, shipped.district, saved.district) AS district
        FROM page u
        LEFT JOIN LATERAL (
          SELECT a."policeStationId", a.district FROM "Order" o LEFT JOIN "OrderAddress" a ON a."orderId" = o.id AND a.type = 'SHIPPING'
          WHERE o."userId" = u.id ORDER BY o."placedAt" DESC, o.number DESC LIMIT 1
        ) shipped ON true
        LEFT JOIN LATERAL (
          SELECT a."policeStationId", a.district FROM "Address" a WHERE a."userId" = u.id AND shipped."policeStationId" IS NULL
          ORDER BY a."isDefaultShipping" DESC, a."createdAt" DESC, a.id DESC LIMIT 1
        ) saved ON true
        LEFT JOIN "PoliceStation" s ON s.id = COALESCE(shipped."policeStationId", saved."policeStationId")
        LEFT JOIN "District" d ON d.id = s."districtId" ORDER BY ${orderBy}`),
    ]);
    return { items: rows.map((u) => ({ ...u, ...rates(u) })), total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }

  /** Legacy Customers that share a phone. They are never merged automatically; change the phone on all but one so the last row becomes the owner of the number. */
  @RequirePermission(P.CUSTOMER_VIEW) @Get('duplicates') async duplicates() {
    const rows = await this.db.user.findMany({ where: { isStaff: false, phoneKey: null, phone: { not: null } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, email: true, phone: true, status: true, createdAt: true, ordersCount: true } });
    const byPhone = new Map<string, typeof rows>();
    for (const r of rows) if (BD_PHONE_REGEX.test(r.phone!)) byPhone.set(r.phone!, [...(byPhone.get(r.phone!) ?? []), r]);
    return [...byPhone].filter(([, c]) => c.length > 1).map(([phone, customers]) => ({ phone, customers }));
  }

  @RequirePermission(P.CUSTOMER_VIEW) @Get(':id') async one(@Param('id') id: string) {
    const u = await this.db.user.findFirst({
      where: { id, isStaff: false },
      select: {
        id: true, name: true, email: true, phone: true, status: true, smsOptOut: true, createdAt: true, lastLoginAt: true, ...COUNTS,
        extraPhones: { orderBy: { createdAt: 'asc' }, select: { id: true, phoneKey: true } },
        addresses: { orderBy: { createdAt: 'desc' }, include: { policeStation: { select: { id: true, name: true, district: { select: { id: true, name: true, divisionId: true } } } } } },
        orders: { orderBy: { placedAt: 'desc' }, take: 50, select: { id: true, number: true, status: true, grandTotal: true, placedAt: true } },
      },
    });
    if (!u) throw new NotFoundException();
    return { ...u, ...rates(u) };
  }

  @RequirePermission(P.CUSTOMER_EDIT) @Patch(':id') async update(@Param('id') id: string, @ZBody(customerUpdateSchema) b: z.infer<typeof customerUpdateSchema>, @Req() req: AppRequest) {
    await this.mustExist(id);
    if (b.name !== undefined || b.phone !== undefined) await this.customers.update(id, b);
    if (b.status) {
      await this.db.user.update({ where: { id }, data: { status: b.status } });
      if (b.status === 'DISABLED') await this.db.session.deleteMany({ where: { userId: id } });
    }
    if (b.smsOptOut !== undefined) await this.db.user.update({ where: { id }, data: { smsOptOut: b.smsOptOut } });
    await this.log(req, b.status && b.name === undefined && b.phone === undefined && b.smsOptOut === undefined ? 'customer.status' : 'customer.update', id, b);
    return this.db.user.findUniqueOrThrow({ where: { id }, select: { id: true, name: true, phone: true, status: true, smsOptOut: true } });
  }

  /** Other numbers the same person orders from; an order on any of them counts for this Customer. */
  @RequirePermission(P.CUSTOMER_EDIT) @Post(':id/phones') async addPhone(@Param('id') id: string, @ZBody(phoneBody) b: z.infer<typeof phoneBody>, @Req() req: AppRequest) {
    const phones = await this.customers.addPhone(id, b.phone);
    await this.log(req, 'customer.phone', id, { added: b.phone });
    return phones;
  }
  @RequirePermission(P.CUSTOMER_EDIT) @HttpCode(204) @Delete(':id/phones/:phoneId') async removePhone(@Param('id') id: string, @Param('phoneId') phoneId: string, @Req() req: AppRequest) {
    await this.mustExist(id);
    await this.customers.removePhone(id, phoneId);
    await this.log(req, 'customer.phone', id, { removed: phoneId });
  }
  @RequirePermission(P.CUSTOMER_EDIT) @Post(':id/addresses') async addAddress(@Param('id') id: string, @ZBody(addressSchema) b: AddressInput, @Req() req: AppRequest) {
    await this.mustExist(id);
    const a = await this.customers.addAddress(id, b);
    await this.log(req, 'customer.address', id, { added: a.id });
    return a;
  }
  @RequirePermission(P.CUSTOMER_EDIT) @Put(':id/addresses/:addressId') async updateAddress(@Param('id') id: string, @Param('addressId') addressId: string, @ZBody(addressSchema) b: AddressInput, @Req() req: AppRequest) {
    await this.mustExist(id);
    const a = await this.customers.updateAddress(id, addressId, b);
    await this.log(req, 'customer.address', id, { updated: addressId });
    return a;
  }
  @RequirePermission(P.CUSTOMER_EDIT) @HttpCode(204) @Delete(':id/addresses/:addressId') async removeAddress(@Param('id') id: string, @Param('addressId') addressId: string, @Req() req: AppRequest) {
    await this.mustExist(id);
    await this.customers.removeAddress(id, addressId);
    await this.log(req, 'customer.address', id, { removed: addressId });
  }
}
