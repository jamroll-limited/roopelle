import { BULK_PURCHASE_MAX, BULK_PURCHASE_MAX_LINES, PURCHASE_SHEET_COLUMNS, sheetKey, type PurchaseSheetColumn } from '@roopelle/shared';
import { parse } from 'csv-parse';
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { csv } from '../../common/csv.js';

/** The text of one row by column; a column the sheet does not have is an empty string. */
export type SheetLine = { rowNumber: number } & Record<PurchaseSheetColumn, string>;
/** What is wrong with the file as a whole, in words for the person who uploaded it. */
export class SheetError extends Error {}

type Cells = { rowNumber: number; cells: string[] };
const tooMany = () => new SheetError(`One upload holds at most ${BULK_PURCHASE_MAX_LINES} product rows. Split the sheet and upload the parts one after another`);

/** A date becomes YYYY-MM-DD, a formula its result, and a number loses the noise of binary fractions (0.30000000000000004). */
function cellText(cell: ExcelJS.Cell): string {
  const v = cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  if (typeof v === 'number') return String(Number(v.toPrecision(15)));
  if (typeof v === 'object' && 'error' in v) return String(v.error);
  return (typeof v === 'object' ? (cell.text ?? '') : String(v)).trim();
}

async function readXlsx(data: Buffer): Promise<Cells[]> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(data as never); } catch { throw new SheetError('This is not a readable Excel file. Save it again as .xlsx, or upload a .csv'); }
  const ws = wb.worksheets[0];
  if (!ws) throw new SheetError('The workbook has no sheets');
  const out: Cells[] = [];
  ws.eachRow((r, rowNumber) => {
    // One row above the limit is enough to know that there are too many.
    if (out.length > BULK_PURCHASE_MAX_LINES + 1) return;
    const cells: string[] = []; r.eachCell((c, i) => { cells[i - 1] = cellText(c); });
    if (rowNumber === 1 || cells.some(Boolean)) out.push({ rowNumber, cells: Array.from(cells, (c) => c ?? '') });
  });
  return out;
}

async function readCsv(data: Buffer): Promise<Cells[]> {
  if (data.includes(0)) throw new SheetError('This is not a readable CSV file. Save it again as CSV UTF-8, or upload an .xlsx');
  const out: Cells[] = []; let rowNumber = 0;
  try {
    // Empty lines are counted, so that row numbers match what a spreadsheet shows.
    const parser = Readable.from([data]).pipe(parse({ bom: true, relax_column_count: true, skip_empty_lines: false, trim: true }));
    for await (const cells of parser as AsyncIterable<string[]>) {
      rowNumber++;
      if (rowNumber === 1 || cells.some(Boolean)) out.push({ rowNumber, cells });
      if (out.length > BULK_PURCHASE_MAX_LINES + 1) break;
    }
  } catch (e) { throw new SheetError(`The CSV file could not be read: ${(e as Error).message}`); }
  return out;
}

/** Reads the first sheet of an .xlsx, or a .csv, whose first row holds the column names. Rows with nothing in a known column are skipped. */
export async function parsePurchaseSheet(fileName: string, data: Buffer): Promise<SheetLine[]> {
  const kind = /\.(xlsx|csv)$/i.exec(fileName)?.[1].toLowerCase();
  if (!kind) throw new SheetError('Upload an Excel (.xlsx) or CSV (.csv) file');
  if (!data.length) throw new SheetError('The file is empty');
  const [head, ...body] = kind === 'xlsx' ? await readXlsx(data) : await readCsv(data);
  if (head?.rowNumber !== 1 || !head.cells.some(Boolean)) throw new SheetError('The first row must hold the column names. Download the template to see them');

  const at = new Map<PurchaseSheetColumn, number>();
  head.cells.forEach((h, i) => {
    const column = PURCHASE_SHEET_COLUMNS.find((c) => sheetKey(c) === sheetKey(h));
    if (!column) return;
    if (at.has(column)) throw new SheetError(`The column “${column}” is in the sheet twice`);
    at.set(column, i);
  });
  const missing: string[] = (['Supplier', 'Quantity', 'Unit Cost', 'Batch Code'] as const).filter((c) => !at.has(c));
  if (!at.has('SKU') && !at.has('Product Name')) missing.push('SKU');
  if (missing.length) throw new SheetError(`The sheet is missing ${missing.length === 1 ? 'the column' : 'the columns'} ${missing.join(', ')}. The first row must hold the column names`);

  const lines = body.map(({ rowNumber, cells }) => ({ rowNumber, ...Object.fromEntries(PURCHASE_SHEET_COLUMNS.map((c) => [c, (cells[at.get(c) ?? -1] ?? '').trim()])) }) as SheetLine)
    .filter((l) => PURCHASE_SHEET_COLUMNS.some((c) => l[c]));
  if (!lines.length) throw new SheetError('The sheet has no product rows under its column names');
  if (lines.length > BULK_PURCHASE_MAX_LINES) throw tooMany();
  return lines;
}

/* ---------- the templates ---------- */

const SAMPLES: Record<PurchaseSheetColumn, string | number>[] = [
  { Supplier: 'Dhaka Beauty Wholesale', 'Invoice No': 'INV-1042', 'Invoice Date': '2026-12-01', SKU: 'CER-CLN-237', 'Product Name': 'CeraVe Foaming Facial Cleanser 237ml', Variant: '', Quantity: 24, 'Unit Cost': 1450, 'Batch Code': 'CR2411A', 'Expiry Date': '2028-11-30', Note: 'First December delivery' },
  { Supplier: 'Dhaka Beauty Wholesale', 'Invoice No': 'INV-1042', 'Invoice Date': '2026-12-01', SKU: 'COS-SNAIL-100', 'Product Name': 'COSRX Advanced Snail 96 Mucin Power Essence', Variant: '100ml', Quantity: 12, 'Unit Cost': 1125.5, 'Batch Code': 'SN96-07', 'Expiry Date': '2028-06-30', Note: '' },
];
const WIDTHS: Record<PurchaseSheetColumn, number> = { Supplier: 28, 'Invoice No': 16, 'Invoice Date': 14, SKU: 20, 'Product Name': 44, Variant: 14, Quantity: 11, 'Unit Cost': 12, 'Batch Code': 16, 'Expiry Date': 14, Note: 32 };
const HELP: Record<PurchaseSheetColumn, [required: string, help: string]> = {
  Supplier: ['Yes', 'The name of an active supplier, as on the Suppliers page. Capital letters do not matter. Opening stock cannot be uploaded: use Manual entry.'],
  'Invoice No': ['No', 'The supplier’s own invoice number, up to 80 characters.'],
  'Invoice Date': ['No', 'YYYY-MM-DD or an Excel date. Empty means today. It cannot be in the future.'],
  SKU: ['Yes, or Product Name', 'The SKU of the product variant. Capital letters do not matter.'],
  'Product Name': ['Only without a SKU', 'The full product name. It is used only when the SKU is empty, and must match one variant.'],
  Variant: ['No', 'For example 50ml. Used together with Product Name when the SKU is empty.'],
  Quantity: ['Yes', 'Units bought: a whole number, 1 or more.'],
  'Unit Cost': ['Yes', 'Cost of one unit in BDT: 0 or more, with at most 2 decimals.'],
  'Batch Code': ['Yes', 'The batch number on the pack, up to 60 characters.'],
  'Expiry Date': ['No', 'YYYY-MM-DD or an Excel date, not before the invoice date.'],
  Note: ['No', 'A note for the whole invoice.'],
};
const DATES: PurchaseSheetColumn[] = ['Invoice Date', 'Expiry Date'];
/** Kept as text, so Excel does not turn a code like 0042 or 1-2 into a number or a date. */
const TEXTS: PurchaseSheetColumn[] = ['Invoice No', 'SKU', 'Variant', 'Batch Code'];

export const purchaseTemplateCsv = () => csv([...PURCHASE_SHEET_COLUMNS], SAMPLES.map((s) => PURCHASE_SHEET_COLUMNS.map((c) => s[c])));

export async function purchaseTemplateXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const styleHead = (r: ExcelJS.Row) => {
    r.height = 22;
    r.eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBF1740' } }; c.alignment = { vertical: 'middle' }; });
  };
  const ws = wb.addWorksheet('Purchases', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = PURCHASE_SHEET_COLUMNS.map((c) => ({ header: c, key: c, width: WIDTHS[c], style: { numFmt: DATES.includes(c) ? 'yyyy-mm-dd' : TEXTS.includes(c) ? '@' : c === 'Unit Cost' ? '0.00' : 'General' } }));
  for (const s of SAMPLES) ws.addRow({ ...s, ...Object.fromEntries(DATES.map((c) => [c, new Date(`${s[c]}T00:00:00Z`)])) });
  styleHead(ws.getRow(1));

  const help = wb.addWorksheet('Instructions');
  help.columns = [{ header: 'Column', width: 18 }, { header: 'Required', width: 22 }, { header: 'What to enter', width: 100 }];
  for (const c of PURCHASE_SHEET_COLUMNS) help.addRow([c, ...HELP[c]]);
  help.addRow([]);
  for (const text of [
    'Replace the two sample rows on the Purchases sheet with your own. Keep the column names in the first row.',
    'Rows with the same supplier, invoice number and invoice date become one purchase.',
    `One upload holds at most ${BULK_PURCHASE_MAX} purchases and ${BULK_PURCHASE_MAX_LINES} product rows.`,
    'You check everything on screen before it is saved. Stock changes only after the products are received, pass QA and are approved by a Super Admin.',
  ]) help.addRow(['', '', text]);
  styleHead(help.getRow(1));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
