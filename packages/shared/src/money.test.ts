import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { discountPercent, formatBDT, fromMinor, percentOf, toMinor } from './money';
import { canTransition, isUnpaidOnline } from './enums';
import { BD_DISTRICTS } from './bd';
import { areaOptions, BD_AREAS } from './bd-areas';
import { slugify } from './slug';
import { checkoutSchema, productInputSchema, productListQuerySchema, variantInputSchema } from './schemas';

describe('money', () => {
  it('converts to and from minor units without float error', () => {
    expect(toMinor('0.1') + toMinor('0.2')).toBe(30);
    expect(toMinor('1,099.50')).toBe(109950);
    expect(toMinor(19.999)).toBe(2000);
    expect(fromMinor(109950)).toBe('1099.50');
    expect(fromMinor(-5)).toBe('-0.05');
  });
  it('formats BDT like the reference site', () => {
    expect(formatBDT('1099')).toBe('৳1,099.00');
    expect(formatBDT(0)).toBe('৳0.00');
    expect(formatBDT(123456789, { isMinor: true })).toBe('৳1,234,567.89');
  });
  it('computes percentages and discounts', () => {
    expect(percentOf(10000, 15)).toBe(1500);
    expect(discountPercent('2666', '2646')).toBe(1);
    expect(discountPercent('1000', '750')).toBe(25);
    expect(discountPercent('1000', '1000')).toBe(0);
  });
});

describe('order state machine', () => {
  it('holds back only pending online orders without confirmed payment', () => {
    const pending = { status: 'PENDING', paymentMethod: 'sslcommerz', paymentStatus: 'UNPAID' };
    expect(isUnpaidOnline(pending)).toBe(true);
    expect(isUnpaidOnline({ ...pending, paymentMethod: 'cod' })).toBe(false);
    expect(isUnpaidOnline({ ...pending, paymentStatus: 'PAID' })).toBe(false);
    expect(isUnpaidOnline({ ...pending, status: 'CANCELLED' })).toBe(false);
  });
  it('allows only defined transitions', () => {
    expect(canTransition('PENDING', 'CONFIRMED')).toBe(true);
    expect(canTransition('PENDING', 'REJECTED')).toBe(true);
    expect(canTransition('PACKED', 'CANCELLED')).toBe(true);
    expect(canTransition('HANDED_OVER', 'CANCELLED')).toBe(false);
    expect(canTransition('PENDING', 'CANCELLED')).toBe(false);
    expect(canTransition('DELIVERED', 'PENDING')).toBe(false);
    expect(canTransition('CANCELLED', 'CONFIRMED')).toBe(false);
  });
});

describe('slugify', () => {
  it('handles accents and punctuation', () => {
    expect(slugify('L’Oréal Paris Elvive 10-in-1 Miracle')).toBe('loreal-paris-elvive-10-in-1-miracle');
    expect(slugify('Dot & Key  Cica')).toBe('dot-and-key-cica');
  });
});

describe('schemas', () => {
  it('rejects simple product with 2 variants and duplicate SKUs', () => {
    const base = { name: 'Test', variants: [{ sku: 'A', regularPrice: '10' }, { sku: 'a', regularPrice: '10' }] };
    expect(productInputSchema.safeParse(base).success).toBe(false);
    expect(productInputSchema.safeParse({ ...base, type: 'VARIABLE' }).success).toBe(false);
  });
  it('validates BD checkout', () => {
    const order = {
      email: 'A@B.com', phone: '01712-345678',
      shippingAddress: { fullName: 'Test User', phone: '+8801712345678', line1: 'House 1, Road 2', area: 'Mirpur', district: 'Dhaka', policeStationId: 'station1' },
      paymentMethod: 'cod', acceptTerms: true,
    };
    expect(checkoutSchema.parse(order).email).toBe('a@b.com');
    expect(checkoutSchema.safeParse({ ...order, email: undefined }).success).toBe(true);
    const fails = (o: object) => expect(checkoutSchema.safeParse({ ...order, ...o }).success).toBe(false);
    fails({ phone: '123' });
    fails({ acceptTerms: false });
    fails({ acceptTerms: undefined });
    fails({ shippingAddress: { ...order.shippingAddress, area: undefined } });
    fails({ shippingAddress: { ...order.shippingAddress, policeStationId: undefined } });
    fails({ email: undefined, marketingConsent: true });
    fails({ paymentMethod: 'paystation' });
  });
  it('lists areas for all 64 districts, without repeats', () => {
    expect(Object.keys(BD_AREAS).sort()).toEqual([...BD_DISTRICTS].sort());
    for (const [d, list] of Object.entries(BD_AREAS)) { expect(list.length, d).toBeGreaterThan(0); expect(new Set(list).size, d).toBe(list.length); }
  });
  it('gives every checkout area a seeded Police station', () => {
    const file = JSON.parse(readFileSync(new URL('../../../apps/backend/prisma/data/bd-locations.json', import.meta.url), 'utf8')) as { divisions: { districts: { name: string; police_stations: { id: string; name: string }[] }[] }[] };
    for (const d of file.divisions.flatMap((x) => x.districts)) expect(areaOptions(d.name, d.police_stations).map((a) => a.name).sort(), d.name).toEqual([...BD_AREAS[d.name]!].sort());
  });
  it('offers areas only while their Police station is active, and stations an Admin added', () => {
    const offered = areaOptions('Dhaka', [{ id: 'm', name: 'Mirpur Model' }, { id: 'v', name: 'Vatara' }, { id: 'n', name: 'New Town' }]);
    expect(offered).toEqual([{ name: 'Mirpur', policeStationId: 'm' }, { name: 'New Town', policeStationId: 'n' }]);
  });
  it('parses query booleans without treating "false" as true', () => {
    expect(productListQuerySchema.parse({ onSale: 'false', inStock: '1' })).toMatchObject({ onSale: false, inStock: true });
  });
  it('rejects a sale price at or above the regular price', () => {
    expect(variantInputSchema.safeParse({ sku: 'A', regularPrice: '10', salePrice: '10' }).success).toBe(false);
    expect(variantInputSchema.safeParse({ sku: 'A', regularPrice: '10', salePrice: '9' }).success).toBe(true);
  });
});
