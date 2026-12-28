import { BadRequestException, Injectable } from '@nestjs/common';
import { checkPurchaseSheet, sheetKey, type PurchaseSheetPreviewDTO, type PurchaseSheetRow } from '@roopelle/shared';
import { PrismaService } from '../../infra/prisma.service.js';
import { parsePurchaseSheet, SheetError, type SheetLine } from './purchase-sheet.js';
import { dhakaDay } from './purchases.service.js';

type SupplierPart = Pick<PurchaseSheetRow, 'supplierId' | 'supplierName' | 'supplierProblem'>;
type VariantPart = Pick<PurchaseSheetRow, 'variantId' | 'productLabel' | 'sku' | 'onHand' | 'variantProblem'>;

const byKey = <T>(list: T[], key: (x: T) => string) => {
  const m = new Map<string, T[]>();
  for (const x of list) { const k = sheetKey(key(x)); const same = m.get(k); if (same) same.push(x); else m.set(k, [x]); }
  return m;
};

/** Reads a bulk purchase sheet and says what it would save. It only reads the database: the Purchases are made later, by `PurchasesService.createMany`. */
@Injectable()
export class PurchaseSheetService {
  constructor(private readonly db: PrismaService) {}

  async preview(fileName: string, data: Buffer): Promise<PurchaseSheetPreviewDTO> {
    let lines: SheetLine[];
    try { lines = await parsePurchaseSheet(fileName, data); } catch (e) { if (e instanceof SheetError) throw new BadRequestException(e.message); throw e; }
    const today = dhakaDay(new Date());
    const [supplier, variant] = await Promise.all([this.suppliers(), this.variants(lines)]);
    return checkPurchaseSheet(lines.map((l): PurchaseSheetRow => ({
      rowNumber: l.rowNumber, ...supplier(l.Supplier), invoiceNo: l['Invoice No'], purchasedAt: l['Invoice Date'] || today, ...variant(l),
      quantity: l.Quantity, unitCost: l['Unit Cost'], batchCode: l['Batch Code'], expiresAt: l['Expiry Date'], note: l.Note,
    })), today);
  }

  private async suppliers(): Promise<(name: string) => SupplierPart> {
    const known = byKey(await this.db.supplier.findMany({ select: { id: true, name: true, isActive: true, isSystem: true } }), (s) => s.name);
    return (name) => {
      const no = (supplierProblem: string): SupplierPart => ({ supplierId: null, supplierName: name, supplierProblem });
      if (!name) return no('Enter the supplier');
      const same = known.get(sheetKey(name)) ?? [];
      const active = same.filter((s) => s.isActive);
      // Names that differ only in capitals are allowed, so the exact spelling wins.
      const s = same.find((x) => x.name === name) ?? (active.length === 1 ? active[0] : same.length === 1 ? same[0] : undefined);
      if (!s) return no(same.length ? `More than one supplier is called “${name}”. Choose the right one` : `Supplier “${name}” was not found`);
      if (s.isSystem) return no(`“${s.name}” cannot be uploaded from a sheet. Use Manual entry for it`);
      if (!s.isActive) return no(`Supplier “${s.name}” is not active`);
      return { supplierId: s.id, supplierName: s.name, supplierProblem: null };
    };
  }

  /** One query for the whole sheet: by SKU, and by product name for the rows without one. */
  private async variants(lines: SheetLine[]): Promise<(l: SheetLine) => VariantPart> {
    const skus = [...new Set(lines.map((l) => l.SKU).filter(Boolean))]; const names = [...new Set(lines.filter((l) => !l.SKU).map((l) => l['Product Name']).filter(Boolean))];
    const found = await this.db.productVariant.findMany({
      where: { OR: [{ sku: { in: skus, mode: 'insensitive' } }, { product: { name: { in: names, mode: 'insensitive' } } }] },
      select: { id: true, sku: true, name: true, isActive: true, product: { select: { name: true, deletedAt: true } }, inventory: { select: { quantity: true } } },
    });
    type Found = (typeof found)[number];
    const usable = (v: Found) => v.isActive && !v.product.deletedAt;
    const bySku = byKey(found.filter((v) => v.sku), (v) => v.sku!); const byName = byKey(found.filter(usable), (v) => v.product.name);

    return (l) => {
      const no = (variantProblem: string): VariantPart => ({ variantId: null, productLabel: [l['Product Name'], l.Variant].filter(Boolean).join(' – '), sku: l.SKU, onHand: null, variantProblem });
      const yes = (v: Found): VariantPart => {
        // Found now rather than at approval, when the goods are already here.
        if (!v.inventory) return no(`${v.product.name} has no stock record`);
        return { variantId: v.id, productLabel: v.name ? `${v.product.name} – ${v.name}` : v.product.name, sku: v.sku ?? '', onHand: v.inventory.quantity, variantProblem: null };
      };
      if (l.SKU) {
        const same = bySku.get(sheetKey(l.SKU)) ?? []; const v = same.find((x) => x.sku === l.SKU) ?? (same.length === 1 ? same[0] : undefined);
        if (!v) return no(same.length ? `More than one product has the SKU “${l.SKU}”. Choose the right one` : `SKU “${l.SKU}” was not found`);
        return usable(v) ? yes(v) : no(`The product with SKU “${l.SKU}” is not active`);
      }
      const name = l['Product Name'];
      if (!name) return no('Enter the SKU or the product name');
      const same = byName.get(sheetKey(name)) ?? [];
      if (!same.length) return no(`Product “${name}” was not found. Enter its SKU or choose it here`);
      const fits = l.Variant ? same.filter((v) => v.name && sheetKey(v.name) === sheetKey(l.Variant)) : same;
      if (!fits.length) return no(`“${name}” has no variant “${l.Variant}”. Enter its SKU or choose it here`);
      return fits.length === 1 ? yes(fits[0]) : no(`“${name}” matches ${fits.length} variants. Enter the SKU or choose the right one here`);
    };
  }
}
