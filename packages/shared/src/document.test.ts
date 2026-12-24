import { describe, expect, it } from 'vitest';
import { docMoney, docStore, invoiceCode, invoiceMoney } from './document';

describe('documents', () => {
  it('writes amounts with the sign after them and invoice codes with the Bangladesh year', () => {
    expect([docMoney('1200.00'), docMoney('-50.00')]).toEqual(['1,200.00৳', '−50.00৳']);
    // 31 December 20:00 UTC is already 1 January in Dhaka.
    expect([invoiceCode(12, '2026-12-24T10:00:00Z'), invoiceCode(1234567, '2026-12-31T20:00:00Z')]).toEqual(['INV-2026-000012', 'INV-2027-1234567']);
  });
  it('takes the store details from settings, with defaults for the ones left empty', () => {
    expect(docStore({ 'store.name': 'Shop', 'store.website': 'https://shop.test/', 'store.phone': 5 })).toEqual({ name: 'Shop', tagline: 'Beauty That Begins With Care', address: '', phone: '', website: 'shop.test' });
    expect(docStore({ 'store.website': ' ' })).toMatchObject({ name: 'Roopelle', website: 'roopelle.com' });
  });
  const o = { status: 'CONFIRMED', paymentMethod: 'cod', paymentStatus: 'UNPAID', grandTotal: '1280.00', outcomeTotal: null, paidInAdvance: '0.00' };
  it.each([
    ['cash on delivery', {}, '0.00', '1280.00', 'Unpaid', 'Pay on delivery'],
    ['with a verified Advance', { paidInAdvance: '300.00' }, '300.00', '980.00', 'Partly paid', 'Rest on delivery'],
    ['an Advance for all of it', { paidInAdvance: '1280.00' }, '1280.00', '0.00', 'Paid', 'Paid in full'],
    ['online, not paid yet', { paymentMethod: 'sslcommerz' }, '0.00', '1280.00', 'Unpaid', 'Awaiting payment'],
    ['online, paid', { paymentMethod: 'sslcommerz', paymentStatus: 'PAID' }, '1280.00', '0.00', 'Paid', 'Paid in full'],
    ['delivered, cash not settled yet', { status: 'DELIVERED' }, '1280.00', '0.00', 'Paid', 'Paid in full'],
    ['kept in part', { status: 'PARTIAL_DELIVERY', outcomeTotal: '680.00' }, '680.00', '0.00', 'Paid', 'Paid in full'],
    ['cancelled', { status: 'CANCELLED' }, '0.00', '0.00', 'Cancelled', 'Not charged'],
    ['refunded', { status: 'RETURNED', paymentStatus: 'REFUNDED' }, '1280.00', '0.00', 'Refunded', 'Refunded'],
  ])('%s: what is paid and due', (_, change, paid, due, badge, status) => {
    expect(invoiceMoney({ ...o, ...change })).toMatchObject({ paid, due, badge: { text: badge }, status });
  });
});
