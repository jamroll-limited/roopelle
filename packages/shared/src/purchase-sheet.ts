/**
 * The rules of the bulk purchase sheet (Excel or CSV). The backend checks an uploaded sheet with them and the admin checks it again after every fix in the preview,
 * so both always agree. Nothing here needs zod: the admin imports this file on its own.
 */
import { BULK_PURCHASE_MAX } from './enums';
import { fromMinor, toMinor } from './money';

export const PURCHASE_SHEET_COLUMNS = ['Supplier', 'Invoice No', 'Invoice Date', 'SKU', 'Product Name', 'Variant', 'Quantity', 'Unit Cost', 'Batch Code', 'Expiry Date', 'Note'] as const;
export type PurchaseSheetColumn = (typeof PURCHASE_SHEET_COLUMNS)[number];
export const PURCHASE_SHEET_MAX_BYTES = 10 * 1024 * 1024;
/** The largest invoice total the database holds, in minor units (DECIMAL(12,2)). */
export const PURCHASE_MAX_TOTAL = 999_999_999_999;
const MAX_NOTE = 500;

export type PurchaseSheetField = 'supplier' | 'invoiceNo' | 'purchasedAt' | 'note' | 'product' | 'quantity' | 'unitCost' | 'batchCode' | 'expiresAt' | 'total';
export interface PurchaseSheetIssue { field: PurchaseSheetField; message: string }
/** One product line of the sheet. Quantity, cost and dates stay as they were typed, so a wrong value can be shown and corrected. */
export interface PurchaseSheetRow {
  /** Its row number in the spreadsheet; the headings are row 1. */
  rowNumber: number;
  /** Null when no usable Supplier was found: `supplierName` is then what the sheet says and `supplierProblem` why it does not match. */
  supplierId: string | null; supplierName: string; supplierProblem: string | null;
  invoiceNo: string; purchasedAt: string;
  /** Null when no usable variant was found, as for the Supplier. */
  variantId: string | null; productLabel: string; sku: string; onHand: number | null; variantProblem: string | null;
  quantity: string; unitCost: string; batchCode: string; expiresAt: string; note: string;
}
export type PurchaseSheetCheckedRow<R extends PurchaseSheetRow = PurchaseSheetRow> = R & { lineTotal: string | null; issues: PurchaseSheetIssue[]; errors: string[] };
/** One Purchase as `POST /admin/purchases/bulk` takes it. */
export interface PurchaseSheetGroup {
  supplierId: string; invoiceNo?: string; purchasedAt: string; note?: string;
  lines: { variantId: string; quantity: number; unitCost: string; batchCode: string; expiresAt?: string }[];
}
/** The purchases, units and amount count valid rows only: what would be saved. */
export interface PurchaseSheetSummary { totalRows: number; validRows: number; errorRows: number; totalPurchases: number; totalUnits: number; totalAmount: string }
export interface PurchaseSheetPreviewDTO<R extends PurchaseSheetRow = PurchaseSheetRow> {
  summary: PurchaseSheetSummary; rows: PurchaseSheetCheckedRow<R>[]; groups: PurchaseSheetGroup[];
  /** Set when the sheet holds more purchases than one save takes; it cannot be confirmed until some are removed. */
  limitError: string | null;
}

/** Lower case with single spaces: how names and invoice numbers are compared. */
export const sheetKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
/** "1,200.50" is read as 1200.50. A comma anywhere else is left in, so that "10,5" is refused rather than read as 105. */
const plainNumber = (s: string) => { const v = s.trim(); return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v) ? v.replace(/,/g, '') : v; };
export const isSheetDay = (s: string) => {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const quantityOf = (r: PurchaseSheetRow) => { const v = plainNumber(r.quantity); return /^\d{1,7}$/.test(v) && Number(v) >= 1 && Number(v) <= 1_000_000 ? Number(v) : null; };
const costOf = (r: PurchaseSheetRow) => { const v = plainNumber(r.unitCost); return /^\d{1,10}(\.\d{1,2})?$/.test(v) ? toMinor(v) : null; };

function rowIssues(r: PurchaseSheetRow, today: string): PurchaseSheetIssue[] {
  const out: PurchaseSheetIssue[] = []; const add = (field: PurchaseSheetField, message: string) => { out.push({ field, message }); };
  if (!r.supplierId) add('supplier', r.supplierProblem ?? 'Choose a supplier');
  if (r.invoiceNo.trim().length > 80) add('invoiceNo', 'The invoice number is longer than 80 characters');
  const dated = isSheetDay(r.purchasedAt);
  if (!dated) add('purchasedAt', r.purchasedAt ? `Invoice date “${r.purchasedAt}” is not a date like 2026-12-31` : 'Enter the invoice date');
  else if (r.purchasedAt > today) add('purchasedAt', 'The invoice date cannot be in the future');
  if (!r.variantId) add('product', r.variantProblem ?? 'Choose a product');
  if (!r.quantity.trim()) add('quantity', 'Enter the quantity');
  else if (quantityOf(r) === null) add('quantity', `Quantity “${r.quantity}” must be a whole number from 1 to 1,000,000`);
  if (!r.unitCost.trim()) add('unitCost', 'Enter the unit cost');
  else if (costOf(r) === null) add('unitCost', `Unit cost “${r.unitCost}” must be 0 or more, with at most 2 decimals`);
  if (!r.batchCode.trim()) add('batchCode', 'Enter the batch code');
  else if (r.batchCode.trim().length > 60) add('batchCode', 'The batch code is longer than 60 characters');
  if (r.expiresAt && !isSheetDay(r.expiresAt)) add('expiresAt', `Expiry date “${r.expiresAt}” is not a date like 2026-12-31`);
  else if (r.expiresAt && dated && r.expiresAt < r.purchasedAt) add('expiresAt', 'Expiry is before the invoice date');
  return out;
}

/** Rows of the same Supplier, invoice number (or none) and invoice date are one Purchase, in the order they first appear. */
export function groupPurchaseRows<R extends PurchaseSheetRow>(rows: R[]): { key: string; rows: R[] }[] {
  const groups = new Map<string, { key: string; rows: R[] }>();
  for (const r of rows) {
    const key = JSON.stringify([r.supplierId ?? `?${sheetKey(r.supplierName)}`, sheetKey(r.invoiceNo), r.purchasedAt]);
    const g = groups.get(key); if (g) g.rows.push(r); else groups.set(key, { key, rows: [r] });
  }
  return [...groups.values()];
}
/** The different notes of one invoice, joined. */
export const purchaseSheetNote = (rows: PurchaseSheetRow[]) => [...new Set(rows.map((r) => r.note.trim()).filter(Boolean))].join('; ');

/** Checks every row, groups the valid ones into Purchases and adds them up. `today` is the current day in Bangladesh. */
export function checkPurchaseSheet<R extends PurchaseSheetRow>(rows: R[], today: string): PurchaseSheetPreviewDTO<R> {
  const checked = rows.map((r): PurchaseSheetCheckedRow<R> => {
    const quantity = quantityOf(r); const cost = costOf(r);
    return { ...r, lineTotal: quantity === null || cost === null ? null : fromMinor(quantity * cost), issues: rowIssues(r, today), errors: [] };
  });
  const all = groupPurchaseRows(checked);
  for (const g of all) {
    // What is wrong with the invoice as a whole is said on each of its rows.
    const amount = g.rows.reduce((n, r) => n + (r.lineTotal === null ? 0 : toMinor(r.lineTotal)), 0);
    if (amount > PURCHASE_MAX_TOTAL) for (const r of g.rows) r.issues.push({ field: 'total', message: 'The total of this invoice is too large' });
    if (purchaseSheetNote(g.rows).length > MAX_NOTE) for (const r of g.rows) r.issues.push({ field: 'note', message: `The notes of this invoice are longer than ${MAX_NOTE} characters together` });
  }
  for (const r of checked) r.errors = r.issues.map((x) => x.message);

  const valid = checked.filter((r) => !r.issues.length);
  const groups = groupPurchaseRows(valid).map(({ rows: [first, ...rest] }): PurchaseSheetGroup => {
    const own = [first, ...rest]; const note = purchaseSheetNote(own); const invoiceNo = first.invoiceNo.trim();
    return {
      supplierId: first.supplierId!, ...(invoiceNo && { invoiceNo }), purchasedAt: first.purchasedAt, ...(note && { note }),
      lines: own.map((r) => ({ variantId: r.variantId!, quantity: quantityOf(r)!, unitCost: fromMinor(costOf(r)!), batchCode: r.batchCode.trim(), ...(r.expiresAt && { expiresAt: r.expiresAt }) })),
    };
  });
  return {
    summary: {
      totalRows: rows.length, validRows: valid.length, errorRows: rows.length - valid.length, totalPurchases: groups.length,
      totalUnits: valid.reduce((n, r) => n + quantityOf(r)!, 0), totalAmount: fromMinor(valid.reduce((n, r) => n + toMinor(r.lineTotal!), 0)),
    },
    rows: checked, groups,
    limitError: all.length > BULK_PURCHASE_MAX ? `One upload holds at most ${BULK_PURCHASE_MAX} purchases and this one has ${all.length}. Remove some rows, or split the sheet.` : null,
  };
}
