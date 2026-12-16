import type { AdvanceDTO, DeliveryOrderDTO, DeliveryManLedgerDTO, OrderMoneyDTO } from '@roopelle/shared';
import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import type { FakePathaoAdapter } from '../src/modules/pathao/fake-adapter.js';
import { PathaoService } from '../src/modules/pathao/pathao.service.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const fake = t.app.get(PathaoService).adapter as FakePathaoAdapter;
Object.assign(fake, { seq: 1_000_000 + (Math.floor(Date.now() / 1000) % 1_000_000) }); // the fake counts from DL000001FK and other suites leave those Consignments in the shared test database
const variant = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 5000 })).expect(201)).body.variants[0].id as string;
const mirpur = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const savar = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Savar', isActive: true, district: { name: 'Dhaka' } } });
const pathaoPartner = await t.db.deliveryPartner.upsert({ where: { courierCode: 'PATHAO' }, create: { kind: 'COURIER', name: 'Pathao', courierCode: 'PATHAO' }, update: { isActive: true } });
await t.db.policeStation.update({ where: { id: savar.id }, data: { deliveryPartnerId: pathaoPartner.id } });
const adminUser = await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });

afterAll(async () => {
  await t.db.policeStation.update({ where: { id: savar.id }, data: { deliveryPartnerId: null } });
  await t.db.partnerLedgerEntry.deleteMany({ where: { partner: { name: { startsWith: 'AD ' } } } });
  await t.db.handover.deleteMany({ where: { partner: { name: { startsWith: 'AD ' } } } });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'AD ' } } });
  await t.app.close();
});

const login = async (email: string) => { const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c; };
const staff = async (roles: string[]) => {
  const email = `${uniq('ad')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  return { id, c: await login(email) };
};
const withPermissions = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T24_').toUpperCase(), permissions }).expect(201)).body;
  return (await staff([role.name])).c;
};
interface Man { id: string; c: TestClient; partner: { id: string } }
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('AD '), phone: '01811111111', employeeId: u.id }).expect(201)).body as { id: string };
  return { ...u, partner };
};

const fm = (n: number) => n.toFixed(2);
/** A Confirmed COD order for one unit; `print` makes it Packed. */
const order = async (o: { station?: { id: string }; print?: boolean; confirm?: boolean } = {}) => {
  const station = o.station ?? mirpur; const c = t.client();
  await c.post('/cart/items').send({ variantId: variant, quantity: 1 }).expect(201);
  await c.put('/cart/shipping').send({ policeStationId: station.id }).expect(200);
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const placed = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  if (o.confirm !== false) await admin.post(`/admin/orders/${placed.id}/confirm`).send({}).expect(200);
  if (o.confirm !== false && o.print !== false) await admin.post('/admin/orders/print').send({ ids: [placed.id] }).expect(200);
  return { id: placed.id, number: placed.number, grand: Number(placed.grandTotal) };
};
const body = (amount: string, extra: Record<string, unknown> = {}) => ({ method: 'BKASH', transactionId: uniq('TX'), amount, ...extra });
const record = async (id: string, amount: string, extra: Record<string, unknown> = {}, as: TestClient = admin) => (await as.post(`/admin/orders/${id}/advances`).send(body(amount, extra)).expect(201)).body as AdvanceDTO;
const verify = (a: AdvanceDTO, as: TestClient = admin) => as.post(`/admin/advances/${a.id}/verify`);
const reject = (a: AdvanceDTO, reason: string | undefined, as: TestClient = admin) => as.post(`/admin/advances/${a.id}/reject`).send(reason === undefined ? {} : { reason });
const verified = async (id: string, amount: string) => { const a = await record(id, amount); await verify(a).expect(201); return a; };
const moneyOf = async (id: string) => (await admin.get(`/admin/orders/${id}`).expect(200)).body.money as OrderMoneyDTO;
const packingCash = async (id: string) => {
  const groups = (await admin.get('/admin/packing').expect(200)).body.groups as { stations: { orders: { id: string; cashToCollect: string }[] }[] }[];
  return groups.flatMap((g) => g.stations).flatMap((s) => s.orders).find((o) => o.id === id)?.cashToCollect;
};
const labelCash = async (id: string) => (await admin.post('/admin/orders/print').send({ ids: [id] }).expect(200)).body.results[0].order.cashToCollect as string;
const logs = (orderId: string, field: string) => t.db.orderLog.findMany({ where: { orderId, field }, orderBy: { createdAt: 'asc' } });
const handOver = async (m: Man, orderId: string) => {
  const h = (await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: tomorrow() }).expect(201)).body as { id: string };
  const placed = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  await admin.post(`/admin/handovers/${h.id}/scan`).send({ code: String(placed.invoiceNumber) }).expect(200);
  await m.c.post(`/admin/me/handovers/${h.id}/accept`).send({ flagged: [] }).expect(200);
  return h.id;
};
const dmPage = async (m: Man, id: string) => ((await m.c.get('/admin/me/orders').expect(200)).body.items as DeliveryOrderDTO[]).find((o) => o.id === id)!;
const ledger = async (m: Man) => (await admin.get(`/admin/delivery-men/${m.partner.id}/ledger`).expect(200)).body as DeliveryManLedgerDTO;
const kinds = async (m: Man) => (await ledger(m)).lines.map((l) => [l.kind, l.amount]);

describe('Recording an Advance', () => {
  it('keeps the method, transaction ID and amount, waits Pending, and calls no gateway', async () => {
    const o = await order({ print: false }); const payments = await t.db.payment.count({ where: { orderId: o.id } });
    const a = await record(o.id, '300', { method: 'NAGAD', transactionId: '  Tx-Keep-1 ' });
    expect(a).toMatchObject({ orderId: o.id, method: 'NAGAD', transactionId: 'Tx-Keep-1', amount: '300.00', status: 'PENDING', createdBy: adminUser.name, verifiedBy: null, rejectedBy: null });
    expect(await logs(o.id, 'advance')).toMatchObject([{ fromValue: null, toValue: 'PENDING', note: expect.stringContaining('Tx-Keep-1') }]);
    expect(await t.db.auditLog.count({ where: { action: 'advance.create', entityId: a.id } })).toBe(1);
    expect(await t.db.payment.count({ where: { orderId: o.id } })).toBe(payments);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).paymentStatus).toBe('UNPAID');
    expect(await moneyOf(o.id)).toMatchObject({ cashToCollect: fm(o.grand), verifiedAdvances: '0.00', advances: [{ id: a.id, status: 'PENDING' }] });
  });

  it('refuses missing or bad fields with the field named, and an order that takes no Advance', async () => {
    const o = await order({ print: false });
    const err = async (b: Record<string, unknown>, path: string) => expect((await admin.post(`/admin/orders/${o.id}/advances`).send(b).expect(400)).body.errors.map((e: { path: string }) => e.path)).toContain(path);
    await err({ transactionId: 'T1', amount: '100' }, 'method');
    await err(body('100', { method: 'PAYPAL' }), 'method');
    await err(body('100', { transactionId: '   ' }), 'transactionId');
    await err({ method: 'BKASH', amount: '100' }, 'transactionId');
    await err(body('0'), 'amount'); await err(body('-5'), 'amount'); await err(body('abc'), 'amount');
    await err(body(fm(o.grand + 1)), 'amount');
    expect(await t.db.advance.count({ where: { orderId: o.id } })).toBe(0);

    await admin.post(`/admin/orders/nope/advances`).send(body('100')).expect(404);
    await admin.post(`/admin/orders/${o.id}/cancel`).send({ reason: 'Customer asked to cancel' }).expect(200);
    await admin.post(`/admin/orders/${o.id}/advances`).send(body('100')).expect(400);
    const online = await order({ print: false });
    await t.db.order.update({ where: { id: online.id }, data: { paymentMethod: 'sslcommerz', paymentStatus: 'PAID' } });
    await admin.post(`/admin/orders/${online.id}/advances`).send(body('100')).expect(400);
  });

  it('refuses a transaction ID that is already recorded, whatever its case or spacing, on any order', async () => {
    const [a, b] = [await order({ print: false }), await order({ print: false })];
    const first = await record(a.id, '100', { transactionId: 'Dup-Tx-9' });
    for (const [id, txid] of [[a.id, 'dup-tx-9'], [a.id, ' DUP-TX-9 '], [b.id, 'Dup-Tx-9']]) {
      const r = await admin.post(`/admin/orders/${id}/advances`).send(body('50', { transactionId: txid })).expect(409);
      expect(r.body.errors[0].path).toBe('transactionId'); expect(JSON.stringify(r.body)).toContain('already recorded');
    }
    expect(await t.db.advance.count({ where: { txKey: 'dup-tx-9' } })).toBe(1);
    await reject(first, 'Never arrived').expect(201); // a rejected payment's ID stays used
    await admin.post(`/admin/orders/${b.id}/advances`).send(body('50', { transactionId: 'Dup-Tx-9' })).expect(409);
  });

  it('lets only one of two simultaneous requests with the same transaction ID in', async () => {
    const [a, b] = [await order({ print: false }), await order({ print: false })]; const transactionId = uniq('Race-');
    const res = await Promise.all([a, b].map((o) => admin.post(`/admin/orders/${o.id}/advances`).send(body('100', { transactionId }))));
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await t.db.advance.count({ where: { txKey: transactionId.toLowerCase() } })).toBe(1);
  });
});

describe('Only a verified Advance lowers the cash to collect', () => {
  it('leaves the Packing list and label alone while Pending, lowers them once verified, and restores them when rejected', async () => {
    const [listed, printed] = [await order({ print: false }), await order()]; // the Packing list shows Confirmed orders, the label is printed from a Packed one
    const [a, b] = [await record(listed.id, '400'), await record(printed.id, '400')];
    expect(await packingCash(listed.id)).toBe(fm(listed.grand)); expect(await labelCash(printed.id)).toBe(fm(printed.grand));
    await verify(a).expect(201); await verify(b).expect(201);
    expect(await packingCash(listed.id)).toBe(fm(listed.grand - 400)); expect(await labelCash(printed.id)).toBe(fm(printed.grand - 400));
    expect((await moneyOf(printed.id)).cashToCollect).toBe(fm(printed.grand - 400));
    const r = await reject(b, 'Not in the bKash statement').expect(201);
    expect(r.body).toMatchObject({ status: 'REJECTED', rejectedBy: adminUser.name, rejectReason: 'Not in the bKash statement', verifiedBy: adminUser.name });
    await reject(a, 'Not in the bKash statement').expect(201);
    expect(await packingCash(listed.id)).toBe(fm(listed.grand)); expect(await labelCash(printed.id)).toBe(fm(printed.grand));
    const log = await logs(printed.id, 'advance');
    expect(log.map((l) => [l.fromValue, l.toValue])).toEqual([[null, 'PENDING'], ['PENDING', 'VERIFIED'], ['VERIFIED', 'REJECTED']]);
    expect(log.at(-1)!.note).toContain('Not in the bKash statement');
    expect(log.every((l) => l.actorId === adminUser.id)).toBe(true);
  });

  it('a Pending or rejected Advance changes nothing on the Delivery man\'s page, the Handover or the ledger', async () => {
    const m = await man(); const o = await order();
    const pending = await record(o.id, '300'); const rejected = await record(o.id, '200'); await reject(rejected, 'Wrong number').expect(201);
    const handover = await handOver(m, o.id);
    expect(await dmPage(m, o.id)).toMatchObject({ cashToCollect: fm(o.grand) });
    expect((await admin.get(`/admin/handovers/${handover}`).expect(200)).body.cashToCollect).toBe(fm(o.grand));
    await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: fm(o.grand) }).expect(200);
    expect(await kinds(m)).toEqual([['CASH_COLLECTED', fm(o.grand)]]);
    expect((await admin.get(`/admin/advances?status=PENDING`).expect(200)).body.map((x: AdvanceDTO) => x.id)).toContain(pending.id);
  });

  it('a verified Advance lowers the Handover, the Delivery man\'s page, the cash he may report and what the ledger charges him', async () => {
    const m = await man(); const o = await order(); await verified(o.id, '400');
    const handover = await handOver(m, o.id); const due = fm(o.grand - 400);
    expect(await dmPage(m, o.id)).toMatchObject({ cashToCollect: due });
    expect((await admin.get(`/admin/delivery-men/${m.partner.id}/orders`).expect(200)).body.items[0].cashToCollect).toBe(due);
    expect((await admin.get(`/admin/handovers/${handover}`).expect(200)).body.cashToCollect).toBe(due);
    const r = await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: fm(o.grand) }).expect(400);
    expect(r.body.errors[0]).toMatchObject({ path: 'cashCollected', message: expect.stringContaining(due) });
    await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: due }).expect(200);
    expect(await kinds(m)).toEqual([['CASH_COLLECTED', due]]);
  });

  it('a verified Advance after handover lowers the Delivery man\'s page, and a reject after he reported cancels what he is now over-charged', async () => {
    const m = await man(); const o = await order();
    await handOver(m, o.id);
    const a = await record(o.id, '300'); await verify(a).expect(201);
    expect(await dmPage(m, o.id)).toMatchObject({ cashToCollect: fm(o.grand - 300) });
    expect(await kinds(m)).toEqual([]);
    await reject(a, 'Reversed by the bank').expect(201);
    expect(await dmPage(m, o.id)).toMatchObject({ cashToCollect: fm(o.grand) });

    // He reported the full cash; the Advance verified afterwards means he now holds 300 too much: one REVERSAL in the same step.
    await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: fm(o.grand) }).expect(200);
    const b = await record(o.id, '300'); await verify(b).expect(201);
    expect(await kinds(m)).toEqual([['CASH_COLLECTED', fm(o.grand)], ['REVERSAL', '-300.00']]);
    expect((await ledger(m)).balance).toBe(fm(o.grand - 300));
    expect((await logs(o.id, 'advance')).at(-1)!.note).toContain('Partner ledger lowered by 300.00');
    // Rejecting it again never charges him for cash he did not collect.
    await reject(b, 'Not paid').expect(201);
    expect(await kinds(m)).toEqual([['CASH_COLLECTED', fm(o.grand)], ['REVERSAL', '-300.00']]);
  });

  it('refuses fractional Pathao COD before claiming or sending a booking, without changing the label', async () => {
    const o = await order({ station: savar });
    await verified(o.id, '250.50');
    const due = fm(o.grand - 250.5);
    expect(await labelCash(o.id)).toBe(due);
    const before = fake.bookings.size;
    const result = (await admin.post('/admin/pathao/book').send({ orderIds: [o.id] }).expect(200)).body.results[0];
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('whole taka') });
    expect(result.reason).toContain(due);
    expect(fake.bookings.size).toBe(before);
    expect(await t.db.consignment.findUnique({ where: { orderId: o.id } })).toBeNull();
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('PACKED');
  });

  it('is lowered on the Pathao queue and booking, and an Advance verified after booking flags the Consignment without changing what Pathao was asked', async () => {
    const o = await order({ station: savar }); const a = await verified(o.id, '250');
    const queue = (await admin.get('/admin/pathao').expect(200)).body.ready as { id: string; cashToCollect: string }[];
    expect(queue.find((r) => r.id === o.id)!.cashToCollect).toBe(fm(o.grand - 250));
    const res = (await admin.post('/admin/pathao/book').send({ orderIds: [o.id] }).expect(200)).body.results[0];
    expect(res).toMatchObject({ ok: true });
    expect(fake.bookings.get(res.consignmentId)!.input.amountToCollect).toBe(o.grand - 250);
    expect((await t.db.consignment.findUniqueOrThrow({ where: { orderId: o.id } })).amountToCollect.toFixed(2)).toBe(fm(o.grand - 250));

    const pending = await record(o.id, '100');
    expect(await t.db.consignment.findUniqueOrThrow({ where: { orderId: o.id } })).toMatchObject({ needsStaffCheck: false });
    await verify(pending).expect(201);
    const c = await t.db.consignment.findUniqueOrThrow({ where: { orderId: o.id } });
    expect(c.needsStaffCheck).toBe(true); expect(c.staffCheckNote).toContain(`${fm(o.grand - 250)}`);
    expect(c.staffCheckNote).toContain(fm(o.grand - 350)); expect(c.amountToCollect.toFixed(2)).toBe(fm(o.grand - 250));
    expect(fake.bookings.get(res.consignmentId)!.input.amountToCollect).toBe(o.grand - 250);
    expect((await logs(o.id, 'advance')).at(-1)!.note).toContain('flagged for staff');
    expect(a.status).toBe('PENDING'); // the DTO from before verifying
  });
});

describe('Rejecting and settling', () => {
  it('rejecting needs a reason, records who and why, and cannot be repeated; a decided Advance cannot be verified again', async () => {
    const o = await order({ print: false }); const a = await record(o.id, '200');
    await reject(a, undefined).expect(400); await reject(a, '   ').expect(400);
    expect((await t.db.advance.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('PENDING');
    const r = (await reject(a, 'Wrong amount').expect(201)).body as AdvanceDTO;
    expect(r).toMatchObject({ status: 'REJECTED', rejectedBy: adminUser.name, rejectReason: 'Wrong amount', rejectedAt: expect.any(String) });
    await reject(a, 'Again').expect(409); await verify(a).expect(409);
    const b = await record(o.id, '200'); await verify(b).expect(201); await verify(b).expect(409);
    await admin.post('/admin/advances/nope/verify').expect(404);
    expect(await t.db.auditLog.count({ where: { action: 'advance.reject', entityId: a.id } })).toBe(1);
    expect(await t.db.auditLog.count({ where: { action: 'advance.verify', entityId: b.id } })).toBe(1);
  });

  it('refuses to verify Advances that together pass the order total', async () => {
    const o = await order({ print: false });
    const [a, b] = [await record(o.id, fm(o.grand - 100)), await record(o.id, fm(o.grand - 100))];
    await verify(a).expect(201);
    expect((await verify(b).expect(400)).body.errors[0].path).toBe('amount');
    expect((await t.db.advance.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('PENDING');
    await admin.post(`/admin/orders/${o.id}/advances`).send(body('101')).expect(400);
  });

  it('the "to verify" list shows Pending Advances oldest first, with who recorded them, and the other statuses on request', async () => {
    const o = await order({ print: false });
    const [a, b, c] = [await record(o.id, '100'), await record(o.id, '110'), await record(o.id, '120')];
    await verify(b).expect(201); await reject(c, 'No money').expect(201);
    const list = async (q: string) => ((await admin.get(`/admin/advances${q}`).expect(200)).body as AdvanceDTO[]).filter((x) => x.orderId === o.id).map((x) => x.id);
    expect(await list('')).toEqual([a.id]); expect(await list('?status=PENDING')).toEqual([a.id]);
    expect(await list('?status=VERIFIED')).toEqual([b.id]); expect(await list('?status=REJECTED')).toEqual([c.id]);
    const row = ((await admin.get('/admin/advances').expect(200)).body as AdvanceDTO[]).find((x) => x.id === a.id)!;
    expect(row).toMatchObject({ orderNumber: `RP-${o.number}`, method: 'BKASH', amount: '100.00', createdBy: adminUser.name });
    await admin.get('/admin/advances?status=NOPE').expect(400);
  });
});

describe('Refund records', () => {
  it('allows rejection only when remaining payments cover the recorded refunds', async () => {
    const o = await order({ print: false });
    const a = await verified(o.id, '200');
    const b = await verified(o.id, '100');
    await admin.post(`/admin/orders/${o.id}/refunds`).send({ method: 'BANK', reference: 'REF', amount: '200' }).expect(201);
    expect((await reject(a, 'Reversed').expect(400)).body.message).toMatch(/refund/i);
    expect(await moneyOf(o.id)).toMatchObject({ verifiedAdvances: '300.00', refundable: '100.00' });
    await reject(b, 'Reversed').expect(201);
    expect(await moneyOf(o.id)).toMatchObject({ verifiedAdvances: '200.00', refundable: '0.00' });
  });

  it('lowers the net sale, writes the Order log, cannot pass what was paid, and calls no gateway', async () => {
    const o = await order({ print: false }); const payments = await t.db.payment.count({ where: { orderId: o.id } });
    const refund = (b: Record<string, unknown>) => admin.post(`/admin/orders/${o.id}/refunds`).send({ method: 'BANK', reference: 'REF-1', ...b });
    expect((await refund({ amount: '10' }).expect(400)).body.errors[0].path).toBe('amount'); // nothing paid yet
    await verified(o.id, '500');
    expect(await moneyOf(o.id)).toMatchObject({ netSale: fm(o.grand), refunded: '0.00', refundable: '500.00' });

    await refund({ amount: '600' }).expect(400);
    const r = (await refund({ amount: '200', note: 'Customer changed mind' }).expect(201)).body;
    expect(r).toMatchObject({ orderId: o.id, amount: '200.00', method: 'BANK', reference: 'REF-1', note: 'Customer changed mind', createdBy: adminUser.name });
    expect(await moneyOf(o.id)).toMatchObject({ netSale: fm(o.grand - 200), refunded: '200.00', refundable: '300.00', refunds: [{ id: r.id }] });
    expect(await logs(o.id, 'refund')).toMatchObject([{ toValue: '200.00', actorId: adminUser.id, note: expect.stringContaining('REF-1') }]);
    expect(await t.db.auditLog.count({ where: { action: 'order.refund', entityId: o.id } })).toBe(1);

    await refund({ amount: '300.01' }).expect(400);
    await refund({ amount: '300' }).expect(201);
    expect(await moneyOf(o.id)).toMatchObject({ netSale: fm(o.grand - 500), refunded: '500.00', refundable: '0.00' });
    await refund({ amount: '0.01' }).expect(400);
    expect(await t.db.refund.count({ where: { orderId: o.id } })).toBe(2);
    expect(await t.db.payment.count({ where: { orderId: o.id } })).toBe(payments);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).paymentStatus).toBe('UNPAID');
  });

  it('needs the amount, method and reference; counts cash a Delivery man collected and the whole of an online payment as paid', async () => {
    const m = await man(); const o = await order(); await handOver(m, o.id);
    await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: fm(o.grand) }).expect(200);
    const refund = (b: Record<string, unknown>) => admin.post(`/admin/orders/${o.id}/refunds`).send(b);
    const err = async (b: Record<string, unknown>, path: string) => expect((await refund(b).expect(400)).body.errors.map((e: { path: string }) => e.path)).toContain(path);
    await err({ method: 'BANK', reference: 'R' }, 'amount'); await err({ amount: '0', method: 'BANK', reference: 'R' }, 'amount');
    await err({ amount: '10', reference: 'R' }, 'method'); await err({ amount: '10', method: 'BANK', reference: ' ' }, 'reference');
    await refund({ amount: fm(o.grand + 1), method: 'CASH', reference: 'R' }).expect(400);
    await refund({ amount: fm(o.grand), method: 'CASH', reference: 'R' }).expect(201);
    expect(await moneyOf(o.id)).toMatchObject({ netSale: '0.00', refundable: '0.00' });

    const online = await order({ print: false });
    await t.db.order.update({ where: { id: online.id }, data: { paymentMethod: 'sslcommerz', paymentStatus: 'PAID' } });
    await admin.post(`/admin/orders/${online.id}/refunds`).send({ amount: fm(online.grand + 1), method: 'BANK', reference: 'R' }).expect(400);
    await admin.post(`/admin/orders/${online.id}/refunds`).send({ amount: '100', method: 'BANK', reference: 'R' }).expect(201);
    expect(await moneyOf(online.id)).toMatchObject({ netSale: fm(online.grand - 100), refundable: fm(online.grand - 100) });
    await admin.post('/admin/orders/nope/refunds').send({ amount: '1', method: 'BANK', reference: 'R' }).expect(404);
  });
});

describe('Who may do what', () => {
  it('Order team records, Accounts verifies and refunds, nobody else; everyone must be signed in', async () => {
    const team = await staff(['ORDER_TEAM']); const accounts = await staff(['ACCOUNTS']); const store = await staff(['STORE']);
    const o = await order({ print: false });
    await record(o.id, '100', {}, team.c);
    await accounts.c.post(`/admin/orders/${o.id}/advances`).send(body('100')).expect(403);
    await store.c.post(`/admin/orders/${o.id}/advances`).send(body('100')).expect(403);
    const a = await record(o.id, '100', {}, await withPermissions([P.ADVANCE_CREATE]));

    await verify(a, team.c).expect(403); await reject(a, 'No', team.c).expect(403); await verify(a, store.c).expect(403);
    await team.c.get('/admin/advances').expect(403); await store.c.get('/admin/advances').expect(403);
    await accounts.c.get('/admin/advances').expect(200);
    await verify(a, accounts.c).expect(201);
    expect((await t.db.advance.findUniqueOrThrow({ where: { id: a.id } })).verifiedById).toBe(accounts.id);

    const refund = (as: TestClient) => as.post(`/admin/orders/${o.id}/refunds`).send({ amount: '10', method: 'BANK', reference: 'R' });
    await refund(team.c).expect(403); await refund(store.c).expect(403); await refund(accounts.c).expect(201);
    expect((await accounts.c.get(`/admin/orders/${o.id}`).expect(200)).body.money.refunded).toBe('10.00');
    await store.c.get(`/admin/orders/${o.id}`).expect(200); // Store may see the order (order.view), and the money block with it

    const anon = t.client();
    await anon.post(`/admin/orders/${o.id}/advances`).send(body('1')).expect(401); await anon.get('/admin/advances').expect(401);
    await anon.post(`/admin/advances/${a.id}/verify`).expect(401); await refund(anon).expect(401);
  });
});
