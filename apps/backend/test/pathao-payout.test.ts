import { PERMISSIONS as P, type PathaoPayoutIssueDTO, type PathaoPayoutResultDTO, type PathaoUnpaidDTO, type ShipmentReportDTO } from '@roopelle/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import type { FakePathaoAdapter } from '../src/modules/pathao/fake-adapter.js';
import { PAYOUT_FILE_HEADERS } from '../src/modules/pathao/pathao-payout.service.js';
import { PathaoService } from '../src/modules/pathao/pathao.service.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const pathao = t.app.get(PathaoService); const fake = pathao.adapter as FakePathaoAdapter;
const SECRET = 'test-pathao-webhook-secret';
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });

const variant = (async () => (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 5000 })).expect(201)).body.variants[0].id as string)();
const mirpur = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const pathaoPartner = await t.db.deliveryPartner.upsert({ where: { courierCode: 'PATHAO' }, create: { kind: 'COURIER', name: 'Pathao', courierCode: 'PATHAO' }, update: { isActive: true } });
await t.db.policeStation.update({ where: { id: mirpur.id }, data: { deliveryPartnerId: pathaoPartner.id } });
afterAll(async () => {
  await t.db.policeStation.update({ where: { id: mirpur.id }, data: { deliveryPartnerId: null } });
  await t.app.close();
});
beforeEach(() => { fake.failNext.length = 0; });

/* ---------- Orders: a Confirmed, printed COD order booked with Pathao (copied from pathao.test.ts) ---------- */
interface PackedOptions { paid?: boolean; qty?: number }
/** An order booked with the fake Pathao: its id, consignment id, the order row and its grand total as a number. */
interface Booked { id: string; cid: string; order: Order; total: number }
const packed = async (o: PackedOptions = {}) => {
  const c = t.client();
  await c.post('/cart/items').send({ variantId: await variant, quantity: o.qty ?? 1 }).expect(201);
  await c.put('/cart/shipping').send({ policeStationId: mirpur.id }).expect(200);
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: mirpur.id }, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const order = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  await admin.post(`/admin/orders/${order.id}/confirm`).send({}).expect(200);
  await t.db.order.update({ where: { id: order.id }, data: { deliveryDate: day(tomorrow()), ...(o.paid ? { paymentStatus: 'PAID' } : {}) } });
  await admin.post('/admin/orders/print').send({ ids: [order.id] }).expect(200);
  return order.id;
};
const bookPacked = async (id: string): Promise<Booked> => {
  const r = (await admin.post('/admin/pathao/book').send({ orderIds: [id] }).expect(200)).body.results[0] as { ok: boolean; consignmentId?: string };
  expect(r.ok).toBe(true);
  const order = await t.db.order.findUniqueOrThrow({ where: { id } });
  return { id, cid: r.consignmentId!, order, total: Number(order.grandTotal) };
};
const booked = async (o: PackedOptions = {}) => bookPacked(await packed(o));
const hook = (b: Record<string, unknown>) => t.raw().post('/api/v1/webhooks/pathao').set('X-PATHAO-Signature', SECRET).send(b);
const evt = (cid: string, event: string, at: string, extra: Record<string, unknown> = {}) => ({ consignment_id: cid, merchant_order_id: 'RP-0', event, updated_at: at, ...extra });

/** Pathao reports it delivered: the order total collected, delivery fee 70 and total fee 100 (so COD fee 30). `extra` overrides, `undefined` drops a field. */
const deliver = async (b: Booked, extra: Record<string, unknown> = {}, event = 'order.delivered') => {
  await hook(evt(b.cid, event, '2026-12-15 12:00:00', { collected_amount: b.total.toFixed(2), delivery_fee: '70', total_fee: '100', ...extra })).expect(202);
  return b;
};
const deliveredOrder = async () => deliver(await booked());
const paidHook = (cid: string, invoice: string, at = '2026-12-16 09:00:00') => hook(evt(cid, 'order.paid', at, { invoice_id: invoice })).expect(202);

/* ---------- The file ---------- */
const HEAD = Object.values(PAYOUT_FILE_HEADERS);
const n2 = (n: number) => n.toFixed(2);
/** A row as Pathao would pay it: collected, delivery charge 70, COD fee 30, payout = collected - 100. */
const row = (invoice: string, cid: string, collected: number, o: { payout?: number; charge?: number; cod?: number } = {}) => [invoice, cid, n2(collected), n2(o.charge ?? 70), n2(o.cod ?? 30), n2(o.payout ?? collected - 100)];
const csv = (rows: string[][], head: string[] = HEAD) => Buffer.from([head, ...rows].map((r) => r.join(',')).join('\r\n'));
const upload = (buf: Buffer, c: TestClient = admin) => c.post('/admin/pathao/payouts/upload').attach('file', buf, 'paid.csv');
const sent = async (buf: Buffer, c: TestClient = admin) => (await upload(buf, c).expect(200)).body as PathaoPayoutResultDTO;
const inv = () => uniq('INV-');

/* ---------- What it posted ---------- */
const entries = async (orderId: string) => (await t.db.partnerLedgerEntry.findMany({ where: { orderId }, orderBy: { seq: 'asc' } })).map((e) => [e.kind, e.amount.toFixed(2)]);
/** The four entries of a payout, in order; a zero one (nothing collected) is not written. */
const posted = (collected: number, payout = collected - 100) => [['CASH_COLLECTED', n2(collected)], ['DELIVERY_CHARGE', '-70.00'], ['COD_FEE', '-30.00'], ['PATHAO_PAYOUT', n2(-payout)]].filter(([, a]) => Number(a) !== 0);
const lineCount = (cid: string) => t.db.pathaoPayoutLine.count({ where: { consignmentId: cid } });
const consignment = (orderId: string) => t.db.consignment.findUniqueOrThrow({ where: { orderId } });
const issues = async (c: TestClient = admin) => (await c.get('/admin/pathao/payouts/issues').expect(200)).body as PathaoPayoutIssueDTO[];
const unpaid = async (c: TestClient = admin) => (await c.get('/admin/pathao/payouts/unpaid').expect(200)).body as PathaoUnpaidDTO[];
const ledger = async () => (await admin.get(`/admin/delivery-men/${pathaoPartner.id}/ledger`).expect(200)).body as { balance: string; lines: { kind: string; amount: string; balance: string }[] };
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('PTP_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('ptp')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Payout Tester', email, password: 'Password123', roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200);
  return c;
};

describe('Uploading Pathao\'s paid-invoice file', () => {
  it('matches rows to Consignments and posts collected, delivery charge, COD fee and payout', async () => {
    const [a, b] = [await deliveredOrder(), await deliveredOrder()]; const i = inv();
    const before = await t.db.auditLog.count({ where: { action: 'pathao.payout.upload' } });
    // One invoice repeats across many Consignments.
    const r = await sent(csv([row(i, a.cid, a.total), row(i, b.cid, b.total)]));
    expect(r).toMatchObject({ matched: 2, alreadyPosted: 0, unmatched: 0, differences: 0 });
    expect(r.rows[0]).toEqual({ row: 2, status: 'MATCHED', invoiceId: i, consignmentId: a.cid, orderNumber: `RP-${a.order.number}`, collected: n2(a.total), deliveryCharge: '70.00', codFee: '30.00', payout: n2(a.total - 100), reason: null });
    expect(await entries(a.id)).toEqual(posted(a.total));
    expect(await entries(b.id)).toEqual(posted(b.total));
    expect(await lineCount(a.cid)).toBe(1);
    expect(await consignment(a.id)).toMatchObject({ invoiceId: i }); // the file also links the invoice
    expect(await t.db.auditLog.count({ where: { action: 'pathao.payout.upload' } })).toBe(before + 1);
  });

  it('reads the file the way Excel saves it: BOM, any column order and case, thousands commas and spaces', async () => {
    const a = await deliveredOrder(); const i = inv();
    const shuffled = [HEAD[5], HEAD[2], HEAD[0], HEAD[4], HEAD[1], HEAD[3]].map((h) => h.toUpperCase());
    const cells = [`"${(a.total - 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}"`, ` "${a.total.toLocaleString('en-US', { minimumFractionDigits: 2 })}" `, i, '30', a.cid, '70.5'];
    const r = await sent(Buffer.concat([Buffer.from('\uFEFF'), csv([cells], shuffled)]));
    // 70.5 + 30 is 100.5, not the 100 the payout implies: still posted as written, the payout is what Pathao paid.
    expect(r).toMatchObject({ matched: 1, unmatched: 0 });
    expect(await entries(a.id)).toEqual([['CASH_COLLECTED', n2(a.total)], ['DELIVERY_CHARGE', '-70.50'], ['COD_FEE', '-30.00'], ['PATHAO_PAYOUT', n2(-(a.total - 100))]]);
  });

  it('a prepaid order collects nothing: no cash entry, and Pathao\'s fees come back as a negative payout', async () => {
    const b = await booked({ paid: true }); await deliver(b, { collected_amount: '0' }); const i = inv();
    const r = await sent(csv([row(i, b.cid, 0)]));
    expect(r).toMatchObject({ matched: 1 });
    expect(await entries(b.id)).toEqual([['DELIVERY_CHARGE', '-70.00'], ['COD_FEE', '-30.00'], ['PATHAO_PAYOUT', '100.00']]);
  });

  it('counts the collected cash from a matched file once for refunds, even after a later webhook', async () => {
    const b = await deliver(await booked(), { collected_amount: undefined });
    const money = async () => (await admin.get(`/admin/orders/${b.id}`).expect(200)).body.money;
    const refund = (amount: string) => admin.post(`/admin/orders/${b.id}/refunds`).send({ amount, method: 'CASH', reference: 'Returned cash' });
    expect((await money()).refundable).toBe('0.00');
    expect((await sent(csv([row(inv(), b.cid, b.total)]))).matched).toBe(1);
    expect((await money()).refundable).toBe(n2(b.total));
    await refund(n2(b.total)).expect(201);
    await hook(evt(b.cid, 'order.delivered', '2026-12-16 12:00:00', { collected_amount: n2(b.total) })).expect(202);
    expect((await money()).refundable).toBe('0.00');
    await refund('0.01').expect(400);
  });

  it('matches only zero collection on a fully returned COD parcel and reconciles the fee-only payout once', async () => {
    const b = await deliver(await booked(), { collected_amount: undefined }, 'order.returned');
    const i = inv();
    const fee = row(i, b.cid, 0, { charge: 70, cod: 0, payout: -70 });
    const r = await sent(csv([row(i, b.cid, b.total), fee, fee]));
    expect(r.rows.map((x) => x.status)).toEqual(['UNMATCHED', 'MATCHED', 'ALREADY_POSTED']);
    expect(await entries(b.id)).toEqual([['DELIVERY_CHARGE', '-70.00'], ['PATHAO_PAYOUT', '70.00']]);
    const date = b.order.deliveryDate!.toISOString().slice(0, 10);
    const report = (await admin.get('/admin/reports/pathao').query({ from: date, to: date, day: date }).expect(200)).body as ShipmentReportDTO;
    expect(report.consignments.find((x) => x.orderId === b.id)).toMatchObject({ collected: '0.00', expectedNet: '-70.00', payout: '-70.00', difference: '0.00' });
  });

  it('does not post a fee-only payout when the partial delivery reports blank cash instead of zero', async () => {
    const b = await deliver(await booked({ qty: 2 }), { collected_amount: '  ' }, 'order.partial-delivery');
    await paidHook(b.cid, inv());
    expect(await entries(b.id)).toEqual([]);
    expect((await issues()).find((x) => x.consignmentId === b.cid)).toMatchObject({ code: 'MISSING_AMOUNT' });
  });

  it('defers a resynced partial payout without event cash until intake establishes the kept sale', async () => {
    const b = await booked({ qty: 2 }); const i = inv();
    fake.setStatus(b.cid, 'Partial Delivery', 'Partial_Delivery', '2026-12-15 11:06:00');
    await pathao.resync();
    await t.db.consignment.update({ where: { orderId: b.id }, data: { deliveredAt: new Date(Date.now() - 8 * 86_400_000), totalFee: '100' } });
    const order = async () => (await admin.get(`/admin/orders/${b.id}`).expect(200)).body;
    const full = row(i, b.cid, b.total);
    const blocked = await sent(csv([full]));
    expect(blocked.rows).toMatchObject([{ status: 'UNMATCHED', reason: expect.stringContaining('return intake') }]);
    expect((await issues()).filter((x) => x.consignmentId === b.cid)).toMatchObject([{ source: 'FILE', code: 'MISSING_AMOUNT', reason: blocked.rows[0].reason }]);
    expect(await lineCount(b.cid)).toBe(0);
    expect(await entries(b.id)).toEqual([]);
    expect((await order()).money.refundable).toBe('0.00');
    await admin.post(`/admin/orders/${b.id}/refunds`).send({ amount: '0.01', method: 'CASH', reference: 'Returned cash' }).expect(400);
    expect((await unpaid()).find((x) => x.orderId === b.id)).toMatchObject({ collected: null, fee: '100.00', expected: null });

    const { items } = await order();
    await admin.post(`/admin/orders/${b.id}/returns`).send({ lines: [{ orderItemId: items[0].id, quantity: 1 }], reason: 'Other' }).expect(200);
    const kept = b.total - 1000;
    expect((await order()).money).toMatchObject({ netSale: n2(kept), refundable: '0.00' });
    expect((await unpaid()).find((x) => x.orderId === b.id)).toMatchObject({ collected: n2(kept), expected: n2(kept - 100) });
    const r = await sent(csv([full, row(i, b.cid, kept)]));
    expect(r.rows.map((x) => x.status)).toEqual(['UNMATCHED', 'MATCHED']);
    expect(await entries(b.id)).toEqual(posted(kept));
    expect((await issues()).some((x) => x.consignmentId === b.cid)).toBe(false);
    expect((await order()).money.refundable).toBe(n2(kept));
  });

  it('a partial delivery is matched to what Pathao reported collecting', async () => {
    const b = await booked({ qty: 2 }); await hook(evt(b.cid, 'order.partial-delivery', '2026-12-15 12:00:00', { collected_amount: '400', delivery_fee: '70', total_fee: '100' })).expect(202);
    const r = await sent(csv([row(inv(), b.cid, b.total), row(inv(), b.cid, 400)]));
    expect(r.rows.map((x) => x.status)).toEqual(['UNMATCHED', 'MATCHED']); // the full order total is not what was collected
    expect(await entries(b.id)).toEqual(posted(400));
  });

  it('the same file twice posts nothing the second time', async () => {
    const a = await deliveredOrder(); const file = csv([row(inv(), a.cid, a.total)]);
    await sent(file);
    const again = await sent(file);
    expect(again).toMatchObject({ matched: 0, alreadyPosted: 1, unmatched: 0, differences: 0 });
    expect(await entries(a.id)).toEqual(posted(a.total));
    expect(await lineCount(a.cid)).toBe(1);
  });

  it('refuses a missing file, a missing column, an empty file and one that is not a CSV, and posts nothing', async () => {
    const a = await deliveredOrder(); const i = inv();
    await admin.post('/admin/pathao/payouts/upload').field('x', '1').expect(400);
    const noCod = await upload(csv([row(i, a.cid, a.total).filter((_, k) => k !== 4)], HEAD.filter((_, k) => k !== 4))).expect(400);
    expect(noCod.body.message).toContain('"COD Fee"');
    await upload(csv([])).expect(400);
    await upload(Buffer.from('Invoice ID,Consignment ID\n"never closed')).expect(400);
    expect(await entries(a.id)).toEqual([]);
  });
});

describe('Rows that cannot be posted are listed for a person', () => {
  it('lists unknown consignments, wrong amounts and unreadable rows with the reason, posts nothing for them, and keeps the other rows going', async () => {
    const [good, wrong, blank, junk] = [await deliveredOrder(), await deliveredOrder(), await deliveredOrder(), await deliveredOrder()];
    const [i, ghost] = [inv(), uniq('NOPE-')];
    const file = csv([
      row(i, ghost, 500), // no such consignment
      row(i, wrong.cid, wrong.total + 5, { payout: wrong.total - 95 }), // collected is not what the order asked for
      row('', blank.cid, blank.total), // no invoice
      [i, junk.cid, 'abc', '70', '30', '10'], // not an amount
      row(i, good.cid, good.total),
    ]);
    const r = await sent(file);
    expect(r).toMatchObject({ matched: 1, unmatched: 4 });
    expect(r.rows.map((x) => x.status)).toEqual(['UNMATCHED', 'UNMATCHED', 'UNMATCHED', 'UNMATCHED', 'MATCHED']);
    expect(r.rows[0].reason).toMatch(/No consignment/);
    expect(r.rows[1].reason).toContain(`Collected ${n2(wrong.total + 5)} but the amount to collect on RP-${wrong.order.number} is ${n2(wrong.total)}`);
    expect(r.rows[2].reason).toMatch(/Invoice ID is blank/);
    expect(r.rows[3].reason).toMatch(/"abc" is not an amount/);
    for (const o of [wrong, blank, junk]) { expect(await entries(o.id)).toEqual([]); expect(await lineCount(o.cid)).toBe(0); }
    expect(await entries(good.id)).toEqual(posted(good.total));

    const listed = (await issues()).filter((x) => [ghost, wrong.cid, blank.cid, junk.cid].includes(x.consignmentId!));
    expect(listed.map((x) => x.code).sort()).toEqual(['AMOUNT_MISMATCH', 'BAD_ROW', 'BAD_ROW', 'NO_CONSIGNMENT']);
    expect(listed.find((x) => x.code === 'AMOUNT_MISMATCH')).toMatchObject({ source: 'FILE', invoiceId: i, orderNumber: `RP-${wrong.order.number}`, reason: r.rows[1].reason });

    // Uploading the same file again lists the same problems, not more of them.
    await sent(file);
    expect((await issues()).filter((x) => [ghost, wrong.cid, blank.cid, junk.cid].includes(x.consignmentId!))).toHaveLength(4);
  });

  it('a person closes an issue with a note; it cannot be closed twice, and it stays closed when the file is uploaded again', async () => {
    const a = await deliveredOrder(); const ghost = uniq('GONE-'); const file = csv([row(inv(), ghost, 500)]);
    await sent(file);
    const open = (await issues()).find((x) => x.consignmentId === ghost)!;
    await admin.post(`/admin/pathao/payouts/issues/${open.id}/resolve`).send({ note: '' }).expect(400);
    await admin.post(`/admin/pathao/payouts/issues/${open.id}/resolve`).send({ note: 'Not ours, paid to the other shop' }).expect(200);
    await admin.post(`/admin/pathao/payouts/issues/${open.id}/resolve`).send({ note: 'again' }).expect(404);
    await admin.post('/admin/pathao/payouts/issues/nope/resolve').send({ note: 'x' }).expect(404);
    expect((await issues()).some((x) => x.id === open.id)).toBe(false);
    await sent(file);
    expect((await issues()).some((x) => x.consignmentId === ghost)).toBe(false);
    expect(await t.db.auditLog.count({ where: { action: 'pathao.payout.resolve', entityId: open.id } })).toBe(1);
    expect(await entries(a.id)).toEqual([]);
  });

  it('a difference from what the webhooks posted is listed and nothing more is posted', async () => {
    const a = await deliveredOrder(); const i = inv();
    await paidHook(a.cid, i);
    expect(await entries(a.id)).toEqual(posted(a.total));

    // The file says Pathao's fee was 120, not the 100 the webhook reported; and another invoice paid it too.
    const r = await sent(csv([row(i, a.cid, a.total, { cod: 50, payout: a.total - 120 }), row(inv(), a.cid, a.total)]));
    expect(r).toMatchObject({ matched: 0, alreadyPosted: 0, differences: 2 });
    expect(r.rows[0].reason).toContain(`Already posted as collected ${n2(a.total)}, fees 100.00, payout ${n2(a.total - 100)}; this says collected ${n2(a.total)}, fees 120.00, payout ${n2(a.total - 120)}`);
    expect(r.rows[1].reason).toContain(`Already posted under invoice ${i}`);
    expect(await entries(a.id)).toEqual(posted(a.total));
    expect((await issues()).filter((x) => x.consignmentId === a.cid).map((x) => [x.code, x.source])).toEqual([['DIFFERENCE', 'FILE'], ['DIFFERENCE', 'FILE']]);

    // The same total fee split another way is not a difference.
    expect((await sent(csv([row(i, a.cid, a.total, { charge: 60, cod: 40 })]))).alreadyPosted).toBe(1);
  });

  it('a later webhook that disagrees with the posted payout is listed, not posted', async () => {
    const a = await deliveredOrder(); await paidHook(a.cid, inv());
    await hook(evt(a.cid, 'order.updated', '2026-12-15 13:00:00', { total_fee: '120' })).expect(202);
    expect(await entries(a.id)).toEqual(posted(a.total));
    expect((await issues()).filter((x) => x.consignmentId === a.cid)).toMatchObject([{ code: 'DIFFERENCE', source: 'WEBHOOK' }]);
  });

  it('refuses a file row whose invoice disagrees with an unposted invoice already linked to the consignment', async () => {
    const a = await deliver(await booked(), { total_fee: undefined });
    const linked = inv(); const other = inv();
    await paidHook(a.cid, linked);
    const r = await sent(csv([row(other, a.cid, a.total)]));
    expect(r).toMatchObject({ matched: 0, alreadyPosted: 0, differences: 1 });
    expect(r.rows[0].reason).toContain(`Already linked to invoice ${linked}`);
    expect(await entries(a.id)).toEqual([]);
    expect(await lineCount(a.cid)).toBe(0);
    expect(await consignment(a.id)).toMatchObject({ invoiceId: linked });
    expect((await issues()).filter((x) => x.consignmentId === a.cid).map((x) => [x.code, x.source]).sort()).toEqual([['DIFFERENCE', 'FILE'], ['MISSING_AMOUNT', 'WEBHOOK']]);
  });
});

describe('Payouts from the webhooks', () => {
  it('posts the payout once the invoice, collected amount and total fee are known', async () => {
    const a = await deliveredOrder();
    expect(await entries(a.id)).toEqual([]); // delivered, no invoice yet
    await paidHook(a.cid, '   ', '2026-12-16 08:30:00');
    expect(await entries(a.id)).toEqual([]);
    await paidHook(a.cid, ' INV-W1 ');
    expect(await entries(a.id)).toEqual(posted(a.total));
    expect(await t.db.pathaoPayoutLine.findFirstOrThrow({ where: { consignmentId: a.cid } })).toMatchObject({ invoiceId: 'INV-W1', source: 'WEBHOOK', payout: expect.anything() });
    await paidHook(a.cid, 'INV-W1', '2026-12-16 09:30:00'); // Pathao sends it again
    expect(await entries(a.id)).toEqual(posted(a.total));
  });

  it('lists an invoice that arrived before the amounts, and posts it as soon as the total fee shows up', async () => {
    const a = await deliver(await booked(), { total_fee: undefined }); // delivered, collected known, fee not yet
    await paidHook(a.cid, 'INV-W2');
    await paidHook(a.cid, 'INV-W2', '2026-12-16 09:30:00');
    expect(await entries(a.id)).toEqual([]);
    const open = (await issues()).filter((x) => x.consignmentId === a.cid);
    expect(open).toMatchObject([{ code: 'MISSING_AMOUNT', source: 'WEBHOOK', invoiceId: 'INV-W2', reason: expect.stringContaining('total fee') }]);

    await hook(evt(a.cid, 'order.updated', '2026-12-16 10:00:00', { total_fee: '100', delivery_fee: '70' })).expect(202);
    expect(await entries(a.id)).toEqual(posted(a.total));
    expect((await issues()).some((x) => x.consignmentId === a.cid)).toBe(false); // closed by itself
    expect(await t.db.pathaoPayoutIssue.findFirstOrThrow({ where: { consignmentId: a.cid } })).toMatchObject({ resolveNote: 'Posted' });
  });

  it('Resync finds the invoice of a delivered order whose order.paid was lost, and posts the payout', async () => {
    const a = await deliveredOrder();
    fake.setStatus(a.cid, 'Delivered', 'Delivered', '2026-12-15 12:00:00', '   ');
    await pathao.resync();
    expect(await consignment(a.id)).toMatchObject({ invoiceId: null });
    expect(await entries(a.id)).toEqual([]);
    fake.setStatus(a.cid, 'Delivered', 'Delivered', '2026-12-15 12:00:00', 'INV-R1');
    await pathao.resync();
    expect(await consignment(a.id)).toMatchObject({ invoiceId: 'INV-R1' });
    expect(await entries(a.id)).toEqual(posted(a.total));
    await pathao.resync();
    expect(await entries(a.id)).toEqual(posted(a.total));
  });

  it('the same payout from the webhook and from the file posts once, whichever comes first', async () => {
    const [first, second] = [await deliveredOrder(), await deliveredOrder()]; const [i1, i2] = [inv(), inv()];
    await paidHook(first.cid, i1);
    expect((await sent(csv([row(i1, first.cid, first.total)]))).rows[0].status).toBe('ALREADY_POSTED');

    expect((await sent(csv([row(i2, second.cid, second.total)]))).rows[0].status).toBe('MATCHED');
    await paidHook(second.cid, i2);
    expect(await entries(second.id)).toEqual(posted(second.total));
    for (const o of [first, second]) { expect(await entries(o.id)).toEqual(posted(o.total)); expect(await lineCount(o.cid)).toBe(1); }
    expect(await issues().then((l) => l.filter((x) => [first.cid, second.cid].includes(x.consignmentId!)))).toEqual([]);
  });

  it('a webhook and an upload at the same moment, and two uploads, post once', async () => {
    const [a, b] = [await deliveredOrder(), await deliveredOrder()]; const [i1, i2] = [inv(), inv()];
    const [up, wh] = await Promise.all([upload(csv([row(i1, a.cid, a.total)])), paidHook(a.cid, i1)]);
    expect(up.status).toBe(200); expect(wh.status).toBe(202);
    expect(await entries(a.id)).toEqual(posted(a.total));
    expect(await lineCount(a.cid)).toBe(1);

    const both = await Promise.all([sent(csv([row(i2, b.cid, b.total)])), sent(csv([row(i2, b.cid, b.total)]))]);
    expect(both.map((r) => r.rows[0].status).sort()).toEqual(['ALREADY_POSTED', 'MATCHED']);
    expect(await entries(b.id)).toEqual(posted(b.total));
  });
});

describe('Pathao\'s ledger and the unpaid report', () => {
  it('the balance equals the sum of the entries after any mix of webhooks and uploads', async () => {
    const [byHook, byFile, byBoth, prepaid] = [await deliveredOrder(), await deliveredOrder(), await deliveredOrder(), await booked({ paid: true })];
    await deliver(prepaid, { collected_amount: '0' });
    await paidHook(byHook.cid, inv());
    await sent(csv([row(inv(), byFile.cid, byFile.total)]));
    const i = inv(); await paidHook(byBoth.cid, i); await sent(csv([row(i, byBoth.cid, byBoth.total), row(inv(), prepaid.cid, 0)]));
    await sent(csv([row(i, byBoth.cid, byBoth.total)]));

    // Every payout nets to nothing on its own order: what he collected, less Pathao's fees, less what Pathao paid.
    for (const o of [byHook, byFile, byBoth, prepaid]) expect((await entries(o.id)).reduce((n, [, a]) => n + Number(a), 0)).toBe(0);
    // Other tickets write other kinds to this ledger (Missing goods, Cash receipts), so the whole ledger is summed whatever the kinds.
    const l = await ledger(); const cents = l.lines.reduce((n, x) => n + Math.round(Number(x.amount) * 100), 0);
    expect(l.balance).toBe((cents / 100).toFixed(2));
    expect(l.lines.at(-1)!.balance).toBe(l.balance);
    const sum = await t.db.partnerLedgerEntry.aggregate({ where: { partnerId: pathaoPartner.id }, _sum: { amount: true } });
    expect(l.balance).toBe(sum._sum.amount!.toFixed(2));
    expect(l.lines.filter((x) => ['COD_FEE', 'PATHAO_PAYOUT'].includes(x.kind)).length).toBeGreaterThanOrEqual(8);
  });

  it('lists Delivered and Partial delivery consignments with no payout once 7 Bangladesh days have passed', async () => {
    const aged = (id: string, days: number) => t.db.consignment.update({ where: { orderId: id }, data: { deliveredAt: new Date(Date.now() - days * 86_400_000) } });
    const [seven, six, partial, settled, onTheWay] = [await deliveredOrder(), await deliveredOrder(), await booked({ qty: 2 }), await deliveredOrder(), await booked()];
    await hook(evt(partial.cid, 'order.partial-delivery', '2026-12-15 12:00:00', { collected_amount: '400' })).expect(202); // no fee reported yet
    await paidHook(settled.cid, inv());
    await Promise.all([aged(seven.id, 7), aged(six.id, 6), aged(partial.id, 9), aged(settled.id, 12), aged(onTheWay.id, 12)]);

    const mine = [seven, six, partial, settled, onTheWay].map((o) => o.cid);
    const list = (await unpaid()).filter((x) => mine.includes(x.consignmentId));
    expect(list.map((x) => x.consignmentId)).toEqual([partial.cid, seven.cid]); // oldest first; 6 days, paid and still-on-the-way are not there
    expect(list[0]).toMatchObject({ orderId: partial.id, orderNumber: `RP-${partial.order.number}`, invoiceId: null, ageDays: 9, collected: '400.00', fee: null, expected: null });
    expect(list[1]).toMatchObject({ ageDays: 7, collected: n2(seven.total), fee: '100.00', expected: n2(seven.total - 100) });
    expect(new Date(list[1].deliveredAt).getTime()).toBeLessThan(Date.now() - 6.9 * 86_400_000);

    await sent(csv([row(inv(), seven.cid, seven.total)])); // paid at last
    expect((await unpaid()).some((x) => x.consignmentId === seven.cid)).toBe(false);
  });
});

describe('Who may do what', () => {
  it('reading the lists needs ledger.view, uploading and closing need ledger.receive, and nobody else gets in', async () => {
    const a = await deliveredOrder(); const file = csv([row(inv(), uniq('NOPE-'), 100)]);
    const viewer = await staff([P.LEDGER_VIEW]); const receiver = await staff([P.LEDGER_RECEIVE]); const other = await staff([P.ORDER_VIEW]);
    await issues(viewer); await unpaid(viewer);
    await upload(file, viewer).expect(403);
    await viewer.post('/admin/pathao/payouts/issues/x/resolve').send({ note: 'x' }).expect(403);

    const open = (await issues()).find((x) => x.reason.includes('No consignment'))!;
    await receiver.get('/admin/pathao/payouts/issues').expect(403); // receiving alone does not show the lists
    await receiver.get('/admin/pathao/payouts/unpaid').expect(403);
    await upload(file, receiver).expect(200);
    await receiver.post(`/admin/pathao/payouts/issues/${open.id}/resolve`).send({ note: 'Checked' }).expect(200);

    for (const c of [other, t.client()]) {
      const denied = c === other ? 403 : 401;
      await c.get('/admin/pathao/payouts/issues').expect(denied);
      await c.get('/admin/pathao/payouts/unpaid').expect(denied);
      await upload(file, c).expect(denied);
      await c.post(`/admin/pathao/payouts/issues/${open.id}/resolve`).send({ note: 'x' }).expect(denied);
    }
    expect(await entries(a.id)).toEqual([]);
  });
});

describe('Pathao shipments by delivery date', () => {
  const route = '/admin/reports/pathao';
  const from = '2021-06-11'; const to = '2021-06-12';
  const report = async (q: Record<string, string> = {}) => (await admin.get(route).query({ from, to, ...q }).expect(200)).body as ShipmentReportDTO;

  it('excludes booking attempts from the report and CSV until a retry has a Pathao ID', async () => {
    const date = '2021-06-10'; const q = { from: date, to: date, day: date };
    const [failed, timedOut, started] = [await packed(), await packed(), await packed()];
    await t.db.order.updateMany({ where: { id: { in: [failed, timedOut, started] } }, data: { deliveryDate: day(date) } });
    fake.failNext.push({ kind: 'error', message: 'Address refused' }, { kind: 'timeout' });
    const attempt = await admin.post('/admin/pathao/book').send({ orderIds: [failed, timedOut] }).expect(200);
    expect(attempt.body.results).toMatchObject([{ ok: false }, { ok: false }]);
    await t.db.consignment.create({ data: { orderId: started, state: 'STARTED', amountToCollect: '100' } });
    expect(await report(q)).toMatchObject({ rows: [], consignments: [] });
    expect((await admin.get(`${route}/export.csv`).query(q).expect(200)).text.trimEnd().split('\r\n')).toHaveLength(1);
    for (const status of ['FAILED', 'STARTED', 'TIMED_OUT']) {
      await admin.get(route).query({ ...q, status }).expect(400);
      await admin.get(`${route}/export.csv`).query({ ...q, status }).expect(400);
    }

    const retry = await bookPacked(failed);
    expect(await report(q)).toMatchObject({
      rows: [{ day: date, shipments: 1, unsettled: 1, cod: n2(retry.total), fees: null, payout: null, difference: null }],
      consignments: [{ orderId: failed, consignmentId: retry.cid, status: 'BOOKED', fees: null, expectedNet: null, payout: null, difference: null }],
    });
    const csv = await admin.get(`${route}/export.csv`).query({ ...q, status: 'BOOKED' }).expect(200);
    expect(csv.text.trimEnd().split('\r\n')).toHaveLength(2);
    expect(csv.text).toContain(`${date},${retry.cid},RP-${retry.order.number},BOOKED,`);
  });

  it('counts only confirmed kept units on the dashboard after a partial shipment', async () => {
    const units = async () => (await admin.get('/admin/dashboard/figures?refresh=1').expect(200)).body.month.orders.deliveredUnits;
    const before = await units();
    const partial = await deliver(await booked({ qty: 3 }), { collected_amount: '400' }, 'order.partial-delivery');
    await t.db.order.update({ where: { id: partial.id }, data: { outcomeAt: new Date() } });
    expect(await units()).toBe(before);
    const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId: partial.id } });
    await admin.post(`/admin/orders/${partial.id}/returns`).send({ lines: [{ orderItemId: item.id, quantity: 2 }], reason: 'Other' }).expect(200);
    expect(await units()).toBe(before + 1);
  });

  it('totals known fees, prefers posted fees and compares only reconciled payouts with expected net', async () => {
    const paid = await deliveredOrder(); const unpaid = await deliveredOrder(); const missing = await deliver(await booked(), { total_fee: undefined });
    const partial = await deliver(await booked({ qty: 2 }), { collected_amount: '400' }, 'order.partial-delivery');
    const returned = await deliver(await booked(), { collected_amount: '0' }, 'order.returned');
    await t.db.order.updateMany({ where: { id: { in: [paid.id, unpaid.id, missing.id, partial.id] } }, data: { deliveryDate: day(from) } });
    await t.db.order.update({ where: { id: returned.id }, data: { deliveryDate: day(to) } });
    const invoice = inv(); const missingInvoice = inv(); await paidHook(missing.cid, missingInvoice);
    const delivered = { from, to, day: from, status: 'DELIVERED' };
    const unposted = await report(delivered);
    expect(unposted.rows).toMatchObject([{ shipments: 3, unsettled: 2, incomplete: 1, fees: '200.00', expectedNet: null, payout: null, difference: null }]);
    expect(unposted.consignments.find((x) => x.consignmentId === paid.cid)).toMatchObject({ settlement: 'UNSETTLED', fees: '100.00', expectedNet: n2(paid.total - 100), payout: null, difference: null });
    const unpostedCsv = await admin.get(`${route}/export.csv`).query(delivered).expect(200);
    expect(unpostedCsv.text).toContain(`UNSETTLED,100.00,${n2(paid.total - 100)},,\r\n`);

    const file = await sent(csv([row(invoice, paid.cid, paid.total, { charge: 72.25, payout: paid.total - 102.26 }), row(invoice, partial.cid, 400)]));
    expect(file.matched).toBe(2);

    const r = await report(); expect(r.consignments).toEqual([]);
    expect(r.rows).toMatchObject([
      { day: to, shipments: 1, reconciled: 0, unsettled: 1, incomplete: 0, returned: '1000.00', fees: '100.00', expectedNet: null, payout: null, difference: null },
      { day: from, shipments: 4, reconciled: 1, unsettled: 1, incomplete: 2, cod: n2(paid.total + unpaid.total + missing.total + partial.total), collected: n2(paid.total + unpaid.total + missing.total + 400), fees: '302.25', expectedNet: n2(paid.total - 102.25), payout: n2(paid.total - 102.26), difference: '-0.01' },
    ]);
    const detail = await report({ day: from });
    expect(detail.consignments).toHaveLength(4);
    expect(detail.consignments.find((x) => x.consignmentId === paid.cid)).toMatchObject({ orderId: paid.id, orderNumber: `RP-${paid.order.number}`, settlement: 'RECONCILED', cod: n2(paid.total), returned: '0.00', fees: '102.25', expectedNet: n2(paid.total - 102.25), payout: n2(paid.total - 102.26), difference: '-0.01' });
    expect(detail.consignments.find((x) => x.consignmentId === unpaid.cid)).toMatchObject({ settlement: 'UNSETTLED', fees: '100.00', expectedNet: n2(unpaid.total - 100), payout: null, difference: null });
    expect(detail.consignments.find((x) => x.consignmentId === missing.cid)).toMatchObject({ settlement: 'INCOMPLETE', invoiceId: missingInvoice, fees: null, expectedNet: null, payout: null, difference: null });
    expect(detail.consignments.find((x) => x.consignmentId === partial.cid)).toMatchObject({ settlement: 'INCOMPLETE', collected: '400.00', returned: null, fees: '100.00', expectedNet: null, payout: '300.00', difference: null });

    const q = { from, to, day: from, status: 'PARTIAL_DELIVERY' };
    const before = await admin.get(`${route}/export.csv`).query(q).expect(200);
    expect(before.text.trimEnd().split('\r\n')).toHaveLength(2);
    expect(before.text).toContain(`${from},${partial.cid},RP-${partial.order.number},PARTIAL_DELIVERY,`);
    expect(before.text).toContain(`400.00,,${invoice},INCOMPLETE,100.00,,300.00,\r\n`);

    // Return intake identifies the refused unit; the amount collected is not the expected amount.
    const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId: partial.id } });
    await admin.post(`/admin/orders/${partial.id}/returns`).send({ lines: [{ orderItemId: item.id, quantity: 1 }], reason: 'Other' }).expect(200);
    const known = await report(q);
    expect(known.rows).toMatchObject([{ day: from, shipments: 1, reconciled: 1, incomplete: 0, returned: '1000.00', expectedNet: n2(partial.total - 1100), payout: '300.00', difference: n2(1400 - partial.total) }]);
    expect(known.consignments).toMatchObject([{ consignmentId: partial.cid, status: 'PARTIAL_DELIVERY', settlement: 'RECONCILED', difference: n2(1400 - partial.total) }]);
    const after = await admin.get(`${route}/export.csv`).query(q).expect(200);
    expect(after.headers['content-disposition']).toContain(`pathao-shipments-${from}-to-${from}.csv`);
    expect(after.text).toContain(`RECONCILED,100.00,${n2(partial.total - 1100)},300.00,${n2(1400 - partial.total)}\r\n`);
    expect(await t.db.auditLog.count({ where: { action: 'report.export', after: { path: ['report'], equals: 'pathao' } } })).toBeGreaterThan(0);
    expect((await report({ from: to })).rows).toMatchObject([{ day: to, shipments: 1 }]);
    await admin.get(route).query({ status: 'unknown' }).expect(400);
    await admin.get(route).query({ day: '2021-02-30' }).expect(400);
    await admin.get(`${route}/export.csv`).query({ from: to, to: from }).expect(400);
  });
});

describe('Which wallet Pathao paid into', () => {
  const wallet = async () => (await admin.post('/admin/accounts/wallets').send({ name: uniq('PTP Wallet '), type: 'BANK', openingBalance: '0', openingDate: '2026-01-01' }).expect(201)).body.id as string;
  const balance = async (id: string) => (await admin.get(`/admin/accounts/wallets/${id}`).expect(200)).body.balance as string;
  const into = async (buf: Buffer, accountId: string) => (await upload(buf).field('accountId', accountId).expect(200)).body as PathaoPayoutResultDTO;
  const history = async (q: object) => (await admin.get('/admin/pathao/payouts/history').query(q).expect(200)).body;

  it('one row per invoice for what the file agrees with, also when a webhook posted it first, and never twice', async () => {
    const w = await wallet(); const [a, b, c] = [await deliveredOrder(), await deliveredOrder(), await deliveredOrder()]; const i = inv();
    await paidHook(a.cid, i); // posted before the file
    const file = csv([row(i, a.cid, a.total), row(i, b.cid, b.total), row(i, c.cid, c.total + 1)]);
    const r = await into(file, w);
    expect(r).toMatchObject({ matched: 1, alreadyPosted: 1, unmatched: 1, depositProblems: [], deposits: [{ invoiceId: i, amount: n2(a.total + b.total - 200) }] });
    expect(await balance(w)).toBe(n2(a.total + b.total - 200));
    expect((await into(file, w)).deposits).toEqual([]); expect(await balance(w)).toBe(n2(a.total + b.total - 200));
    const h = await history({ q: i });
    expect(h).toMatchObject({ total: 1, totals: { waiting: '0.00' } });
    expect(h.items[0]).toMatchObject({ invoiceId: i, orders: 2, collected: n2(a.total + b.total), deliveryCharge: '140.00', codFee: '60.00', payout: n2(a.total + b.total - 200), waitingOrders: 0, deposits: [{ account: { id: w } }] });
  });

  it('can be said later, taken back with a reason, and said again', async () => {
    const [w, x] = [await wallet(), await wallet()]; const a = await deliveredOrder(); const i = inv(); await sent(csv([row(i, a.cid, a.total)]));
    expect((await history({ q: `RP-${a.order.number}`, waiting: 1 })).items[0]).toMatchObject({ invoiceId: i, waiting: n2(a.total - 100), deposits: [] });
    const go = (accountId: string) => admin.post(`/admin/pathao/payouts/history/${i}/deposit`).send({ accountId });
    const both = await Promise.all([go(w), go(w)]); expect(both.map((r) => r.status).sort()).toEqual([201, 400]); expect(await balance(w)).toBe(n2(a.total - 100));
    const id = both.find((r) => r.status === 201)!.body.id as string;
    await admin.post(`/admin/pathao/payouts/deposits/${id}/reverse`).send({}).expect(400);
    await admin.post(`/admin/pathao/payouts/deposits/${id}/reverse`).send({ note: 'Wrong bank' }).expect(201); await admin.post(`/admin/pathao/payouts/deposits/${id}/reverse`).send({ note: 'x' }).expect(409);
    expect(await balance(w)).toBe('0.00'); await go(x).expect(201); expect(await balance(x)).toBe(n2(a.total - 100));
    expect(await entries(a.id)).toEqual(posted(a.total)); // the Pathao ledger never moved
    expect((await admin.get(`/admin/pathao/payouts/history/${i}`).expect(200)).body).toMatchObject([{ orderId: a.id, deposited: true }]);
    expect((await admin.get('/admin/pathao/payouts/history/export.csv').query({ q: i }).expect(200)).text).toContain(i);
    await admin.get('/admin/pathao/payouts/history/none').expect(404); await go('nope').expect(400);
  });

  it('a payout that only charges fees leaves the wallet', async () => {
    const w = await wallet(); const b = await booked({ paid: true }); await deliver(b, { collected_amount: '0' });
    await into(csv([row(inv(), b.cid, 0)]), w); expect(await balance(w)).toBe('-100.00');
  });

  it('an unknown wallet stops the upload before anything is posted', async () => {
    const a = await deliveredOrder(); await upload(csv([row(inv(), a.cid, a.total)])).field('accountId', 'nope').expect(400); expect(await lineCount(a.cid)).toBe(0);
  });

  it('the unpaid list takes the days to wait', async () => {
    const a = await deliveredOrder(); const get = async (days?: number) => ((await admin.get('/admin/pathao/payouts/unpaid').query({ days }).expect(200)).body as PathaoUnpaidDTO[]).some((x) => x.orderId === a.id);
    await t.db.consignment.update({ where: { orderId: a.id }, data: { deliveredAt: new Date(Date.now() - 4 * 86_400_000) } });
    expect([await get(), await get(0), await get(3), await get(5)]).toEqual([false, true, true, false]);
    expect((await admin.get('/admin/pathao/payouts/unpaid/export.csv').query({ days: 3 }).expect(200)).text).toContain(a.cid);
    await (await staff([P.ORDER_VIEW])).get('/admin/pathao/payouts/history').expect(403);
  });
});
