import { ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Put, Req } from '@nestjs/common';
import { PERMISSIONS as P, supplierInputSchema, toMinor } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { dup } from './admin-catalog.controller.js';
import { PurchasesService } from '../purchases/purchases.service.js';

type SupplierBody = z.infer<typeof supplierInputSchema>;

@Controller('admin')
export class SuppliersController {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService, private readonly purchases: PurchasesService) {}

  private async find(id: string) {
    const s = await this.db.supplier.findUnique({ where: { id } });
    if (!s) throw new NotFoundException();
    return s;
  }

  @RequirePermission(P.PRODUCT_VIEW) @Get('suppliers') suppliers() { return this.db.supplier.findMany({ orderBy: { name: 'asc' } }); }

  @RequirePermission(P.SUPPLIER_EDIT) @Post('suppliers')
  async create(@ZBody(supplierInputSchema) b: SupplierBody, @Req() req: AppRequest) {
    try {
      const saved = await this.db.supplier.create({ data: b });
      await this.audit.log(req.user!.id, 'supplier.create', 'Supplier', saved.id, undefined, saved, req.ip);
      return saved;
    } catch (e) { throw dup(e); }
  }

  @RequirePermission(P.SUPPLIER_EDIT) @Put('suppliers/:id')
  async update(@Param('id') id: string, @ZBody(supplierInputSchema) b: SupplierBody, @Req() req: AppRequest) {
    const before = await this.find(id);
    if (before.isSystem) throw new ConflictException(`"${before.name}" is built in and cannot be edited`);
    try {
      const saved = await this.db.supplier.update({ where: { id }, data: b });
      await this.audit.log(req.user!.id, 'supplier.update', 'Supplier', id, before, saved, req.ip);
      return saved;
    } catch (e) { throw dup(e); }
  }

  @RequirePermission(P.SUPPLIER_EDIT) @HttpCode(204) @Delete('suppliers/:id')
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    const before = await this.find(id);
    if (before.isSystem) throw new ConflictException(`"${before.name}" is built in and cannot be deleted`);
    // A Supplier's ledger starts with its opening balance, so one that carries a balance is deactivated, never deleted.
    if (toMinor(before.openingBalance) !== 0) throw new ConflictException('This supplier has an opening balance, so it cannot be deleted. Deactivate it instead.');
    if ((await this.db.purchase.count({ where: { supplierId: id } })) + (await this.db.supplierPayment.count({ where: { supplierId: id } }))) throw new ConflictException('This supplier has purchases or payments, so it cannot be deleted. Deactivate it instead.');
    // Rows kept from the removed Purchase issues page; the database refuses the delete while they exist.
    if (await this.db.purchaseIssue.count({ where: { supplierId: id } })) throw new ConflictException('This supplier has old purchase records, so it cannot be deleted. Deactivate it instead.');
    await this.db.supplier.delete({ where: { id } });
    await this.audit.log(req.user!.id, 'supplier.delete', 'Supplier', id, before, undefined, req.ip);
  }

  /** The Supplier's ledger, from its opening balance, Purchases and payments. Balance to pay is what is owed after every line. */
  @RequirePermission(P.LEDGER_VIEW) @Get('suppliers/:id/ledger')
  async ledger(@Param('id') id: string) { return this.purchases.ledger(await this.find(id)); }

  @RequirePermission(P.LEDGER_VIEW) @Get('supplier-returns/:id')
  supplierReturn(@Param('id') id: string, @Req() req: AppRequest) { return this.purchases.supplierReturn(id, req.user!.permissions.includes(P.PRODUCT_COST)); }
}
