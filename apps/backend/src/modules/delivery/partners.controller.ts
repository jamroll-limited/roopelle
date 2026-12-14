import { BadRequestException, ConflictException, Controller, Get, NotFoundException, Param, Post, Put, Req } from '@nestjs/common';
import { PERMISSIONS as P, partnerInputSchema, partnerUpdateSchema, type DeliveryPartnerDTO, type StationPartnerDTO } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { dup } from '../admin/admin-catalog.controller.js';
import type { DeliveryPartner } from '../../generated/prisma/client.js';
import { DELIVERY_MAN_ROLE, partnerForStation } from './partners.js';

const withEmployee = { employee: { select: { id: true, name: true, email: true, status: true } }, _count: { select: { zones: true, stations: true } } } as const;
type PartnerRow = DeliveryPartner & { employee: DeliveryPartnerDTO['employee']; _count: { zones: number; stations: number } };
const partnerRow = ({ _count, createdAt, ...p }: PartnerRow): DeliveryPartnerDTO => ({ id: p.id, kind: p.kind, name: p.name, phone: p.phone, courierCode: p.courierCode, isActive: p.isActive, employee: p.employee, zones: _count.zones, stations: _count.stations, createdAt: createdAt.toISOString() });

/** An Employee who may be an in-house partner: staff, active, holding the Delivery man Role. */
const deliveryManEmployee = (id?: string) => ({ ...(id ? { id } : {}), isStaff: true, status: 'ACTIVE' as const, roles: { some: { role: { name: DELIVERY_MAN_ROLE } } } });

@Controller('admin/delivery-partners')
export class PartnersController {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService) {}
  private log(req: AppRequest, action: string, id: string, before: unknown, after: unknown) { return this.audit.log(req.user!.id, action, 'DeliveryPartner', id, before, after, req.ip); }
  private async find(db: Tx, id: string) {
    const p = await db.deliveryPartner.findUnique({ where: { id }, include: withEmployee });
    if (!p) throw new NotFoundException();
    return p;
  }
  private async assertDeliveryMan(db: Tx, employeeId: string) {
    if (!(await db.user.count({ where: deliveryManEmployee(employeeId) }))) throw new BadRequestException('Choose an active Employee who holds the Delivery man Role');
  }

  /** Every partner, active or not, in-house first. */
  @RequirePermission(P.PARTNER_MANAGE) @Get() async list(): Promise<DeliveryPartnerDTO[]> {
    return (await this.db.deliveryPartner.findMany({ orderBy: [{ kind: 'asc' }, { name: 'asc' }], include: withEmployee })).map(partnerRow);
  }

  /** Active Delivery man Employees who are not a partner yet, for the "add in-house partner" picker. */
  @RequirePermission(P.PARTNER_MANAGE) @Get('employees') employees() {
    return this.db.user.findMany({ where: { ...deliveryManEmployee(), deliveryPartner: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, email: true, phone: true } });
  }

  /** Who delivers to this Police station and from which level (its own override, its Zone, or the fallback Zone). */
  @RequirePermission(P.PARTNER_MANAGE) @Get('for-station/:stationId')
  async forStation(@Param('stationId') stationId: string): Promise<{ stationId: string; assignment: StationPartnerDTO | null }> {
    if (!(await this.db.policeStation.count({ where: { id: stationId } }))) throw new NotFoundException();
    return { stationId, assignment: await partnerForStation(this.db, stationId) };
  }

  @RequirePermission(P.PARTNER_MANAGE) @Post()
  async create(@ZBody(partnerInputSchema) b: z.infer<typeof partnerInputSchema>, @Req() req: AppRequest): Promise<DeliveryPartnerDTO> {
    const saved = await this.db.$transaction(async (tx) => {
      if (b.employeeId) {
        await this.assertDeliveryMan(tx, b.employeeId);
        if (await tx.deliveryPartner.count({ where: { employeeId: b.employeeId } })) throw new ConflictException('This Employee is already a Delivery partner');
      }
      const row = await tx.deliveryPartner.create({ data: { kind: b.kind, name: b.name, phone: b.phone ?? null, employeeId: b.employeeId ?? null, courierCode: b.courierCode ?? null, isActive: b.isActive } });
      return this.find(tx, row.id);
    }).catch((e) => { throw dup(e); });
    await this.log(req, 'partner.create', saved.id, undefined, saved);
    return partnerRow(saved);
  }

  /** Edits the name, phone, courier code and on/off switch. Kind and Employee never change; deactivating keeps every link and past record. */
  @RequirePermission(P.PARTNER_MANAGE) @Put(':id')
  async update(@Param('id') id: string, @ZBody(partnerUpdateSchema) b: z.infer<typeof partnerUpdateSchema>, @Req() req: AppRequest): Promise<DeliveryPartnerDTO> {
    const [before, saved] = await this.db.$transaction(async (tx) => {
      const cur = await this.find(tx, id);
      if (cur.kind === 'IN_HOUSE' && b.courierCode) throw new BadRequestException('Only a courier has a courier code');
      if (b.isActive && !cur.isActive && cur.employeeId) await this.assertDeliveryMan(tx, cur.employeeId);
      await tx.deliveryPartner.update({ where: { id }, data: { name: b.name, phone: b.phone ?? null, courierCode: cur.kind === 'COURIER' ? b.courierCode ?? null : null, isActive: b.isActive } });
      return [cur, await this.find(tx, id)] as const;
    }).catch((e) => { throw dup(e); });
    await this.log(req, b.isActive === before.isActive ? 'partner.update' : b.isActive ? 'partner.activate' : 'partner.deactivate', id, before, saved);
    return partnerRow(saved);
  }
}
