/**
 * Money helpers. All arithmetic is done in integer minor units (poisha for BDT)
 * to avoid floating point errors. The database stores Decimal(12,2).
 */

export type MinorUnits = number;

/** Parse a decimal string/number ("1099.5", 1099.5, "1,099.50") into integer minor units. */
export function toMinor(value: string | number | { toString(): string }): MinorUnits {
  const str = typeof value === 'number' ? value.toFixed(2) : String(value).replace(/,/g, '').trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) throw new Error(`Invalid money value: ${str}`);
  const negative = str.startsWith('-');
  const [intPart, fracPart = ''] = str.replace('-', '').split('.');
  const frac = (fracPart + '00').slice(0, 2);
  // round half-up on the third decimal
  const roundUp = fracPart.length > 2 && Number(fracPart[2]) >= 5 ? 1 : 0;
  const minor = Number(intPart) * 100 + Number(frac) + roundUp;
  return negative ? -minor : minor;
}

/** Convert integer minor units to a fixed 2-decimal string for the database / API. */
export function fromMinor(minor: MinorUnits): string {
  const negative = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const s = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
  return negative ? `-${s}` : s;
}

/** Percentage of an amount in minor units, rounded half-up. */
export function percentOf(minor: MinorUnits, percent: number): MinorUnits {
  return Math.round((minor * percent) / 100);
}

/** Display format from the design: "৳1,099.00" */
export function formatBDT(value: string | number | MinorUnits, opts: { isMinor?: boolean } = {}): string {
  const minor = opts.isMinor ? Number(value) : toMinor(value as string | number);
  const fixed = fromMinor(minor);
  const [i, f] = fixed.replace('-', '').split('.');
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${minor < 0 ? '-' : ''}৳${grouped}.${f}`;
}

/** Whole-number discount percentage, e.g. regular 2666, sale 2646 → 1 */
export function discountPercent(regular: string | number, sale: string | number): number {
  const r = toMinor(regular);
  const s = toMinor(sale);
  if (r <= 0 || s >= r) return 0;
  return Math.max(1, Math.round(((r - s) / r) * 100));
}
