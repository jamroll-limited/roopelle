import { PERMISSIONS as P } from '@roopelle/shared';
import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashToken } from '../src/common/auth.js';
import { config } from '../src/config.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { sslcommerz } from '../src/modules/orders/payments.js';
import { StockService } from '../src/modules/stock/stock.service.js';
import { address, boot, dhakaStationId, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const stock = t.app.get(StockService); const orders = t.app.get(OrdersService);
afterAll(async () => { await t.app.close(); });

const STATUSES = ['PENDING', 'REJECTED', 'CONFIRMED', 'PACKED', 'HANDED_OVER', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED', 'CANCELLED'];
const password = 'Password123';
const dhaka = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const make = async (v = {}) => (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 100, ...v })).expect(201)).body;
const vid = (p: { variants: { id: string }[] }) => p.variants[0].id;
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const batchQty = async (id: string) => (await t.db.stockBatch.findUniqueOrThrow({ where: { id } })).quantity;
const receive = (variantId: string, quantity: number, code: string, extra: { expiresAt?: Date; unitCost?: string } = {}) => t.db.$transaction((tx) => stock.receive(tx, { variantId, quantity, kind: 'IMPORT', code, ...extra }));
/** A COD order for one variant, optionally for a phone, a Police station and a signed-in customer. */
const buy = async (variantId: string, o: { qty?: number; phone?: string; station?: string; as?: TestClient } = {}) => {
  const c = o.as ?? t.client(); const phone = o.phone ?? `018${randomInt(10000000, 100000000)}`; const station = o.station ?? (await dhakaStationId(t.db));
  await c.post('/cart/items').send({ variantId, quantity: o.qty ?? 1 }).expect(201);
  await c.put('/cart/shipping').send({ policeStationId: station }).expect(200);
  const r = (await c.post('/checkout').send({ phone, shippingAddress: { ...address, phone, policeStationId: station }, paymentMethod: 'cod', acceptTerms: true }).expect(201)).body;
  return t.db.order.findUniqueOrThrow({ where: { number: Number(r.orderNumber.slice(3)) }, include: { items: true } });
};
const online = (id: string) => t.db.order.update({ where: { id }, data: { paymentMethod: 'sslcommerz', paymentStatus: 'UNPAID' } });
const num = (o: { number: number }) => `RP-${o.number}`;
const to = async (id: string, ...steps: string[]) => {
  for (const status of steps) {
    if (status === 'REJECTED') await admin.post(`/admin/orders/${id}/reject`).send({ reason: 'Customer unreachable' }).expect(200);
    else if (status === 'HANDED_OVER') await t.handOver(admin, id);
    else if (['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'].includes(status)) {
      const o = await t.db.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
      await admin.post(`/admin/orders/${id}/outcome`).send({ outcome: status, cashCollected: status === 'DELIVERED' ? String(o.grandTotal) : '0', lines: status === 'PARTIAL_DELIVERY' ? [{ itemId: o.items[0].id, keptQuantity: 1 }] : [] }).expect(200);
    } else await admin.patch(`/admin/orders/${id}/status`).send({ status, notifyCustomer: false }).expect(200);
  }
};
const confirm = (id: string, body: object = {}) => admin.post(`/admin/orders/${id}/confirm`).send(body);
const cancel = (id: string, body: object = { reason: 'Out of stock' }, c: TestClient = admin) => c.post(`/admin/orders/${id}/cancel`).send(body);
const status = async (id: string) => (await t.db.order.findUniqueOrThrow({ where: { id } })).status;
const find = async (q: string) => (await admin.get(`/admin/orders?${q}`).expect(200)).body;
const ids = async (q: string) => ((await find(`${q}&perPage=100`)).items as { id: string }[]).map((x) => x.id).sort();
const logs = (orderId: string) => t.db.orderLog.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } });
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('stat')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Status Tester', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200);
  return c;
};
const adminId = async () => (await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } })).id;
// The filter matches anywhere in a phone, including orders from other test files.
let nextStem = 200000;
async function unusedStem() {
  let stem: string;
  do { stem = String(nextStem++); } while (await t.db.order.findFirst({ where: { phone: { contains: stem } }, select: { id: true } }));
  return stem;
}
const phoneOf = (s: string, i: number) => `018${s}${String(i).padStart(2, '0')}`;

describe('Cancel before Handover', () => {
  it('keeps product sales in step with a quantity edit and reverses the edited count on cancellation', async () => {
    const p = await make(); const o = await buy(vid(p), { qty: 2 });
    const sales = async () => (await t.db.product.findUniqueOrThrow({ where: { id: p.id } })).salesCount;
    expect(await sales()).toBe(2);
    await confirm(o.id, { items: [{ itemId: o.items[0].id, quantity: 3 }] }).expect(200);
    expect(await sales()).toBe(3);
    await cancel(o.id).expect(200);
    expect(await sales()).toBe(0);
  });

  it('from Confirmed, gives every line back to the Batch it came from (not to whichever expires first), logs the reason and audits', async () => {
    const v = vid(await make({ stockQuantity: 0 }));
    const soon = await receive(v, 2, 'SOON', { expiresAt: day('2027-03-01'), unitCost: '10.00' });
    const later = await receive(v, 5, 'LATER', { unitCost: '20.00' });
    const a = await buy(v, { qty: 4 }); await confirm(a.id).expect(200);
    expect([await batchQty(soon.id), await batchQty(later.id), await onHand(v)]).toEqual([0, 3, 3]);
    const b = await buy(v, { qty: 2 }); await confirm(b.id).expect(200); // takes from LATER only: SOON is empty
    const early = await receive(v, 3, 'EARLY', { expiresAt: day('2027-01-01') }); // would be first in line now

    const res = await cancel(a.id, { reason: 'Customer unreachable', note: 'Phone off twice' }).expect(200);
    expect(res.body).toEqual({ id: a.id, status: 'CANCELLED' });
    expect([await batchQty(soon.id), await batchQty(later.id), await batchQty(early.id)]).toEqual([2, 3, 3]);
    expect(await onHand(v)).toBe(8);
    const moves = (kind: string) => t.db.stockMovement.findMany({ where: { referenceType: 'order', referenceId: a.id, kind: kind as 'SALE' }, orderBy: { seq: 'asc' } }).then((r) => r.map((m) => [m.batchId, m.quantity]));
    expect(await moves('CANCEL')).toEqual([[soon.id, 2], [later.id, 2]]);
    expect(await moves('SALE')).toEqual([[soon.id, -2], [later.id, -2]]);

    const after = await t.db.order.findUniqueOrThrow({ where: { id: a.id } });
    expect([after.status, after.stockReleased]).toEqual(['CANCELLED', true]); expect(after.cancelledAt).not.toBeNull();
    const row = (await logs(a.id)).find((l) => l.field === 'status' && l.toValue === 'CANCELLED')!;
    expect([row.fromValue, row.actorId, row.note]).toEqual(['CONFIRMED', await adminId(), 'Customer unreachable: Phone off twice']);
    const hist = await t.db.orderStatusHistory.findFirstOrThrow({ where: { orderId: a.id, toStatus: 'CANCELLED' } });
    expect([hist.fromStatus, hist.note]).toEqual(['CONFIRMED', 'Customer unreachable: Phone off twice']);
    expect(await t.db.auditLog.findFirst({ where: { action: 'order.cancel', entityId: a.id } })).not.toBeNull();
    await cancel(a.id).expect(400); // not twice: the stock does not come back again
    expect(await onHand(v)).toBe(8);
  });

  it('from Packed gives the stock back too, with the plain reason as the Order log note', async () => {
    const v = vid(await make({ stockQuantity: 0 }));
    const one = await receive(v, 1, 'ONE', { expiresAt: day('2027-02-01') }); const four = await receive(v, 4, 'FOUR');
    const o = await buy(v, { qty: 3 }); await to(o.id, 'CONFIRMED', 'PACKED');
    expect([await batchQty(one.id), await batchQty(four.id)]).toEqual([0, 2]);
    await cancel(o.id, { reason: 'Out of stock' }).expect(200);
    expect([await batchQty(one.id), await batchQty(four.id), await onHand(v)]).toEqual([1, 4, 5]);
    expect((await logs(o.id)).find((l) => l.toValue === 'CANCELLED')).toMatchObject({ fromValue: 'PACKED', note: 'Out of stock' });
    expect(await status(o.id)).toBe('CANCELLED');
  });

  it('is refused from Handed over or later, from Pending and from a closed order, and changes nothing', async () => {
    const v = vid(await make());
    const flows: [string, string[]][] = [['HANDED_OVER', ['CONFIRMED', 'PACKED', 'HANDED_OVER']], ['DELIVERED', ['CONFIRMED', 'PACKED', 'HANDED_OVER', 'DELIVERED']], ['PARTIAL_DELIVERY', ['CONFIRMED', 'PACKED', 'HANDED_OVER', 'PARTIAL_DELIVERY']], ['RETURNED', ['CONFIRMED', 'PACKED', 'HANDED_OVER', 'RETURNED']], ['PENDING', []], ['REJECTED', ['REJECTED']]];
    for (const [expected, steps] of flows) {
      const o = await buy(v, { qty: expected === 'PARTIAL_DELIVERY' ? 2 : 1 }); await to(o.id, ...steps);
      const before = await onHand(v);
      const res = await cancel(o.id).expect(400);
      if (['HANDED_OVER', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'].includes(expected)) expect(res.body.message).toMatch(/already handed over/);
      expect([await status(o.id), await onHand(v)]).toEqual([expected, before]);
      expect(await t.db.auditLog.count({ where: { action: 'order.cancel', entityId: o.id } })).toBe(0);
    }
    const c = await buy(v); await to(c.id, 'CONFIRMED'); // the generic route never cancels, even a Confirmed order
    await admin.patch(`/admin/orders/${c.id}/status`).send({ status: 'CANCELLED' }).expect(400);
  });

  it('needs a reason from the list, and follows the list when it is edited', async () => {
    const v = vid(await make()); const o = await buy(v); await to(o.id, 'CONFIRMED');
    const stockNow = await onHand(v);
    for (const body of [{}, { reason: '' }, { reason: 'Because I felt like it' }]) {
      const res = await cancel(o.id, body).expect(400);
      expect(res.body.errors?.[0]?.path).toBe('reason');
    }
    expect([await status(o.id), await onHand(v)]).toEqual(['CONFIRMED', stockNow]);
    const defaults = (await admin.get('/admin/orders/cancel-reasons').expect(200)).body.reasons as string[];
    expect(defaults).toEqual(expect.arrayContaining(['Customer asked to cancel', 'Out of stock']));
    try {
      await admin.put('/admin/settings/order.cancelReasons').send({ value: ['Only this one'] }).expect(200);
      expect((await admin.get('/admin/orders/cancel-reasons').expect(200)).body.reasons).toEqual(['Only this one']);
      await cancel(o.id, { reason: defaults[0] }).expect(400);
      await cancel(o.id, { reason: 'Only this one' }).expect(200);
    } finally { await admin.put('/admin/settings/order.cancelReasons').send({ value: defaults }).expect(200); }
  });
});

it('holds a backorder in Pending until stock covers every unit, then reverses the full sale on Cancel', async () => {
  const v = vid(await make({ stockQuantity: 2, allowBackorder: true }));
  const o = await buy(v, { qty: 3 });
  await confirm(o.id).expect(409);
  expect([await status(o.id), await onHand(v)]).toEqual(['PENDING', 2]);
  await receive(v, 1, 'RESTOCK');
  await confirm(o.id).expect(200);
  expect(await onHand(v)).toBe(0);
  await cancel(o.id).expect(200);
  expect(await onHand(v)).toBe(3);
});

it('allows corrected COD cash after a Delivered outcome, but not more than the revised total', async () => {
  const o = await buy(vid(await make()), { qty: 2 });
  await to(o.id, 'CONFIRMED', 'PACKED', 'HANDED_OVER', 'DELIVERED');
  const revise = (cashCollected: string) => admin.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'PARTIAL_DELIVERY', lines: [{ itemId: o.items[0].id, keptQuantity: 1 }], cashCollected, note: 'Customer kept one unit' });
  await revise(String(o.grandTotal)).expect(400);
  await revise('1').expect(200);
  const corrected = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
  expect(corrected.cashCollected?.toFixed(2)).toBe('1.00');
  expect(corrected.status).toBe('PARTIAL_DELIVERY');
});

describe('an unpaid online order and the Pending queue', () => {
  const pay = (orderId: string) => t.db.payment.findFirstOrThrow({ where: { orderId } });
  beforeAll(() => { config.SSLCOMMERZ_STORE_ID = 'test'; config.SSLCOMMERZ_STORE_PASSWORD = 'test'; });
  afterAll(() => { config.SSLCOMMERZ_STORE_ID = undefined; config.SSLCOMMERZ_STORE_PASSWORD = undefined; vi.restoreAllMocks(); });
  const gateway = (orderId: string, body: Record<string, string>) => pay(orderId).then((p) => t.raw().post('/api/v1/payments/sslcommerz/ipn').type('form').send({ tran_id: p.id, ...body }).expect(200));
  const prepaid = async (v: string, o: Parameters<typeof buy>[1] = {}) => { const order = await buy(v, o); await online(order.id); await t.db.payment.updateMany({ where: { orderId: order.id }, data: { provider: 'sslcommerz', status: 'PENDING' } }); return order; };

  it('flags a payment that validates after cancellation instead of announcing a new Pending order', async () => {
    const o = await prepaid(vid(await make())); const p = await pay(o.id);
    const validate = vi.spyOn(sslcommerz, 'validate').mockImplementationOnce(async () => {
      await gateway(o.id, { status: 'FAILED' });
      return { valid: true, amountMinor: Math.round(Number(p.amount) * 100), currency: p.currency, transactionId: p.id, raw: {} };
    });
    try { await gateway(o.id, { val_id: 'delayed', status: 'VALID' }); } finally { validate.mockRestore(); }
    await gateway(o.id, { val_id: 'delayed', status: 'VALID' });
    expect(await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ status: 'CANCELLED', paymentStatus: 'PAID' });
    expect(await t.db.orderNote.count({ where: { orderId: o.id, body: { contains: 'Refund or review required' } } })).toBe(1);
    expect((await logs(o.id)).some((l) => l.note === 'Payment confirmed')).toBe(false);
  });

  it('stays in Awaiting payment and cannot be confirmed, rejected or cancelled by staff until paid', async () => {
    const v = vid(await make()); const s = await unusedStem(); const ph = phoneOf(s, 1);
    const o = await prepaid(v, { phone: ph }); const cod = await buy(v, { phone: phoneOf(s, 2) });
    expect(await ids(`phone=${s}&status=PENDING`)).toEqual([cod.id]);
    expect(await ids(`phone=${s}&awaiting=1`)).toEqual([o.id]);
    expect(await ids(`phone=${s}`)).toEqual([cod.id, o.id].sort());
    expect((await find(`phone=${s}`)).counts).toMatchObject({ all: 2, awaiting: 1, PENDING: 1 });
    expect((await find(`phone=${s}&status=PENDING`)).counts).toMatchObject({ all: 2, awaiting: 1, PENDING: 1 }); // tabs ignore the tab being shown

    await confirm(o.id).expect(400);
    await admin.patch(`/admin/orders/${o.id}/status`).send({ status: 'CONFIRMED' }).expect(400);
    await admin.patch(`/admin/orders/${o.id}/status`).send({ status: 'CANCELLED' }).expect(400);
    await cancel(o.id).expect(400);
    const reason = 'Customer unreachable';
    await admin.post(`/admin/orders/${o.id}/reject`).send({ reason }).expect(400);
    const bulk = await admin.post('/admin/orders/bulk').send({ ids: [o.id], status: 'REJECTED', reason }).expect(200);
    expect(bulk.body).toMatchObject({ updated: 0, failed: [{ message: expect.stringMatching(/not been paid/) }] });
    expect(await t.db.stockMovement.count({ where: { referenceId: o.id } })).toBe(0);
    expect(await status(o.id)).toBe('PENDING');
  });

  it('joins Pending only when the gateway callback succeeds, and a later failed callback cannot cancel it', async () => {
    const v = vid(await make()); const s = await unusedStem();
    const o = await prepaid(v, { phone: phoneOf(s, 1) }); const p = await pay(o.id);
    const validate = vi.spyOn(sslcommerz, 'validate').mockResolvedValue({ valid: true, amountMinor: Math.round(Number(p.amount) * 100), currency: p.currency, transactionId: p.id, raw: {} });
    await gateway(o.id, { val_id: 'v1', status: 'VALID' });
    expect(validate).toHaveBeenCalled();
    expect(await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ status: 'PENDING', paymentStatus: 'PAID' });
    expect(await ids(`phone=${s}&status=PENDING`)).toEqual([o.id]);
    expect(await ids(`phone=${s}&awaiting=1`)).toEqual([]);
    await gateway(o.id, { status: 'FAILED' }); // a forged failure after payment changes nothing
    expect(await status(o.id)).toBe('PENDING');
    await confirm(o.id).expect(200);
    expect(await status(o.id)).toBe('CONFIRMED');
    validate.mockRestore();
    const token = uniq('token'); await t.db.order.update({ where: { id: o.id }, data: { accessTokenHash: hashToken(token) } });
    await t.db.paymentTransaction.updateMany({ where: { paymentId: p.id, type: 'VALIDATE' }, data: { payload: { bank_tran_id: 'BANK1', card_type: 'VISA', store_amount: '1' } } });
    expect((await t.client().get(`/orders/RP-${o.number}?token=${token}`).expect(200)).body.onlinePayment).toEqual({ transactionId: 'BANK1', cardType: 'VISA' });

    const wrong = await prepaid(v); const wp = await pay(wrong.id); // a validation that does not match the order is not a payment
    vi.spyOn(sslcommerz, 'validate').mockResolvedValue({ valid: true, amountMinor: 1, currency: wp.currency, transactionId: wp.id, raw: {} });
    await gateway(wrong.id, { val_id: 'v2', status: 'VALID' });
    expect(await t.db.order.findUniqueOrThrow({ where: { id: wrong.id } })).toMatchObject({ status: 'PENDING', paymentStatus: 'UNPAID' });
    vi.restoreAllMocks();
  });

  it('sends the customer back to a page that says whether the payment was cancelled or failed', async () => {
    const v = vid(await make());
    for (const [g, word] of [['CANCELLED', 'cancelled'], ['FAILED', 'failed']]) {
      const o = await prepaid(v); const p = await pay(o.id);
      const r = await t.raw().post('/api/v1/payments/sslcommerz/return').type('form').send({ tran_id: p.id, status: g }).expect(303);
      expect(r.headers.location).toMatch(new RegExp(`/order/RP-${o.number}\\?payment=${word}$`));
    }
  });

  it('a failed or cancelled payment ends the order as Cancelled with payment Failed, never in Pending, and needs no stock back', async () => {
    const v = vid(await make()); const before = await onHand(v); const s = await unusedStem();
    for (const g of ['FAILED', 'CANCELLED']) {
      const o = await prepaid(v, { phone: phoneOf(s, g === 'FAILED' ? 1 : 2) });
      await gateway(o.id, { status: g });
      expect(await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ status: 'CANCELLED', paymentStatus: 'FAILED' });
      expect((await pay(o.id)).status).toBe('FAILED');
      expect((await logs(o.id)).find((l) => l.toValue === 'CANCELLED')?.note).toContain(`gateway: ${g.toLowerCase()}`);
      expect(await t.db.stockMovement.count({ where: { referenceId: o.id } })).toBe(0);
    }
    expect(await ids(`phone=${s}&status=PENDING`)).toEqual([]);
    expect(await ids(`phone=${s}&awaiting=1`)).toEqual([]);
    expect((await find(`phone=${s}`)).counts).toMatchObject({ all: 2, awaiting: 0, PENDING: 0, CANCELLED: 2 });
    expect(await onHand(v)).toBe(before);
    expect(await t.db.orderStatusHistory.count({ where: { toStatus: 'PENDING', orderId: { in: await t.db.order.findMany({ where: { phone: { startsWith: `018${s}` } }, select: { id: true } }).then((r) => r.map((x) => x.id)) }, fromStatus: { not: null } } })).toBe(0);
  });

  it('ends an unpaid online order after the payment window, and only that one', async () => {
    const v = vid(await make());
    const stale = await prepaid(v); const fresh = await prepaid(v); const paid = await prepaid(v); const oldCod = await buy(v);
    await t.db.order.update({ where: { id: paid.id }, data: { paymentStatus: 'PAID' } });
    const ago = new Date(Date.now() - 2 * 3_600_000);
    for (const o of [stale, paid, oldCod]) await t.db.order.update({ where: { id: o.id }, data: { placedAt: ago } });
    await orders.expireUnpaid();
    expect(await t.db.order.findUniqueOrThrow({ where: { id: stale.id } })).toMatchObject({ status: 'CANCELLED', paymentStatus: 'FAILED' });
    expect([await status(fresh.id), await status(paid.id), await status(oldCod.id)]).toEqual(['PENDING', 'PENDING', 'PENDING']);
  });

  it('is cancelled by its customer as Cancelled (payment Failed); a COD Pending order they cancel is Rejected; a paid or Confirmed one is refused', async () => {
    const v = vid(await make()); const c = t.client(); const other = t.client();
    await t.register(c, { name: 'Cancel Buyer', email: `${uniq('cb')}@test.local`, password }); await t.register(other, { name: 'Other Buyer', email: `${uniq('ob')}@test.local`, password });
    const [unpaid, codOrder, paid, confirmed] = [await prepaid(v, { as: c }), await buy(v, { as: c }), await prepaid(v, { as: c }), await buy(v, { as: c })];
    await t.db.order.update({ where: { id: paid.id }, data: { paymentStatus: 'PAID' } }); await to(confirmed.id, 'CONFIRMED');
    const account = (await c.get('/account/orders').expect(200)).body.find((o: { id: string }) => o.id === confirmed.id);
    expect(account.items[0]).not.toHaveProperty('unitCost');
    expect(account.items[0]).not.toHaveProperty('batchId');
    expect(account).not.toHaveProperty('targetCreditId');
    const own = (o: { number: number }, as = c) => as.post(`/account/orders/${num(o)}/cancel`);

    await own(unpaid, other).expect(404);
    await own(unpaid).expect(200);
    expect(await t.db.order.findUniqueOrThrow({ where: { id: unpaid.id } })).toMatchObject({ status: 'CANCELLED', paymentStatus: 'FAILED' });
    await own(codOrder).expect(200);
    expect(await status(codOrder.id)).toBe('REJECTED');
    await own(paid).expect(403); await own(confirmed).expect(403); await own(unpaid).expect(403);
    expect([await status(paid.id), await status(confirmed.id)]).toEqual(['PENDING', 'CONFIRMED']);
  });
});

describe('status tabs', () => {
  it('count what each tab lists, under every filter, and say so with concrete numbers', async () => {
    const v = vid(await make()); const s = await unusedStem();
    const [savar, mirpur] = await t.db.policeStation.findMany({ where: { district: { name: 'Dhaka' }, name: { in: ['Savar', 'Mirpur Model'] } }, orderBy: { name: 'desc' } });
    const at = (i: number, station = savar.id) => buy(v, { phone: phoneOf(s, i), station });
    await at(1); await at(2, mirpur.id); const c = await at(3); const d = await at(4); const e = await at(5, mirpur.id); const f = await at(6); // the first two stay Pending
    const g = await at(7); await online(g.id); const h = await at(8, mirpur.id); const i = await at(9);
    await confirm(c.id, { deliveryDate: dhaka(4) }).expect(200);
    await to(d.id, 'CONFIRMED', 'PACKED'); await to(e.id, 'CONFIRMED'); await cancel(e.id).expect(200);
    await to(f.id, 'REJECTED'); await to(h.id, 'CONFIRMED', 'PACKED', 'HANDED_OVER'); await to(i.id, 'CONFIRMED', 'PACKED', 'HANDED_OVER', 'DELIVERED');
    await t.db.order.update({ where: { id: i.id }, data: { placedAt: new Date(Date.now() - 10 * 86_400_000) } });

    const tabs = async (filters: string) => {
      const base = `phone=${s}${filters ? `&${filters}` : ''}`; const first = await find(`${base}&perPage=1`); const { counts } = first;
      for (const st of STATUSES) expect(counts[st], `${st} with ${filters}`).toBe((await find(`${base}&status=${st}&perPage=1`)).total);
      expect(counts.awaiting, `awaiting with ${filters}`).toBe((await find(`${base}&awaiting=1&perPage=1`)).total);
      expect(counts.all).toBe(first.total);
      expect(counts.all).toBe(counts.awaiting + STATUSES.reduce((n, st) => n + counts[st], 0));
      expect((await find(`${base}&status=CONFIRMED`)).counts).toEqual(counts); // showing a tab does not change the tabs
      return counts;
    };
    const zero = { ...Object.fromEntries(STATUSES.map((st) => [st, 0])), awaiting: 0 };
    expect(await tabs('')).toEqual({ ...zero, all: 9, awaiting: 1, PENDING: 2, CONFIRMED: 1, PACKED: 1, CANCELLED: 1, REJECTED: 1, HANDED_OVER: 1, DELIVERED: 1 });
    expect(await tabs(`station=${savar.id}`)).toEqual({ ...zero, all: 6, awaiting: 1, PENDING: 1, CONFIRMED: 1, PACKED: 1, REJECTED: 1, DELIVERED: 1 }); // a, c, d, f, g(awaiting), i
    expect(await tabs(`station=${mirpur.id}`)).toEqual({ ...zero, all: 3, PENDING: 1, CANCELLED: 1, HANDED_OVER: 1 });
    expect(await tabs(`from=${dhaka(-3)}`)).toEqual(expect.objectContaining({ all: 8, DELIVERED: 0 }));
    expect(await tabs(`to=${dhaka(-5)}`)).toEqual({ ...zero, all: 1, DELIVERED: 1 });
    expect(await tabs('payment=PAID')).toEqual({ ...zero, all: 1, DELIVERED: 1 });
    expect(await tabs('payment=UNPAID')).toEqual(expect.objectContaining({ all: 8, awaiting: 1, DELIVERED: 0 }));
    expect(await tabs(`deliveryFrom=${dhaka(4)}&deliveryTo=${dhaka(4)}`)).toEqual({ ...zero, all: 1, CONFIRMED: 1 });
    expect(await tabs(`station=${savar.id}&from=${dhaka(-3)}&deliveryFrom=${dhaka(1)}`)).toEqual({ ...zero, all: 2, CONFIRMED: 1, PACKED: 1 }); // c, d
    expect(await tabs('min=999999')).toEqual({ ...zero, all: 0 });
  });
});

describe('order list filters', () => {
  it('combine with AND: order date, Delivery date, Police station and phone', async () => {
    const v = vid(await make()); const s = await unusedStem();
    const [savar, mirpur] = await t.db.policeStation.findMany({ where: { district: { name: 'Dhaka' }, name: { in: ['Savar', 'Mirpur Model'] } }, orderBy: { name: 'desc' } });
    const o1 = await buy(v, { phone: phoneOf(s, 1), station: savar.id }); await confirm(o1.id).expect(200); // delivery tomorrow
    const o2 = await buy(v, { phone: phoneOf(s, 2), station: mirpur.id }); await confirm(o2.id, { deliveryDate: dhaka(4) }).expect(200);
    const o3 = await buy(v, { phone: phoneOf(s, 3), station: savar.id }); await t.db.order.update({ where: { id: o3.id }, data: { placedAt: new Date(Date.now() - 10 * 86_400_000) } }); // Pending, no delivery date
    const o4 = await buy(v, { phone: phoneOf(s, 4), station: savar.id }); await confirm(o4.id, { deliveryDate: dhaka(4) }).expect(200);
    const want = (...os: { id: string }[]) => os.map((o) => o.id).sort();
    const q = (f: string) => ids(`phone=${s}${f ? `&${f}` : ''}`);

    expect(await q('')).toEqual(want(o1, o2, o3, o4));
    expect(await q(`station=${savar.id}`)).toEqual(want(o1, o3, o4));
    expect(await q(`station=${mirpur.id}`)).toEqual(want(o2));
    expect(await q(`station=${savar.id}&from=${dhaka(0)}`)).toEqual(want(o1, o4));
    expect(await q(`station=${savar.id}&from=${dhaka(0)}&deliveryFrom=${dhaka(3)}`)).toEqual(want(o4));
    expect(await q(`deliveryFrom=${dhaka(1)}&deliveryTo=${dhaka(1)}`)).toEqual(want(o1));
    expect(await q(`deliveryFrom=${dhaka(2)}`)).toEqual(want(o2, o4));
    expect(await q(`deliveryTo=${dhaka(2)}`)).toEqual(want(o1)); // no delivery date yet is not a match
    expect(await q(`from=${dhaka(-20)}&to=${dhaka(-5)}`)).toEqual(want(o3));
    expect(await q(`from=${dhaka(-20)}&to=${dhaka(-5)}&station=${mirpur.id}`)).toEqual([]);
    expect(await q(`to=${dhaka(-10)}`)).toEqual(want(o3)); // the whole last day counts
    expect(await q(`status=PENDING&station=${savar.id}`)).toEqual(want(o3));
    expect(await q(`status=CONFIRMED&station=${savar.id}&from=${dhaka(0)}`)).toEqual(want(o1, o4));
    expect(await q(`status=CONFIRMED&station=${savar.id}&deliveryFrom=${dhaka(4)}&deliveryTo=${dhaka(4)}&from=${dhaka(0)}&to=${dhaka(0)}`)).toEqual(want(o4));

    // phone: whole, partial, with the country code, and together with the rest
    expect(await ids(`phone=${phoneOf(s, 2)}`)).toEqual(want(o2));
    expect(await ids(`phone=%2B88${phoneOf(s, 2)}`)).toEqual(want(o2));
    expect(await ids(`phone=88${phoneOf(s, 2)}`)).toEqual(want(o2));
    expect(await ids(`phone=${s}03`)).toEqual(want(o3));
    expect(await ids(`phone=${phoneOf(s, 2)}&station=${savar.id}`)).toEqual([]);
    expect(await ids(`phone=${phoneOf(s, 4)}&station=${savar.id}&deliveryFrom=${dhaka(4)}&from=${dhaka(0)}`)).toEqual(want(o4));
    expect((await find('phone=abc&perPage=1')).total).toBe((await find('perPage=1')).total); // not a number: ignored, like any broken filter
  });
});

describe('bulk status changes use the single-order rules', () => {
  const bulk = async (idList: string[], body: object, c: TestClient = admin) => (await c.post('/admin/orders/bulk').send({ ids: idList, ...body }).expect(200)).body as { updated: number; failed: { order: string; message: string }[] };

  it('cancels only Confirmed or Packed orders, with a reason, returns their stock, and lists the others with the single route’s message', async () => {
    const v = vid(await make({ stockQuantity: 50 }));
    const pending = await buy(v); const confirmed = await buy(v); const packed = await buy(v); const handed = await buy(v); const delivered = await buy(v); const unpaid = await buy(v); await online(unpaid.id);
    await to(confirmed.id, 'CONFIRMED'); await to(packed.id, 'CONFIRMED', 'PACKED'); await to(handed.id, 'CONFIRMED', 'PACKED', 'HANDED_OVER'); await to(delivered.id, 'CONFIRMED', 'PACKED', 'HANDED_OVER', 'DELIVERED');
    const held = await onHand(v); const all = [pending, confirmed, packed, handed, delivered, unpaid];

    await admin.post('/admin/orders/bulk').send({ ids: all.map((o) => o.id), status: 'CANCELLED' }).expect(400);
    await admin.post('/admin/orders/bulk').send({ ids: all.map((o) => o.id), status: 'CANCELLED', reason: 'Nonsense' }).expect(200).then((r) => expect(r.body.updated).toBe(0)); // each is refused: not a listed reason
    expect(await onHand(v)).toBe(held);
    const limited = await staff([P.ORDER_VIEW, P.ORDER_EDIT]);
    await limited.post('/admin/orders/bulk').send({ ids: [confirmed.id], status: 'CANCELLED', reason: 'Out of stock' }).expect(403);

    const res = await bulk(all.map((o) => o.id), { status: 'CANCELLED', reason: 'Customer asked to cancel' });
    expect(res.updated).toBe(2);
    expect(res.failed.map((f) => f.order).sort()).toEqual([pending, handed, delivered, unpaid].map(num).sort());
    expect(res.failed.find((f) => f.order === num(handed))!.message).toMatch(/already handed over/);
    expect(res.failed.find((f) => f.order === num(pending))!.message).toMatch(/Only a Confirmed or Packed/);
    expect(res.failed.find((f) => f.order === num(unpaid))!.message).toMatch(/Only a Confirmed or Packed/);
    expect([await status(confirmed.id), await status(packed.id), await status(pending.id), await status(handed.id), await status(delivered.id), await status(unpaid.id)]).toEqual(['CANCELLED', 'CANCELLED', 'PENDING', 'HANDED_OVER', 'DELIVERED', 'PENDING']);
    expect(await onHand(v)).toBe(held + 2);
    expect((await logs(confirmed.id)).find((l) => l.toValue === 'CANCELLED')?.note).toBe('Customer asked to cancel');
    expect(await t.db.stockMovement.count({ where: { kind: 'CANCEL', referenceId: { in: [confirmed.id, packed.id] } } })).toBe(2);
  });

  it('applies the transition table, the payment gate and the reject rules to every order, like the single routes', async () => {
    const v = vid(await make({ stockQuantity: 50 }));
    const a = await buy(v); const b = await buy(v); const c = await buy(v); const d = await buy(v); const e = await buy(v); const f = await buy(v); await online(f.id);

    const single = (await admin.patch(`/admin/orders/${a.id}/status`).send({ status: 'PACKED' }).expect(400)).body.message as string;
    let r = await bulk([a.id, b.id], { status: 'PACKED' });
    expect([r.updated, r.failed.map((x) => x.message)]).toEqual([0, [single, single]]); // Pending cannot be packed, in either route

    r = await bulk([a.id, b.id, f.id], { status: 'CONFIRMED' });
    expect([r.updated, r.failed.map((x) => [x.order, x.message])]).toEqual([2, [[num(f), 'This order has not been paid']]]);
    expect([await status(a.id), await status(f.id)]).toEqual(['CONFIRMED', 'PENDING']);
    expect(await t.db.stockMovement.count({ where: { referenceId: a.id, kind: 'SALE' } })).toBeGreaterThan(0); // Confirm took the stock, through the same routine

    r = await bulk([a.id, b.id, c.id], { status: 'PACKED' });
    expect([r.updated, r.failed.map((x) => x.order)]).toEqual([2, [num(c)]]);
    await admin.patch(`/admin/orders/${d.id}/status`).send({ status: 'REJECTED' }).expect(400);
    expect((await bulk([d.id], { status: 'REJECTED' })).updated).toBe(0);
    expect(await status(d.id)).toBe('PENDING');
    r = await bulk([a.id, d.id, e.id], { status: 'REJECTED', reason: 'Customer unreachable' }); // Pending only
    expect([r.updated, r.failed.map((x) => x.order)]).toEqual([2, [num(a)]]);
    expect(await t.db.order.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ status: 'REJECTED', rejectReason: 'Customer unreachable' });
    r = await bulk([d.id, a.id], { status: 'CONFIRMED' });
    expect(r.updated).toBe(0); // closed and already-confirmed orders do not move back
    const refused = await admin.patch(`/admin/orders/${a.id}/status`).send({ status: 'HANDED_OVER' }).expect(400);
    expect(refused.body.message).toMatch(/accepted Handover.*Pathao booking/);
    r = await bulk([a.id, b.id], { status: 'HANDED_OVER' });
    expect(r).toEqual({ updated: 0, failed: [a, b].map((o) => ({ order: num(o), message: refused.body.message })) });
    expect([await status(a.id), await status(b.id)]).toEqual(['PACKED', 'PACKED']);
    await t.handOver(admin, a.id, b.id);
    for (const outcome of ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED']) {
      const res = await admin.patch(`/admin/orders/${a.id}/status`).send({ status: outcome }).expect(400);
      expect(res.body.message).toMatch(/delivery outcome/i);
      r = await bulk([a.id, b.id], { status: outcome });
      expect(r).toEqual({ updated: 0, failed: [a, b].map((o) => ({ order: num(o), message: res.body.message })) });
    }
    for (const { id } of [a, b]) {
      const untouched = (await admin.get(`/admin/orders/${id}`).expect(200)).body;
      expect(untouched).toMatchObject({ status: 'HANDED_OVER', paymentStatus: 'UNPAID', outcomeAt: null, outcomeTotal: null, cashCollected: null, items: [{ keptQuantity: null }], payments: [{ status: 'UNPAID' }] });
      expect(untouched.statusHistory.map((entry: { toStatus: string }) => entry.toStatus)).toEqual(['PENDING', 'CONFIRMED', 'PACKED', 'HANDED_OVER']);
    }
    const delivered = await admin.post(`/admin/orders/${a.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: String(a.grandTotal) }).expect(200);
    expect(delivered.body.status).toBe('DELIVERED');
    await admin.post('/admin/orders/bulk').send({ ids: [a.id], status: 'SHIPPED' }).expect(400); // an old status is not a status any more
    await admin.post('/admin/orders/bulk').send({ ids: [a.id], status: 'AWAITING_PAYMENT' }).expect(400);
  });
});
