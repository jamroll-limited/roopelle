import { PERMISSIONS as P, type CashReceiptDTO, type DeliveryManLedgerDTO, type ReceivableReportDTO } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import { postOutcome } from '../src/modules/delivery/partner-ledger.js';
import { orderNumber } from '../src/modules/orders/orders.service.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const product = async (price: string) => (await admin.post('/admin/products').send(productBody({}, { regularPrice: price, stockQuantity: 500 })).expect(201)).body.variants[0].id as string;
const [vA, vB] = [await product('1000'), await product('500')];

interface Man { id: string; c: TestClient; partner: { id: string; name: string } }
const login = async (email: string) => { const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c; };
const staff = async (roles: string[]) => {
  const email = `${uniq('pl')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  return { id, c: await login(email) };
};
const as = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T20_').toUpperCase(), permissions }).expect(201)).body;
  return (await staff([role.name])).c;
};
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('PL '), phone: '01811111111', employeeId: u.id }).expect(201)).body;
  return { ...u, partner };
};

/** A Confirmed, Packed COD order for each entry of `specs` (a list of [variant, quantity] lines), all scanned into one Handover the Delivery man accepted. */
const handedOver = async (m: Man, specs: [string, number][][] = [[[vA, 2], [vB, 3]]]): Promise<Order[]> => {
  const ids: string[] = [];
  for (const lines of specs) {
    const c = t.client();
    for (const [variantId, quantity] of lines) await c.post('/cart/items').send({ variantId, quantity }).expect(201);
    const method = (await c.put('/cart/shipping').send({ policeStationId: station.id }).expect(200)).body.selectedShippingMethodId;
    const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, shippingMethodId: method, paymentMethod: 'cod', acceptTerms: true }).expect(201);
    const { id } = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
    await admin.post(`/admin/orders/${id}/confirm`).send({}).expect(200);
    ids.push(id);
  }
  await admin.post('/admin/orders/print').send({ ids }).expect(200);
  const h = (await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: tomorrow() }).expect(201)).body;
  const placed = await t.db.order.findMany({ where: { id: { in: ids } } });
  for (const id of ids) await admin.post(`/admin/handovers/${h.id}/scan`).send({ code: String(placed.find((o) => o.id === id)!.invoiceNumber) }).expect(200);
  await m.c.post(`/admin/me/handovers/${h.id}/accept`).send({ flagged: [] }).expect(200);
  return ids.map((id) => placed.find((o) => o.id === id)!);
};

/** Minor units, so sums are exact. */
const c = (v: string | number | { toString(): string }) => Math.round(Number(v.toString()) * 100);
const fm = (n: number) => (n / 100).toFixed(2);
const total = (o: Order) => c(o.grandTotal);
const deliver = (m: Man, o: Order) => m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: fm(total(o)) }).expect(200);
const ledgerOf = async (m: Man) => (await admin.get(`/admin/delivery-men/${m.partner.id}/ledger`).expect(200)).body as DeliveryManLedgerDTO;
const receive = (m: Man, amount: string, note?: string) => admin.post(`/admin/delivery-partners/${m.partner.id}/cash-receipts`).send({ amount, note });
const report = async () => (await admin.get('/admin/reports/receivable').expect(200)).body as ReceivableReportDTO;
const rowOf = async (m: Man) => (await report()).rows.find((r) => r.id === m.partner.id);
const sumOf = (l: DeliveryManLedgerDTO) => l.lines.reduce((n, x) => n + c(x.amount), 0);

afterAll(async () => {
  const mine = { partner: { name: { startsWith: 'PL ' } } };
  await t.db.partnerLedgerEntry.deleteMany({ where: mine });
  await t.db.partnerPaymentAllocation.deleteMany({ where: { payment: mine } });
  await t.db.partnerPayment.deleteMany({ where: { ...mine, reversalOfId: { not: null } } });
  await t.db.partnerPayment.deleteMany({ where: mine });
  await t.db.missingGoods.deleteMany({ where: mine });
  await t.db.handover.deleteMany({ where: mine });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'PL ' } } });
  await t.app.close();
});

describe('Outcomes post to the Partner ledger', () => {
  it('posts the cash collected, keeps the running balance equal to the sum of entries, and posts nothing for a Returned order', async () => {
    const m = await man(); const [o1, o2, o3] = await handedOver(m, [[[vA, 2], [vB, 3]], [[vA, 1]], [[vB, 2]]]);
    await deliver(m, o1);
    await m.c.post(`/admin/me/orders/${o2.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(200);
    await deliver(m, o3);
    const l = await ledgerOf(m);
    expect(l.partner).toMatchObject({ id: m.partner.id });
    expect(l.lines.map((x) => [x.kind, x.amount, x.orderNumber, x.balance])).toEqual([
      ['CASH_COLLECTED', fm(total(o1)), orderNumber(o1.number), fm(total(o1))],
      ['CASH_COLLECTED', fm(total(o3)), orderNumber(o3.number), fm(total(o1) + total(o3))],
    ]);
    expect(l.balance).toBe(fm(total(o1) + total(o3)));
    expect(c(l.balance)).toBe(sumOf(l));
    expect(l.lines[0]).toMatchObject({ orderId: o1.id, paymentId: null, voucherNumber: null, reversed: false });
    expect(l.lines[0].note).toContain(orderNumber(o1.number));
    // The Delivery man reads the very same ledger through his own route.
    expect((await m.c.get('/admin/me/ledger').expect(200)).body).toEqual(l);
  });

  it('charges Missing goods at the sale price, once per record', async () => {
    const m = await man(); const [o] = await handedOver(m, [[[vA, 2], [vB, 3]]]);
    await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(200);
    const store = await staff(['STORE']);
    const items = await t.db.orderItem.findMany({ where: { orderId: o.id }, orderBy: { unitPrice: 'desc' } });
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: items[0].id, quantity: 1 }).expect(200);
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: items[1].id, quantity: 2, note: 'Lost on the way' }).expect(200);
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: items[1].id, quantity: 9 }).expect(400); // refused: nothing posted
    const l = await ledgerOf(m);
    expect(l.lines.map((x) => [x.kind, x.amount, x.orderNumber])).toEqual([['MISSING_GOODS', '1000.00', orderNumber(o.number)], ['MISSING_GOODS', '1000.00', orderNumber(o.number)]]);
    expect(l.lines[0].note).toContain(orderNumber(o.number));
    expect(l.balance).toBe('2000.00');
    expect(await t.db.partnerLedgerEntry.count({ where: { partnerId: m.partner.id } })).toBe(await t.db.missingGoods.count({ where: { deliveryPartnerId: m.partner.id } }));
  });

  it('posts nothing for an order nobody carried (no accepted Handover, as a Pathao Consignment)', async () => {
    const cart = t.client(); await cart.post('/cart/items').send({ variantId: vA, quantity: 1 }).expect(201);
    const method = (await cart.put('/cart/shipping').send({ policeStationId: station.id }).expect(200)).body.selectedShippingMethodId;
    const r = await cart.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, shippingMethodId: method, paymentMethod: 'cod', acceptTerms: true }).expect(201);
    const o = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
    await t.db.$transaction((tx) => postOutcome(tx, { orderId: o.id, orderNumber: r.body.orderNumber, status: 'DELIVERED', cashCollected: fm(total(o)), actorId: o.id, changed: false }));
    expect(await t.db.partnerLedgerEntry.count({ where: { orderId: o.id } })).toBe(0);
  });

  it('a Manager\'s change posts an opposite entry and the new cash, so the balance follows the final outcome', async () => {
    const m = await man(); const [o] = await handedOver(m); const manager = await staff(['MANAGER']);
    await deliver(m, o);
    const change = (body: object) => manager.c.post(`/admin/orders/${o.id}/outcome/change`).send({ note: 'Customer sent it back', ...body }).expect(200);
    await change({ outcome: 'RETURNED', cashCollected: '0' });
    let l = await ledgerOf(m);
    expect(l.lines.map((x) => [x.kind, x.amount])).toEqual([['CASH_COLLECTED', fm(total(o))], ['REVERSAL', `-${fm(total(o))}`]]);
    expect(l.lines[1].note).toContain('Customer sent it back');
    expect(l.balance).toBe('0.00');
    await change({ outcome: 'DELIVERED', cashCollected: fm(total(o)), note: 'It was delivered after all' });
    l = await ledgerOf(m);
    expect(l.lines.map((x) => x.kind)).toEqual(['CASH_COLLECTED', 'REVERSAL', 'CASH_COLLECTED']);
    expect(l.balance).toBe(fm(total(o)));
    expect(c(l.balance)).toBe(sumOf(l));
  });
});

describe('Cash receipt', () => {
  it('pays the oldest unpaid orders first, part-pays the last one and keeps what is left as credit; voucher numbers run one after another', async () => {
    const m = await man(); const [o1, o2, o3] = await handedOver(m, [[[vA, 2], [vB, 3]], [[vA, 1]], [[vB, 2]]]);
    for (const o of [o1, o2, o3]) await deliver(m, o);
    const [t1, t2, t3] = [total(o1), total(o2), total(o3)];
    expect((await rowOf(m))!.orders.map((x) => x.orderNumber)).toEqual([o1, o2, o3].map((o) => orderNumber(o.number)));

    const r1 = (await receive(m, fm(t1 + 10000), 'Handed over at the counter').expect(201)).body as CashReceiptDTO;
    expect(r1).toMatchObject({ partner: { id: m.partner.id, name: m.partner.name }, amount: fm(t1 + 10000), note: 'Handed over at the counter', unallocated: '0.00', balanceAfter: fm(t2 + t3 - 10000), reversalOfId: null, reversedBy: null, createdByName: expect.any(String) });
    expect(r1.voucherNumber).toMatch(/^CR-\d+$/);
    expect(r1.orders).toEqual([{ orderId: o1.id, orderNumber: orderNumber(o1.number), amount: fm(t1) }, { orderId: o2.id, orderNumber: orderNumber(o2.number), amount: '100.00' }]);
    let row = (await rowOf(m))!;
    expect(row.orders.map((x) => [x.orderNumber, x.paid, x.remaining])).toEqual([[orderNumber(o2.number), '100.00', fm(t2 - 10000)], [orderNumber(o3.number), '0.00', fm(t3)]]);
    expect(row).toMatchObject({ owed: fm(t2 - 10000 + t3), credit: '0.00', balance: fm(t2 + t3 - 10000) });

    const r2 = (await receive(m, fm(t2 - 10000 + t3 + 5000)).expect(201)).body as CashReceiptDTO;
    expect(Number(r2.voucherNumber!.slice(3))).toBe(Number(r1.voucherNumber!.slice(3)) + 1);
    expect(r2.orders.map((x) => x.amount)).toEqual([fm(t2 - 10000), fm(t3)]);
    expect(r2).toMatchObject({ unallocated: '50.00', balanceAfter: '-50.00' });
    row = (await rowOf(m))!;
    expect(row).toMatchObject({ owed: '0.00', credit: '50.00', balance: '-50.00', orders: [] });

    const l = await ledgerOf(m);
    expect(l.lines.map((x) => [x.kind, x.amount, x.voucherNumber])).toEqual([
      ['CASH_COLLECTED', fm(t1), null], ['CASH_COLLECTED', fm(t2), null], ['CASH_COLLECTED', fm(t3), null],
      ['PAYMENT', `-${fm(t1 + 10000)}`, r1.voucherNumber], ['PAYMENT', `-${fm(t2 - 10000 + t3 + 5000)}`, r2.voucherNumber],
    ]);
    expect(l.balance).toBe('-50.00');
    // His next order is not paid by the credit on its own: it is unpaid until the next receipt, and the balance is what he really holds.
    const [o4] = await handedOver(m, [[[vA, 1]]]);
    await deliver(m, o4);
    row = (await rowOf(m))!;
    expect(row).toMatchObject({ owed: fm(total(o4)), credit: '50.00', balance: fm(total(o4) - 5000) });
    expect((await receive(m, fm(total(o4) - 5000)).expect(201)).body).toMatchObject({ unallocated: '0.00', balanceAfter: '0.00' });
    // The 50.00 he had paid ahead stays his credit: it does not pay the new order by itself, so the balance is zero but the order still shows 50.00 unpaid.
    expect(await rowOf(m)).toMatchObject({ owed: '50.00', credit: '50.00', balance: '0.00' });
    expect(c((await ledgerOf(m)).balance)).toBe(0);
  });

  it('takes the counter\'s partner list with balance and unpaid order count, and rejects a bad amount, an unknown partner and a locked double entry', async () => {
    const m = await man(); const [o] = await handedOver(m); await deliver(m, o);
    const list = (await admin.get('/admin/cash-receipts/partners').expect(200)).body as { id: string; balance: string; unpaidOrders: number; name: string }[];
    expect(list.find((p) => p.id === m.partner.id)).toMatchObject({ name: m.partner.name, balance: fm(total(o)), unpaidOrders: 1 });
    for (const amount of ['0', '0.00', '-5', 'abc', '']) await receive(m, amount).expect(400);
    await admin.post('/admin/delivery-partners/nope/cash-receipts').send({ amount: '10' }).expect(404);
    expect(await t.db.partnerPayment.count({ where: { partnerId: m.partner.id } })).toBe(0);
    // Two receipts entered together for the whole balance: the order is paid once, the second one is all credit, and the numbers differ.
    const both = await Promise.all([receive(m, fm(total(o))), receive(m, fm(total(o)))]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    const bodies = both.map((r) => r.body as CashReceiptDTO);
    expect(bodies.map((b) => Number(b.voucherNumber!.slice(3))).sort((a, b) => a - b).reduce((d, n, i, all) => (i ? n - all[i - 1] : d), 0)).toBe(1);
    expect(bodies.map((b) => c(b.unallocated)).sort((a, b) => a - b)).toEqual([0, total(o)]);
    const allocated = await t.db.partnerPaymentAllocation.aggregate({ where: { orderId: o.id }, _sum: { amount: true } });
    expect(c(allocated._sum.amount!)).toBe(total(o));
    expect((await ledgerOf(m)).balance).toBe(`-${fm(total(o))}`);
  });

  it('writes an audit entry for each receipt and reversal', async () => {
    const m = await man(); const [o] = await handedOver(m); await deliver(m, o);
    const r = (await receive(m, '10').expect(201)).body as CashReceiptDTO;
    const rev = (await admin.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: 'Typed the wrong amount' }).expect(201)).body as CashReceiptDTO;
    expect((await t.db.auditLog.findFirstOrThrow({ where: { action: 'partner.cash-receipt', entityId: r.id } })).after).toMatchObject({ partnerId: m.partner.id, amount: '10.00', unallocated: '0.00' });
    expect((await t.db.auditLog.findFirstOrThrow({ where: { action: 'partner.cash-receipt.reverse', entityId: r.id } })).after).toMatchObject({ reversalId: rev.id, note: 'Typed the wrong amount' });
  });
});

describe('Reversing a Cash receipt', () => {
  it('puts the balance and every order back, keeps both rows, and can happen once', async () => {
    const m = await man(); const [o1, o2] = await handedOver(m, [[[vA, 2], [vB, 3]], [[vA, 1]]]);
    await deliver(m, o1); await deliver(m, o2);
    const before = await rowOf(m);
    const r = (await receive(m, fm(total(o1) + 2500)).expect(201)).body as CashReceiptDTO;
    await admin.post(`/admin/cash-receipts/${r.id}/reverse`).send({}).expect(400);
    await admin.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: '  ' }).expect(400);
    await admin.post('/admin/cash-receipts/nope/reverse').send({ note: 'x' }).expect(404);
    const rev = (await admin.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: 'Counted wrong' }).expect(201)).body as CashReceiptDTO;
    expect(rev).toMatchObject({ voucherNumber: null, amount: `-${fm(total(o1) + 2500)}`, note: 'Counted wrong', reversalOfId: r.id, reversalOfVoucher: r.voucherNumber, reversedBy: null, balanceAfter: fm(total(o1) + total(o2)) });
    expect(rev.orders.map((x) => x.amount)).toEqual([`-${fm(total(o1))}`, '-25.00']);
    // The original now says it was reversed; the orders are unpaid again exactly as before.
    expect((await admin.get(`/admin/cash-receipts/${r.id}`).expect(200)).body).toMatchObject({ id: r.id, reversedBy: { id: rev.id, note: 'Counted wrong' } });
    const after = await rowOf(m);
    expect(after).toEqual(before);
    const l = await ledgerOf(m);
    expect(l.lines.map((x) => [x.kind, x.amount, x.reversed])).toEqual([
      ['CASH_COLLECTED', fm(total(o1)), false], ['CASH_COLLECTED', fm(total(o2)), false],
      ['PAYMENT', `-${fm(total(o1) + 2500)}`, true], ['REVERSAL', fm(total(o1) + 2500), false],
    ]);
    expect(l.lines[3]).toMatchObject({ voucherNumber: r.voucherNumber, paymentId: rev.id });
    expect(l.lines[3].note).toContain('Counted wrong');
    expect(l.balance).toBe(fm(total(o1) + total(o2)));
    // Once only, and a reversal itself is not reversible.
    await admin.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: 'Again' }).expect(409);
    await admin.post(`/admin/cash-receipts/${rev.id}/reverse`).send({ note: 'Undo the undo' }).expect(409);
    expect(await t.db.partnerPayment.count({ where: { partnerId: m.partner.id } })).toBe(2);
    // Receiving again afterwards allocates afresh.
    expect((await receive(m, fm(total(o1))).expect(201)).body.orders).toEqual([{ orderId: o1.id, orderNumber: orderNumber(o1.number), amount: fm(total(o1)) }]);
  });

  it('lets two reversals entered together cancel the receipt once', async () => {
    const m = await man(); const [o] = await handedOver(m); await deliver(m, o);
    const r = (await receive(m, '100').expect(201)).body as CashReceiptDTO;
    const res = await Promise.all([1, 2].map((n) => admin.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: `Try ${n}` })));
    expect(res.map((x) => x.status).sort()).toEqual([201, 409]);
    expect((await ledgerOf(m)).balance).toBe(fm(total(o)));
  });

  it('shows a credit when a Manager lowers the cash on an order that was already paid', async () => {
    const m = await man(); const [o] = await handedOver(m); const manager = await staff(['MANAGER']);
    await deliver(m, o); await receive(m, fm(total(o))).expect(201);
    await manager.c.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'RETURNED', cashCollected: '0', note: 'Customer sent it back' }).expect(200);
    expect(await rowOf(m)).toMatchObject({ owed: '0.00', credit: fm(total(o)), balance: `-${fm(total(o))}`, orders: [] });
    expect((await ledgerOf(m)).balance).toBe(`-${fm(total(o))}`);
  });
});

describe('Receivable report', () => {
  it('lists each partner\'s unpaid orders oldest first, matches the ledgers and the CSV, and leaves settled partners out', async () => {
    const [a, b, settled] = [await man(), await man(), await man()];
    const [a1, a2] = await handedOver(a, [[[vA, 2], [vB, 3]], [[vA, 1]]]); const [b1] = await handedOver(b, [[[vB, 2]]]); const [s1] = await handedOver(settled, [[[vA, 1]]]);
    await deliver(a, a1); await deliver(b, b1); await deliver(a, a2); await deliver(settled, s1);
    await receive(settled, fm(total(s1))).expect(201);
    await receive(a, '40').expect(201);

    const rep = await report();
    const mine = rep.rows.filter((r) => [a, b, settled].some((m) => m.partner.id === r.id));
    expect(mine.map((r) => r.id).sort()).toEqual([a.partner.id, b.partner.id].sort());
    const ra = mine.find((r) => r.id === a.partner.id)!; const rb = mine.find((r) => r.id === b.partner.id)!;
    expect(ra.orders.map((x) => [x.orderNumber, x.charged, x.paid, x.remaining])).toEqual([[orderNumber(a1.number), fm(total(a1)), '40.00', fm(total(a1) - 4000)], [orderNumber(a2.number), fm(total(a2)), '0.00', fm(total(a2))]]);
    expect(ra).toMatchObject({ name: a.partner.name, kind: 'IN_HOUSE', owed: fm(total(a1) + total(a2) - 4000), credit: '0.00', balance: fm(total(a1) + total(a2) - 4000), oldestDays: 0 });
    expect(rb.orders).toHaveLength(1);
    // Every row equals its ledger; the totals are the sum of the rows; the biggest balance is first.
    for (const r of rep.rows) expect(c(r.balance)).toBe(c(r.owed) - c(r.credit));
    for (const [m, r] of [[a, ra], [b, rb]] as const) expect(r.balance).toBe((await ledgerOf(m)).balance);
    expect(rep.totals).toEqual({ partners: rep.rows.length, orders: rep.rows.reduce((n, r) => n + r.orders.length, 0), owed: fm(rep.rows.reduce((n, r) => n + c(r.owed), 0)), credit: fm(rep.rows.reduce((n, r) => n + c(r.credit), 0)), balance: fm(rep.rows.reduce((n, r) => n + c(r.balance), 0)) });
    expect(rep.rows.map((r) => c(r.balance))).toEqual([...rep.rows.map((r) => c(r.balance))].sort((x, y) => y - x));

    const res = await admin.get('/admin/reports/receivable/export.csv').expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="partner-receivable.csv"');
    const lines = res.text.replace(/^\ufeff/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Delivery partner,Phone,Order,Outcome reported,Days,Charged,Paid,Remaining');
    expect(lines).toContain(`${a.partner.name},01811111111,${orderNumber(a1.number)},${(await t.db.order.findUniqueOrThrow({ where: { id: a1.id } })).outcomeAt!.toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' })},0,${fm(total(a1))},40.00,${fm(total(a1) - 4000)}`);
    expect(lines).toContain(`${a.partner.name} total,,,,,,,${ra.balance}`);
    expect(lines.at(-1)).toBe(`Total,,,,,,,${rep.totals.balance}`);
    expect(lines.some((x) => x.startsWith(settled.partner.name))).toBe(false);
    expect(await t.db.auditLog.count({ where: { action: 'partner.receivable.export' } })).toBeGreaterThanOrEqual(1);
  });
});

describe('Aging and the filtered ledger', () => {
  it('sorts what is unpaid by age and marks a partner overdue after the Dashboard setting', async () => {
    const m = await man(); const os = await handedOver(m, [[[vA, 1]], [[vA, 1]], [[vA, 1]], [[vA, 1]]]);
    for (const o of os) await deliver(m, o);
    for (const [i, days] of [0, 3, 7, 8].entries()) await t.db.order.update({ where: { id: os[i]!.id }, data: { outcomeAt: new Date(Date.now() - days * 86_400_000) } });
    expect(await rowOf(m)).toMatchObject({ aging: os.map((o) => fm(total(o))), overdue: true, oldestDays: 8 });
    const rep = await report(); expect(rep.aging.reduce((n, v) => n + c(v), 0)).toBe(c(rep.totals.owed));
    await receive(m, fm(total(os[3]!) + total(os[2]!) + total(os[1]!))).expect(201); expect(await rowOf(m)).toMatchObject({ overdue: false, oldestDays: 0 });
  });

  it('shows a filter without changing a balance', async () => {
    const m = await man(); const [o] = await handedOver(m); await deliver(m, o!); await receive(m, '100').expect(201);
    const get = async (q: object) => (await admin.get(`/admin/partner-ledger/${m.partner.id}`).query(q).expect(200)).body;
    const all = await get({}); expect(all).toMatchObject({ opening: '0.00', added: fm(total(o!)), taken: '100.00', closing: fm(total(o!) - 10000), balance: fm(total(o!) - 10000), total: 2 });
    const pay = await get({ kind: 'PAYMENT' }); expect(pay).toMatchObject({ total: 1, added: '0.00', closing: all.closing }); expect(pay.lines[0].balance).toBe(all.closing);
    expect((await get({ q: orderNumber(o!.number) })).total).toBe(1);
    const later = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' }); expect(await get({ from: later })).toMatchObject({ total: 0, opening: all.closing, closing: all.closing });
    expect((await admin.get(`/admin/partner-ledger/${m.partner.id}/export.csv`).expect(200)).text).toContain('Closing balance'); await admin.get('/admin/partner-ledger/nope').expect(404); await m.c.get(`/admin/partner-ledger/${m.partner.id}`).expect(403);
  });
});

describe('Permissions', () => {
  it('lets a Delivery man read only his own ledger and nothing of the office routes', async () => {
    const [a, b] = [await man(), await man()];
    const [oa] = await handedOver(a); const [ob] = await handedOver(b);
    await deliver(a, oa); await deliver(b, ob);
    const own = (await a.c.get('/admin/me/ledger').expect(200)).body as DeliveryManLedgerDTO;
    expect(own.partner!.id).toBe(a.partner.id);
    expect(own.lines.map((x) => x.orderId)).toEqual([oa.id]);
    const r = (await receive(a, '10').expect(201)).body as CashReceiptDTO;
    expect((await a.c.get('/admin/me/ledger').expect(200)).body.lines.map((x: { kind: string }) => x.kind)).toEqual(['CASH_COLLECTED', 'PAYMENT']);
    expect((await b.c.get('/admin/me/ledger').expect(200)).body.lines.map((x: { orderId: string }) => x.orderId)).toEqual([ob.id]);
    await a.c.get(`/admin/delivery-men/${b.partner.id}/ledger`).expect(403);
    await a.c.get(`/admin/delivery-men/${a.partner.id}/ledger`).expect(403);
    await a.c.get('/admin/cash-receipts/partners').expect(403);
    await a.c.get(`/admin/cash-receipts/${r.id}`).expect(403);
    await a.c.post(`/admin/delivery-partners/${a.partner.id}/cash-receipts`).send({ amount: '1' }).expect(403);
    await a.c.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: 'x' }).expect(403);
    await a.c.get('/admin/reports/receivable').expect(403);
    await a.c.get('/admin/reports/receivable/export.csv').expect(403);
    // A Delivery man with no Delivery partner row has an empty ledger; staff without ledger.own are refused.
    const lone = await staff(['DELIVERY_MAN']);
    expect((await lone.c.get('/admin/me/ledger').expect(200)).body).toEqual({ partner: null, balance: '0.00', lines: [] });
    await (await staff(['STORE'])).c.get('/admin/me/ledger').expect(403);
    await admin.get('/admin/delivery-men/nope/ledger').expect(404);
  });

  it('splits viewing from receiving, and keeps everything behind login', async () => {
    const m = await man(); const [o] = await handedOver(m); await deliver(m, o);
    const r = (await receive(m, '10').expect(201)).body as CashReceiptDTO;
    const viewer = await as([P.LEDGER_VIEW]);
    await viewer.get(`/admin/cash-receipts/${r.id}`).expect(200);
    await viewer.get(`/admin/delivery-men/${m.partner.id}/ledger`).expect(200);
    await viewer.get('/admin/reports/receivable').expect(200);
    await viewer.get('/admin/reports/receivable/export.csv').expect(200);
    await viewer.get('/admin/cash-receipts/partners').expect(403);
    await viewer.post(`/admin/delivery-partners/${m.partner.id}/cash-receipts`).send({ amount: '1' }).expect(403);
    await viewer.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: 'x' }).expect(403);

    const taker = await as([P.LEDGER_RECEIVE]);
    await taker.get('/admin/cash-receipts/partners').expect(200);
    await taker.post(`/admin/delivery-partners/${m.partner.id}/cash-receipts`).send({ amount: '1' }).expect(201);
    await taker.post(`/admin/cash-receipts/${r.id}/reverse`).send({ note: 'x' }).expect(201);
    await taker.get(`/admin/cash-receipts/${r.id}`).expect(403);
    await taker.get('/admin/reports/receivable').expect(403);

    const accounts = await staff(['ACCOUNTS']);
    await accounts.c.get('/admin/reports/receivable').expect(200);
    await accounts.c.post(`/admin/delivery-partners/${m.partner.id}/cash-receipts`).send({ amount: '1' }).expect(201);
    const manager = await staff(['MANAGER']); // may read the ledger, not take cash
    await manager.c.get(`/admin/delivery-men/${m.partner.id}/ledger`).expect(200);
    await manager.c.post(`/admin/delivery-partners/${m.partner.id}/cash-receipts`).send({ amount: '1' }).expect(403);

    const anon = t.client();
    await anon.get('/admin/reports/receivable').expect(401);
    await anon.get('/admin/me/ledger').expect(401);
    await anon.post(`/admin/delivery-partners/${m.partner.id}/cash-receipts`).send({ amount: '1' }).expect(401);
  });
});

describe('The ledger is append-only', () => {
  it('rejects a zero entry and a payment number on a reversal at the database', async () => {
    const m = await man();
    await expect(t.db.partnerLedgerEntry.create({ data: { partnerId: m.partner.id, kind: 'CASH_COLLECTED', amount: 0 } })).rejects.toThrow();
    const real = await t.db.partnerPayment.create({ data: { partnerId: m.partner.id, number: 900_000_000 + Math.floor(Math.random() * 1_000_000), amount: 5, createdById: m.id } });
    await expect(t.db.partnerPayment.create({ data: { partnerId: m.partner.id, number: 1_900_000_000 + Math.floor(Math.random() * 1_000_000), amount: -5, reversalOfId: real.id, createdById: m.id } })).rejects.toThrow();
    await expect(t.db.partnerPayment.create({ data: { partnerId: m.partner.id, amount: 5, createdById: m.id } })).rejects.toThrow();
    await t.db.partnerPayment.delete({ where: { id: real.id } });
  });
});
