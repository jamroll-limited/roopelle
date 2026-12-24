import type { AdvanceDTO, CashReceiptDTO, OrderMoneyDTO, RefundDTO } from '@roopelle/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

/** Phase 2 of Accounts: Advances, Refunds and Cash receipts and the wallets their money goes through. */
const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const dayAt = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const variant = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 500 })).expect(201)).body.variants[0].id as string;
const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const wallet = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/accounts/wallets').send({ name: uniq('MI Wallet '), type: 'MFS', openingBalance: '0', openingDate: dayAt(-30), ...o }).expect(201)).body.id as string;
const balance = async (id: string) => (await admin.get(`/admin/accounts/wallets/${id}`).expect(200)).body.balance as string;
const order = async () => {
  const c = t.client();
  await c.post('/cart/items').send({ variantId: variant, quantity: 1 }).expect(201);
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const o = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  return { id: o.id, number: `RP-${o.number}` };
};
const advance = async (orderId: string, amount = '300', o: Record<string, unknown> = {}) => (await admin.post(`/admin/orders/${orderId}/advances`).send({ method: 'BKASH', transactionId: uniq('MI'), amount, ...o }).expect(201)).body as AdvanceDTO;
const money = async (id: string) => (await admin.get(`/admin/orders/${id}`).expect(200)).body.money as OrderMoneyDTO;
const staff = async (roles: string[]): Promise<TestClient> => {
  const email = `${uniq('mi')}@test.local`;
  await admin.post('/admin/staff').send({ name: 'MI Staff', phone: '01700000000', joiningDate: '2024-01-01', email, password, roles }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
let store: TestClient; let partner: { id: string };
beforeAll(async () => { store = await staff(['STORE']); const man = (await admin.post('/admin/staff').send({ name: 'MI Man', phone: '01700000000', joiningDate: '2024-01-01', email: `${uniq('mi')}@test.local`, password, roles: ['DELIVERY_MAN'] }).expect(201)).body.id; partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('MI '), phone: '01811111111', employeeId: man }).expect(201)).body; });
afterAll(async () => {
  await t.db.financialAccount.updateMany({ where: { name: { startsWith: 'MI Wallet ' } }, data: { defaultForMethod: null } });
  await t.app.close();
});

describe('Advances', () => {
  it('verifying puts the money in the chosen wallet, rejecting afterwards takes it out with a linked row', async () => {
    const [w, o] = [await wallet(), await order()]; const a = await advance(o.id, '300.50', { senderPhone: '+8801712345678' });
    expect(a).toMatchObject({ senderPhone: '01712345678', proof: null, account: null });
    expect((await admin.post(`/admin/advances/${a.id}/verify`).send({ accountId: w }).expect(201)).body.account.id).toBe(w);
    expect(await balance(w)).toBe('300.50');
    await admin.post(`/admin/advances/${a.id}/verify`).send({ accountId: w }).expect(409); expect(await balance(w)).toBe('300.50');
    await admin.post(`/admin/advances/${a.id}/reject`).send({ reason: 'Fake' }).expect(201); expect(await balance(w)).toBe('0.00');
    const rows = await t.db.accountTransaction.findMany({ where: { referenceType: 'advance', referenceId: a.id }, orderBy: { seq: 'asc' } });
    expect(rows.map((r) => [r.direction, r.reversalOfId])).toEqual([['IN', null], ['OUT', rows[0]!.id]]);
  });

  it('uses the default wallet of the method, saves without one, and a wrong wallet changes nothing', async () => {
    const o = await order(); const a = await advance(o.id, '100', { method: 'BANK' });
    await admin.post(`/admin/advances/${a.id}/verify`).send({ accountId: 'nope' }).expect(400);
    expect((await t.db.advance.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('PENDING');
    expect((await admin.post(`/admin/advances/${a.id}/verify`).expect(201)).body.account).toBeNull(); // no body and no default: works as before
    const w = await wallet({ type: 'BANK', defaultForMethod: 'BANK' }); const b = await advance(o.id, '50', { method: 'BANK' });
    expect((await admin.post(`/admin/advances/${b.id}/verify`).expect(201)).body.account.id).toBe(w); expect(await balance(w)).toBe('50.00');
    await t.db.financialAccount.update({ where: { id: w }, data: { defaultForMethod: null } });
  });

  it('verifies several at once and says which one could not be', async () => {
    const [w, o] = [await wallet(), await order()]; const [a, b, c] = [await advance(o.id, '10'), await advance(o.id, '20'), await advance(o.id, '30')];
    await admin.post(`/admin/advances/${b.id}/reject`).send({ reason: 'No' }).expect(201);
    const r = (await admin.post('/admin/advances/bulk-verify').send({ ids: [a.id, b.id, c.id, a.id], accountId: w }).expect(200)).body;
    expect(r.verified.map((x: AdvanceDTO) => x.id)).toEqual([a.id, c.id]); expect(r.failed).toMatchObject([{ id: b.id }]); expect(await balance(w)).toBe('40.00');
    await store.post('/admin/advances/bulk-verify').send({ ids: [a.id] }).expect(403);
  });

  it('searches by order, transaction ID and phone, counts the tabs, warns of a used ID and exports the same rows', async () => {
    const o = await order(); const a = await advance(o.id, '11', { senderPhone: '01999888777' }); const b = await advance(o.id, '12');
    await admin.post(`/admin/advances/${b.id}/verify`).expect(201);
    const get = async (q: object) => (await admin.get('/admin/advances').query({ page: 1, status: 'ALL', ...q }).expect(200)).body;
    expect(await get({ q: o.number })).toMatchObject({ total: 2, totalAmount: '23.00', counts: { PENDING: 1, VERIFIED: 1 } });
    expect((await get({ q: a.transactionId.toLowerCase() })).items.map((x: AdvanceDTO) => x.id)).toEqual([a.id]);
    expect((await get({ q: '01999888777', status: 'PENDING', method: 'BKASH', from: dayAt(0), to: dayAt(0) })).total).toBeGreaterThan(0);
    expect((await get({ q: o.number, to: dayAt(-1) })).total).toBe(0);
    expect(Array.isArray((await admin.get('/admin/advances').expect(200)).body)).toBe(true);
    expect((await admin.get('/admin/advances/check').query({ transactionId: ` ${a.transactionId.toLowerCase()} ` }).expect(200)).body.taken).toMatchObject({ orderNumber: o.number, status: 'PENDING' });
    expect((await admin.get('/admin/advances/check').query({ transactionId: uniq('free') }).expect(200)).body.taken).toBeNull();
    const csv = (await admin.get('/admin/advances/export.csv').query({ q: o.number, status: 'ALL' }).expect(200)).text;
    expect(csv).toContain(a.transactionId); expect(csv).toContain('23.00');
  });

  it('keeps a payment screenshot private', async () => {
    const o = await order(); const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#c33' } }).png().toBuffer();
    const a = (await admin.post(`/admin/orders/${o.id}/advances`).field({ method: 'BKASH', transactionId: uniq('MI'), amount: '5' }).attach('image', png, { filename: 'p.png', contentType: 'image/png' }).expect(201)).body as AdvanceDTO;
    expect(a.proof).toMatch(/\.webp$/);
    expect((await admin.get(`/admin/advances/image/${a.proof}`).expect(200)).headers['content-type']).toBe('image/webp');
    await store.get(`/admin/advances/image/${a.proof}`).expect(403); await admin.get('/admin/advances/image/..%2Fx.webp').expect(404);
    expect((await t.client().get(`/media/advances/${a.proof}`)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('Refunds', () => {
  it('a pending refund reserves the money, paying it lowers the net sale and the wallet, cancelling puts both back', async () => {
    const [w, o] = [await wallet({ openingBalance: '1000' }), await order()]; const a = await advance(o.id, '500'); await admin.post(`/admin/advances/${a.id}/verify`).expect(201);
    const before = await money(o.id);
    const refund = (b: object) => admin.post(`/admin/orders/${o.id}/refunds`).send({ method: 'BKASH', ...b });
    const p = (await refund({ amount: '200', status: 'PENDING' }).expect(201)).body as RefundDTO;
    expect(p).toMatchObject({ status: 'PENDING', reference: null, account: null, paidAt: null });
    expect(await money(o.id)).toMatchObject({ refundable: '300.00', netSale: before.netSale }); expect(await balance(w)).toBe('1000.00');
    await refund({ amount: '300.01', reference: 'x' }).expect(400); await refund({ amount: '1' }).expect(400);
    await admin.post(`/admin/advances/${a.id}/reject`).send({ reason: 'x' }).expect(400); // it would leave the pending refund uncovered
    await admin.post(`/admin/refunds/${p.id}/pay`).send({ method: 'NAGAD', accountId: w }).expect(400);
    const both = await Promise.all([1, 2].map((n) => admin.post(`/admin/refunds/${p.id}/pay`).send({ method: 'NAGAD', reference: `R${n}`, accountId: w })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await balance(w)).toBe('800.00'); expect(Number((await money(o.id)).netSale)).toBe(Number(before.netSale) - 200);
    await admin.post(`/admin/refunds/${p.id}/cancel`).send({}).expect(400);
    expect((await admin.post(`/admin/refunds/${p.id}/cancel`).send({ note: 'Bounced' }).expect(201)).body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Bounced' });
    await admin.post(`/admin/refunds/${p.id}/cancel`).send({ note: 'x' }).expect(409);
    expect(await balance(w)).toBe('1000.00'); expect(await money(o.id)).toMatchObject({ refundable: '500.00', netSale: before.netSale });
    expect((await t.db.auditLog.findMany({ where: { entityType: 'Refund', entityId: p.id }, orderBy: { createdAt: 'asc' } })).map((l) => l.action).slice(-2)).toEqual(['refund.pay', 'refund.cancel']);
  });

  it('lists by status and order, exports, and is closed to staff without the permission', async () => {
    const [w, o] = [await wallet({ openingBalance: '10' }), await order()]; const a = await advance(o.id, '90'); await admin.post(`/admin/advances/${a.id}/verify`).expect(201);
    await admin.post(`/admin/orders/${o.id}/refunds`).send({ method: 'CASH', amount: '40', reference: 'V-1', accountId: w }).expect(201); await admin.post(`/admin/orders/${o.id}/refunds`).send({ method: 'CASH', amount: '5', status: 'PENDING' }).expect(201);
    expect(await balance(w)).toBe('-30.00');
    const r = (await admin.get('/admin/refunds').query({ q: o.number, status: 'PAID' }).expect(200)).body;
    expect(r).toMatchObject({ total: 1, totalAmount: '40.00', counts: { PAID: 1, PENDING: 1 } }); expect(r.items[0]).toMatchObject({ orderNumber: o.number, account: { id: w } });
    expect((await admin.get('/admin/refunds/export.csv').query({ q: o.number }).expect(200)).text).toContain('45.00');
    await store.get('/admin/refunds').expect(403);
    expect((await admin.get('/admin/accounts/overview').expect(200)).body.pendingRefunds.count).toBeGreaterThan(0);
  });
});

describe('Cash receipts', () => {
  it('puts the money in a wallet on the day it came and takes it out when reversed', async () => {
    const w = await wallet(); const take = (b: object) => admin.post(`/admin/delivery-partners/${partner.id}/cash-receipts`).send(b);
    await take({ amount: '10', method: 'BKASH', accountId: w }).expect(400); await take({ amount: '10', receivedAt: dayAt(1) }).expect(400);
    const r = (await take({ amount: '750.25', method: 'BKASH', reference: 'TRX9', accountId: w, receivedAt: dayAt(-2) }).expect(201)).body as CashReceiptDTO;
    expect(r).toMatchObject({ method: 'BKASH', reference: 'TRX9', account: { id: w } }); expect(new Date(r.receivedAt).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' })).toBe(dayAt(-2));
    expect(await balance(w)).toBe('750.25');
    const get = async (q: object) => (await admin.get('/admin/cash-receipts').query({ partnerId: partner.id, ...q }).expect(200)).body;
    expect(await get({ q: r.voucherNumber, method: 'BKASH', from: dayAt(-2), to: dayAt(-2) })).toMatchObject({ total: 1, totalAmount: '750.25' });
    await admin.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: 'Wrong man' }).expect(201); expect(await balance(w)).toBe('0.00');
    const all = await get({ q: r.voucherNumber }); expect(all).toMatchObject({ total: 2, totalAmount: '0.00' }); expect(all.items.map((x: { reversed: boolean }) => x.reversed)).toEqual([false, true]);
    expect((await admin.get('/admin/cash-receipts/export.csv').query({ partnerId: partner.id }).expect(200)).text).toContain(`Reversal of ${r.voucherNumber}`);
    await store.get('/admin/cash-receipts').expect(403);
  });
});
