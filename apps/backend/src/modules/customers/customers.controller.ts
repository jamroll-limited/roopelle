import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { addressSchema, BD_PHONE_REGEX, CUSTOMER_TAGS, customerUpdateSchema, normalizeBdPhone, PERMISSIONS as P, type AddressInput } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { pageQuery } from '../admin/admin-catalog.controller.js';
import { customerAreaWhere, CustomersService } from './customers.service.js';

const SORTS = { orders: 'ordersCount', delivered: 'deliveredCount', returned: 'returnedCount', rejected: 'rejectedCount', totalSpent: 'totalSpent', lastOrderAt: 'lastOrderAt', createdAt: 'createdAt', name: 'name' } as const;
const customerQuery = pageQuery.extend({
  tag: z.enum(CUSTOMER_TAGS).optional().catch(undefined),
  divisionId: z.string().max(64).optional(),
  districtId: z.string().max(64).optional(),
  policeStationId: z.string().max(64).optional(),
  sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS, ...(keyof typeof SORTS)[]]).catch('createdAt'),
  dir: z.enum(['asc', 'desc']).catch('desc'),
});
const COUNTS = { tag: true, ordersCount: true, deliveredCount: true, returnedCount: true, rejectedCount: true, totalSpent: true, lastOrderAt: true } as const;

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
    const digits = q.q ? normalizeBdPhone(q.q) : '';
    const where: Prisma.UserWhereInput = {
      isStaff: false,
      ...(q.status === 'ACTIVE' || q.status === 'DISABLED' ? { status: q.status } : {}),
      ...(q.tag ? { tag: q.tag } : {}),
      AND: [
        ...(q.q ? [{ OR: [{ name: { contains: q.q, mode: 'insensitive' as const } }, { email: { contains: q.q, mode: 'insensitive' as const } }, ...(digits ? [{ phone: { contains: digits } }] : [])] }] : []),
        // The area is where the Customer saved an address or where one of their orders was shipped.
        ...customerAreaWhere(q),
      ],
    };
    const field = SORTS[q.sort];
    const orderBy: Prisma.UserOrderByWithRelationInput[] = [{ [field]: field === 'lastOrderAt' ? { sort: q.dir, nulls: 'last' } : q.dir }, { id: 'asc' }];
    const [total, rows] = await Promise.all([
      this.db.user.count({ where }),
      this.db.user.findMany({ where, orderBy, skip: (q.page - 1) * q.perPage, take: q.perPage, select: { id: true, name: true, email: true, phone: true, status: true, createdAt: true, ...COUNTS } }),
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
