import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { StockService } from '../src/modules/stock/stock.service.js';
import { address, boot, checkoutAddress, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const stock = t.app.get(StockService);
const stationIds: string[] = []; const zoneIds: string[] = []; const partnerIds: string[] = [];
afterAll(async () => {
  await t.db.policeStation.deleteMany({ where: { id: { in: stationIds } } });
  await t.db.zone.deleteMany({ where: { id: { in: zoneIds } } });
  await t.db.deliveryPartner.deleteMany({ where: { id: { in: partnerIds } } });
  await t.app.close();
});

const make = async (o = {}, v = {}) => (await admin.post('/admin/products').send(productBody(o, v)).expect(201)).body;
const vid = (p: { variants: { id: string }[] }) => p.variants[0].id;
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const dhaka = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const receive = (variantId: string, quantity: number, code: string, extra: { expiresAt?: Date; unitCost?: string } = {}) => t.db.$transaction((tx) => stock.receive(tx, { variantId, quantity, kind: 'IMPORT', code, ...extra }));
/** Places a COD order for the given [variantId, quantity] lines. `as` is a signed-in customer client. */
const place = async (lines: [string, number][], as: TestClient = t.client()) => {
  for (const [variantId, quantity] of lines) await as.post('/cart/items').send({ variantId, quantity }).expect(201);
  await as.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200);
  const r = await as.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true }).expect(201);
  return t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) }, include: { items: true } });
};
const confirm = (id: string, body: object = {}) => admin.post(`/admin/orders/${id}/confirm`).send(body);
const detail = async (id: string) => (await admin.get(`/admin/orders/${id}`).expect(200)).body;
const stockCard = async (variantId: string) => (await admin.get(`/admin/inventory/${variantId}/stock-card`).expect(200)).body;
const reject = (id: string, body: object) => admin.post(`/admin/orders/${id}/reject`).send(body);
const logs = (orderId: string) => t.db.orderLog.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } });
const password = 'Password123';
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('conf')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Confirm Tester', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200);
  return { c, id: (await t.db.user.findUniqueOrThrow({ where: { email } })).id };
};
const adminId = async () => (await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } })).id;

describe('confirming an order', () => {
  it('checkout takes no stock; Confirm takes it, assigns the invoice number and delivery date, and credits the confirmer', async () => {
    const p = await make({}, { stockQuantity: 10 }); const v = vid(p);
    const order = await place([[v, 3]]);
    expect(order.status).toBe('PENDING');
    expect(await onHand(v)).toBe(10);
    expect(await t.db.stockMovement.count({ where: { referenceId: order.id } })).toBe(0);
    expect(order.invoiceNumber).toBeNull();

    const res = await confirm(order.id).expect(200);
    expect(res.body).toMatchObject({ status: 'CONFIRMED', targetCreditId: await adminId() });
    expect(res.body.invoiceNumber).toBeGreaterThan(0);
    expect(res.body.deliveryDate.slice(0, 10)).toBe(dhaka(1));
    expect(await onHand(v)).toBe(7);
    const after = await t.db.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } });
    expect(after.confirmedAt).not.toBeNull();
    expect(after.items[0].batchId).not.toBeNull();
    expect(after.items[0].unitCost).not.toBeNull();
    expect((await logs(order.id)).map((l) => [l.field, l.fromValue, l.toValue, l.actorId])).toEqual(expect.arrayContaining([['status', 'PENDING', 'CONFIRMED', await adminId()], ['deliveryDate', null, dhaka(1), await adminId()]]));
    expect(await t.db.orderStatusHistory.count({ where: { orderId: order.id, toStatus: 'CONFIRMED' } })).toBe(1);
    expect((await t.db.auditLog.findFirst({ where: { action: 'order.confirm', entityId: order.id } }))).not.toBeNull();
  });

  it('numbers invoices one after another with no gaps, and keeps the number when stock is short', async () => {
    const v = vid(await make({}, { stockQuantity: 5 }));
    const [a, b, c] = [await place([[v, 1]]), await place([[v, 1]]), await place([[v, 5]])];
    const na = (await confirm(a.id).expect(200)).body.invoiceNumber; const nb = (await confirm(b.id).expect(200)).body.invoiceNumber;
    expect(nb).toBe(na + 1);
    await confirm(c.id).expect(409);
    const d = await place([[v, 1]]);
    expect((await confirm(d.id).expect(200)).body.invoiceNumber).toBe(nb + 1);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: c.id } })).invoiceNumber).toBeNull();
  });

  it('refuses a short order, lists the short lines, and changes nothing', async () => {
    const [p1, p2, p3] = [await make({ name: uniq('Short A ') }, { stockQuantity: 5 }), await make({ name: uniq('Short B ') }, { stockQuantity: 5 }), await make({ name: uniq('Fine C ') }, { stockQuantity: 5 })];
    const order = await place([[vid(p1), 4], [vid(p2), 4], [vid(p3), 4]]);
    // Someone else's order took stock in the meantime.
    for (const p of [p1, p2]) await t.db.$transaction((tx) => stock.take(tx, { variantId: vid(p), quantity: 3, kind: 'SALE', referenceType: 'test', referenceId: 'other' }));
    const res = await confirm(order.id).expect(409);
    expect(res.body.errors).toHaveLength(2);
    expect(res.body.errors.map((e: { message: string }) => e.message).join('|')).toContain(p1.name);
    expect(res.body.errors.map((e: { message: string }) => e.message).join('|')).toContain(p2.name);
    expect(res.body.errors.map((e: { message: string }) => e.message).join('|')).not.toContain(p3.name);
    expect(res.body.errors.map((e: { message: string }) => e.message).join('|')).toMatch(/4 ordered, 2 in stock/);
    expect(await onHand(vid(p3))).toBe(5);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
    expect(await logs(order.id)).toHaveLength(0);
  });

  it('never sells the last unit twice when two confirms race, for two orders and for one order', async () => {
    const v = vid(await make({}, { stockQuantity: 1 }));
    const [a, b] = [await place([[v, 1]]), await place([[v, 1]])];
    const rs = await Promise.all([confirm(a.id), confirm(b.id)]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await onHand(v)).toBe(0);

    const w = vid(await make({}, { stockQuantity: 5 }));
    const one = await place([[w, 2]]);
    const twice = await Promise.all([confirm(one.id), confirm(one.id)]);
    expect(twice.filter((r) => r.status === 200)).toHaveLength(1);
    expect(twice.filter((r) => r.status !== 200)[0].status).toBeGreaterThanOrEqual(400);
    expect(await onHand(w)).toBe(3);
    expect(await t.db.orderLog.count({ where: { orderId: one.id, field: 'status' } })).toBe(1);
  });

  it('takes first-expiry-first-out and copies the Batch and cost, averaging when a line spans Batches', async () => {
    const v = vid(await make({}, { stockQuantity: 0 }));
    const dated = await receive(v, 2, 'SOON', { expiresAt: day('2027-03-01'), unitCost: '10.00' });
    const undated = await receive(v, 5, 'LATER', { unitCost: '20.00' });
    const order = await place([[v, 4]]);
    await confirm(order.id).expect(200);
    const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    expect(item.batchId).toBe(dated.id);
    expect(item.unitCost?.toFixed(2)).toBe('15.00');
    const viewer = await staff([P.ORDER_VIEW]);
    const { body } = await viewer.c.get(`/admin/orders/${order.id}`).expect(200);
    expect(body.items[0]).not.toHaveProperty('unitCost');
    expect((await t.db.stockBatch.findUniqueOrThrow({ where: { id: dated.id } })).quantity).toBe(0);
    expect((await t.db.stockBatch.findUniqueOrThrow({ where: { id: undated.id } })).quantity).toBe(3);

    const single = await place([[v, 2]]);
    await confirm(single.id).expect(200);
    const one = await t.db.orderItem.findFirstOrThrow({ where: { orderId: single.id } });
    expect([one.batchId, one.unitCost?.toFixed(2)]).toEqual([undated.id, '20.00']);
  });

  it('applies quantity, discount, delivery charge and date edits, recalculates totals and logs each old and new value', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const order = await place([[v, 2]]);
    const unit = Number(order.items[0].unitPrice);
    const res = await confirm(order.id, { items: [{ itemId: order.items[0].id, quantity: 3 }], discount: '100', deliveryCharge: '75', deliveryDate: dhaka(4), note: 'Customer called' }).expect(200);
    const o = await t.db.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } });
    expect(o.items[0].quantity).toBe(3);
    expect(Number(o.items[0].lineTotal)).toBe(unit * 3);
    expect(Number(o.subtotal)).toBe(unit * 3);
    expect(o.discountTotal.toFixed(2)).toBe('100.00');
    expect(o.shippingTotal.toFixed(2)).toBe('75.00');
    expect(Number(o.grandTotal)).toBe(unit * 3 - 100 + 75 + Number(o.packagingTotal) + Number(o.taxTotal));
    expect(res.body.deliveryDate.slice(0, 10)).toBe(dhaka(4));
    expect(await onHand(v)).toBe(7);
    const l = await logs(order.id);
    const by = (f: string) => l.find((x) => x.field === f)!;
    expect([by('quantity').fromValue, by('quantity').toValue, by('quantity').itemId]).toEqual(['2', '3', order.items[0].id]);
    expect([by('discount').fromValue, by('discount').toValue]).toEqual([order.discountTotal.toFixed(2), '100.00']);
    expect([by('deliveryCharge').fromValue, by('deliveryCharge').toValue]).toEqual([order.shippingTotal.toFixed(2), '75.00']);
    expect(by('deliveryDate').toValue).toBe(dhaka(4));
    expect(by('status').note).toBe('Customer called');
    expect(l.every((x) => x.actorId === o.targetCreditId)).toBe(true);
  });

  it('logs a move from line 2 to area even when the combined address text stays the same', async () => {
    const buyer = t.client(); const variantId = vid(await make());
    const { id: policeStationId, district } = (await admin.get('/admin/locations/stations?q=Mirpur%20Model').expect(200)).body.items[0];
    await buyer.post('/cart/items').send({ variantId, quantity: 1 }).expect(201);
    const shippingAddress = { ...address, policeStationId, line2: 'Block A', district: district.name };
    const receipt = (await buyer.post('/checkout').send({ phone: address.phone, shippingAddress, paymentMethod: 'cod', acceptTerms: true }).expect(201)).body;
    const { id } = (await buyer.get(`/orders/${receipt.orderNumber}`).query({ token: receipt.accessToken }).expect(200)).body;
    await confirm(id, { shippingAddress: { divisionId: district.division.id, districtId: district.id, policeStationId, line1: address.line1, line2: '', area: 'Block A', city: address.area } }).expect(200);
    const after = await detail(id);
    expect(after.addresses).toContainEqual(expect.objectContaining({ type: 'SHIPPING', line2: null, area: 'Block A', city: address.area }));
    expect(after.logs).toContainEqual(expect.objectContaining({ field: 'shippingAddress', fromValue: expect.stringContaining('Line 2: "Block A"'), toValue: expect.stringContaining('Area: "Block A"') }));
  });

  it('quotes corrected delivery at the discounted threshold and records the shipping snapshot without changing the customer book', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const buyer = t.client(); await t.register(buyer, { name: 'Address Buyer', email: `${uniq('address')}@test.local`, password });
    const o = await place([[v, 2]], buyer);
    const original = await checkoutAddress(t.db);
    const saved = (await buyer.post('/account/addresses').send(original).expect(201)).body;
    const district = await t.db.district.findFirstOrThrow({ where: { name: { not: 'Dhaka' } } });
    const partner = await t.db.deliveryPartner.create({ data: { name: uniq('Courier '), kind: 'COURIER', courierCode: uniq('CC') } });
    const zone = await t.db.zone.create({ data: { name: uniq('New zone '), charge: '142.27', freeOverAmount: '1800', deliveryPartnerId: partner.id } });
    const station = await t.db.policeStation.create({ data: { name: uniq('New station '), districtId: district.id, zoneId: zone.id, chargeOverride: '83.49' } });
    stationIds.push(station.id); zoneIds.push(zone.id); partnerIds.push(partner.id);
    const location = { divisionId: district.divisionId, districtId: district.id, policeStationId: station.id };
    const shippingAddress = { ...location, line1: 'New house, Road 5', line2: 'Floor 3', area: 'New area' };
    const preview = (subtotal: string) => admin.get(`/admin/orders/${o.id}/confirm-delivery?${new URLSearchParams({ ...location, subtotal })}`);
    expect((await preview('1800').expect(200)).body).toMatchObject({ zoneName: zone.name, deliveryCharge: '0.00', suggestedPartner: { partner: { id: partner.id }, source: 'zone' } });
    expect((await preview('1799.99').expect(200)).body.deliveryCharge).toBe('83.49');
    await confirm(o.id, { shippingAddress: { ...shippingAddress, districtId: 'wrong' } }).expect(400);
    await confirm(o.id, { shippingAddress: { ...shippingAddress, divisionId: 'wrong' } }).expect(400);
    await t.db.policeStation.update({ where: { id: station.id }, data: { isActive: false } });
    await preview('1000').expect(400);
    await confirm(o.id, { shippingAddress, deliveryCharge: '0' }).expect(400);
    await t.db.policeStation.update({ where: { id: station.id }, data: { isActive: true } });
    const pending = await detail(o.id);
    expect(pending.logs).toEqual([]); expect((await stockCard(v)).onHand).toBe(10);
    await confirm(o.id, { shippingAddress, discount: '200.01' }).expect(200);
    const after = await detail(o.id);
    expect(after.addresses).toContainEqual(expect.objectContaining({ type: 'SHIPPING', line1: shippingAddress.line1, line2: shippingAddress.line2, area: shippingAddress.area, district: district.name, policeStationId: station.id }));
    expect(after).toMatchObject({ shippingMethodName: zone.name, shippingTotal: '83.49', grandTotal: '1883.48', payments: [{ amount: '1883.48' }] });
    expect((await stockCard(v)).onHand).toBe(8);
    expect(after.logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'shippingAddress', fromValue: expect.stringContaining(original.line1), toValue: expect.stringContaining(shippingAddress.line1) }),
      expect.objectContaining({ field: 'policeStationId', fromValue: original.policeStationId, toValue: station.id }),
      expect.objectContaining({ field: 'shippingMethodName', fromValue: pending.shippingMethodName, toValue: zone.name }),
      expect.objectContaining({ field: 'deliveryCharge', fromValue: Number(pending.shippingTotal).toFixed(2), toValue: '83.49' }),
    ]));
    expect((await buyer.get('/account/addresses').expect(200)).body).toEqual([saved]);
    const free = await place([[v, 2]]);
    await confirm(free.id, { shippingAddress, discount: '200' }).expect(200);
    expect((await detail(free.id)).shippingTotal).toBe('0');
  });

  it('keeps paid totals fixed, applies explicit overrides to packing and reprints only, never to custody', async () => {
    const v = vid(await make({}, { stockQuantity: 4 })); const o = await place([[v, 1]]);
    const original = await checkoutAddress(t.db);
    const district = await t.db.district.findFirstOrThrow({ where: { name: 'Dhaka' } });
    const courier = (isActive: boolean) => t.db.deliveryPartner.create({ data: { kind: 'COURIER', name: uniq('Packing '), courierCode: uniq('CP'), isActive } });
    const suggested = await courier(true); const chosen = await courier(false);
    const station = await t.db.policeStation.create({ data: { name: uniq('Packing station '), districtId: district.id, deliveryPartnerId: suggested.id, chargeOverride: '123.45' } });
    stationIds.push(station.id); partnerIds.push(suggested.id, chosen.id);
    const location = { divisionId: district.divisionId, districtId: district.id, policeStationId: station.id };
    const shippingAddress = { ...location, line1: 'Parcel address' };
    const preview = (await admin.get(`/admin/orders/${o.id}/confirm-delivery?${new URLSearchParams({ ...location, subtotal: '1000' })}`).expect(200)).body;
    expect(preview.suggestedPartner).toMatchObject({ source: 'station', partner: { id: suggested.id } });
    expect(preview.partners).not.toContainEqual(expect.objectContaining({ id: chosen.id }));
    const body = { shippingAddress, packingPartnerId: chosen.id, deliveryCharge: o.shippingTotal.toFixed(2) };
    await confirm(o.id, body).expect(400);
    await t.db.deliveryPartner.update({ where: { id: chosen.id }, data: { isActive: true } });
    await t.db.order.update({ where: { id: o.id }, data: { paymentMethod: 'sslcommerz', paymentStatus: 'PAID' } });
    await confirm(o.id, { ...body, deliveryCharge: o.shippingTotal.plus('0.01').toFixed(2) }).expect(400);
    const pending = await detail(o.id);
    expect(pending).toMatchObject({ status: 'PENDING', packingPartnerId: null, invoiceNumber: null, logs: [] });
    expect(pending.addresses).toContainEqual(expect.objectContaining({ type: 'SHIPPING', ...original }));
    expect((await stockCard(v)).onHand).toBe(4);
    await confirm(o.id, body).expect(200);
    expect((await detail(o.id)).logs).toContainEqual(expect.objectContaining({ field: 'packingPartnerId', fromValue: null, toValue: chosen.id }));
    const list = (await admin.get('/admin/packing').expect(200)).body;
    expect(list.groups).toContainEqual(expect.objectContaining({ stations: expect.arrayContaining([expect.objectContaining({ policeStationId: station.id, partner: expect.objectContaining({ id: suggested.id }), orders: expect.arrayContaining([expect.objectContaining({ id: o.id, partner: expect.objectContaining({ id: chosen.id }) })]) })]) }));
    for (const action of ['packed', 'reprinted']) {
      const print = (await admin.post('/admin/orders/print').send({ ids: [o.id] }).expect(200)).body.results[0];
      expect(print).toMatchObject({ action, order: { policeStation: station.name, partner: { id: chosen.id }, address: expect.stringContaining(shippingAddress.line1), grandTotal: o.grandTotal.toFixed(2) } });
    }
    const packed = await detail(o.id);
    expect(packed).toMatchObject({ status: 'PACKED', packingPartnerId: chosen.id, consignment: null, shipments: [] });
    expect(Number(packed.shippingTotal).toFixed(2)).toBe(body.deliveryCharge);
    // Order detail does not expose scans into an open Handover.
    expect(await t.db.handoverItem.count({ where: { orderId: o.id } })).toBe(0);
  });

  it('refuses bad edits: a line from another order, a discount over the items, a past date', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const [a, b] = [await place([[v, 1]]), await place([[v, 1]])];
    await confirm(a.id, { items: [{ itemId: b.items[0].id, quantity: 1 }] }).expect(400);
    await confirm(a.id, { discount: '999999' }).expect(400);
    await confirm(a.id, { deliveryDate: dhaka(-3) }).expect(400);
    await confirm(a.id, { deliveryDate: 'tomorrow' }).expect(400);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('PENDING');
    expect(await onHand(v)).toBe(10);
  });

  it('credits the creator when the order was created by staff, else the confirmer', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const creator = await staff([P.ORDER_VIEW]);
    const made = await place([[v, 1]]);
    await t.db.order.update({ where: { id: made.id }, data: { createdById: creator.id } });
    expect((await confirm(made.id).expect(200)).body.targetCreditId).toBe(creator.id);
    const self = await place([[v, 1]]);
    expect((await confirm(self.id).expect(200)).body.targetCreditId).toBe(await adminId());
  });

  it('only a Pending order can be confirmed, and the generic status route cannot skip Confirm', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const o = await place([[v, 1]]);
    await admin.patch(`/admin/orders/${o.id}/status`).send({ status: 'DELIVERED' }).expect(400);
    await admin.patch(`/admin/orders/${o.id}/status`).send({ status: 'PACKED' }).expect(400);
    await confirm(o.id).expect(200);
    await confirm(o.id).expect(400);
    await reject(o.id, { reason: 'Out of stock' }).expect(400);
    expect(await onHand(v)).toBe(9);
    // The generic route still confirms, through the same routine.
    const g = await place([[v, 1]]);
    await admin.patch(`/admin/orders/${g.id}/status`).send({ status: 'CONFIRMED' }).expect(200);
    const gg = await t.db.order.findUniqueOrThrow({ where: { id: g.id } });
    expect(gg.invoiceNumber).not.toBeNull(); expect(gg.deliveryDate).not.toBeNull();
    expect(await onHand(v)).toBe(8);
  });

  it('gives a cancelled confirmed order back to stock once, and a rejected Pending order moves nothing', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const o = await place([[v, 4]]);
    await confirm(o.id).expect(200);
    expect(await onHand(v)).toBe(6);
    const cancel = (id: string, c = admin) => c.post(`/admin/orders/${id}/cancel`).send({ reason: 'Out of stock' });
    await cancel(o.id).expect(200);
    expect(await onHand(v)).toBe(10);
    await cancel(o.id).expect(400);
    expect(await onHand(v)).toBe(10);

    const p = await place([[v, 4]]);
    await reject(p.id, { reason: 'Fake or duplicate order' }).expect(200);
    expect(await onHand(v)).toBe(10);
    expect(await t.db.stockMovement.count({ where: { referenceId: p.id } })).toBe(0);
  });
});

describe('rejecting an order', () => {
  it('records the reason from the setting, counts once against the customer, and logs it', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const reasons = (await admin.get('/admin/orders/reject-reasons').expect(200)).body.reasons as string[];
    expect(reasons).toEqual(expect.arrayContaining(['Customer unreachable', 'Out of stock']));

    const buyer = t.client(); const email = `${uniq('rej')}@test.local`;
    await t.register(buyer, { name: 'Reject Buyer', email, password });
    const o = await place([[v, 1]], buyer);
    const before = await t.db.user.findUniqueOrThrow({ where: { email } });
    await reject(o.id, { reason: 'Not a real reason' }).expect(400);
    await reject(o.id, {}).expect(400);
    const res = await reject(o.id, { reason: reasons[0], note: 'Phone off twice' }).expect(200);
    expect(res.body).toMatchObject({ status: 'REJECTED', rejectReason: reasons[0] });
    const row = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect([row.status, row.rejectReason]).toEqual(['REJECTED', reasons[0]]);
    expect(row.cancelledAt).not.toBeNull();
    const after = await t.db.user.findUniqueOrThrow({ where: { email } });
    expect(after.rejectedCount).toBe(before.rejectedCount + 1);
    expect((await logs(o.id)).map((l) => [l.field, l.fromValue, l.toValue])).toEqual([['status', 'PENDING', 'REJECTED']]);
    expect((await logs(o.id))[0].note).toContain('Phone off twice');
    await reject(o.id, { reason: reasons[0] }).expect(400);
    expect((await t.db.user.findUniqueOrThrow({ where: { email } })).rejectedCount).toBe(before.rejectedCount + 1);
  });

  it('follows the editable reason list', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const was = (await admin.get('/admin/orders/reject-reasons').expect(200)).body.reasons;
    await admin.put('/admin/settings/order.rejectReasons').send({ value: ['Only this one'] }).expect(200);
    try {
      const o = await place([[v, 1]]);
      await reject(o.id, { reason: was[0] }).expect(400);
      await reject(o.id, { reason: 'Only this one' }).expect(200);
    } finally { await admin.put('/admin/settings/order.rejectReasons').send({ value: was }).expect(200); }
  });
});

describe('orders placed before Confirm took stock (legacy Pending)', () => {
  const legacy = async (variantId: string, quantity: number) => {
    const o = await place([[variantId, quantity]]);
    await t.db.$transaction((tx) => stock.take(tx, { variantId, quantity, kind: 'SALE', referenceType: 'order', referenceId: o.id }));
    return o;
  };
  const held = async (orderId: string) => 0 - ((await t.db.stockMovement.aggregate({ where: { referenceType: 'order', referenceId: orderId, kind: { in: ['SALE', 'CANCEL'] } }, _sum: { quantity: true } }))._sum.quantity ?? 0);

  it('confirming takes no second time: on-hand drops exactly once', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const o = await legacy(v, 3);
    expect(await onHand(v)).toBe(7);
    await confirm(o.id).expect(200);
    expect(await onHand(v)).toBe(7);
    expect(await held(o.id)).toBe(3);
    expect(await t.db.stockMovement.count({ where: { referenceId: o.id, kind: 'SALE' } })).toBe(1);
    const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId: o.id } });
    expect(item.batchId).not.toBeNull();
  });

  it('counts the held stock when checking: confirms with nothing else on the shelf, takes only the extra, gives back the excess', async () => {
    const v = vid(await make({}, { stockQuantity: 3 }));
    const o = await legacy(v, 3);
    expect(await onHand(v)).toBe(0);
    await confirm(o.id).expect(200);
    expect(await onHand(v)).toBe(0);

    const w = vid(await make({}, { stockQuantity: 10 }));
    const up = await legacy(w, 2);
    await confirm(up.id, { items: [{ itemId: up.items[0].id, quantity: 5 }] }).expect(200);
    expect([await onHand(w), await held(up.id)]).toEqual([5, 5]);

    const down = await legacy(w, 4);
    expect(await onHand(w)).toBe(1);
    await confirm(down.id, { items: [{ itemId: down.items[0].id, quantity: 1 }] }).expect(200);
    expect([await onHand(w), await held(down.id)]).toEqual([4, 1]);

    const short = await legacy(w, 4);
    await confirm(short.id, { items: [{ itemId: short.items[0].id, quantity: 20 }] }).expect(409);
    expect(await held(short.id)).toBe(4);
  });

  it('rejecting gives the checkout stock back, and cancelling a never-confirmed new order does not invent stock', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const o = await legacy(v, 3);
    await reject(o.id, { reason: 'Customer unreachable' }).expect(200);
    expect(await onHand(v)).toBe(10);
    expect(await held(o.id)).toBe(0);
    const fresh = await place([[v, 3]]);
    await t.db.order.update({ where: { id: fresh.id }, data: { status: 'CONFIRMED', paymentStatus: 'PAID' } });
    await admin.post(`/admin/orders/${fresh.id}/cancel`).send({ reason: 'Out of stock' }).expect(200);
    expect(await onHand(v)).toBe(10);
  });
});

describe('who may confirm and reject', () => {
  it('needs the Confirm orders permission, on every route that can confirm or reject', async () => {
    const v = vid(await make({}, { stockQuantity: 20 }));
    const editor = await staff([P.ORDER_VIEW, P.ORDER_EDIT]); const confirmer = await staff([P.ORDER_VIEW, P.ORDER_CONFIRM]); const canceller = await staff([P.ORDER_VIEW, P.ORDER_CANCEL]);
    const [a, b, c, d, e] = [await place([[v, 1]]), await place([[v, 1]]), await place([[v, 1]]), await place([[v, 1]]), await place([[v, 1]])];
    await editor.c.post(`/admin/orders/${a.id}/confirm`).send({}).expect(403);
    await editor.c.post(`/admin/orders/${a.id}/reject`).send({ reason: 'Out of stock' }).expect(403);
    await editor.c.get('/admin/orders/reject-reasons').expect(403);
    await editor.c.patch(`/admin/orders/${a.id}/status`).send({ status: 'CONFIRMED' }).expect(403);
    await editor.c.post(`/admin/orders/${a.id}/cancel`).send({ reason: 'Out of stock' }).expect(403);
    await editor.c.get('/admin/orders/cancel-reasons').expect(403);
    await editor.c.get(`/admin/orders/${a.id}/confirm-delivery`).expect(403);
    const bulk = (await editor.c.post('/admin/orders/bulk').send({ ids: [a.id], status: 'CONFIRMED' }).expect(200)).body;
    expect([bulk.updated, bulk.failed.length]).toEqual([0, 1]);
    await t.client().post(`/admin/orders/${a.id}/confirm`).send({}).expect(401);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('PENDING');

    await confirmer.c.post(`/admin/orders/${a.id}/confirm`).send({}).expect(200);
    await confirmer.c.post(`/admin/orders/${b.id}/reject`).send({ reason: 'Out of stock' }).expect(200);
    await confirmer.c.get('/admin/orders/reject-reasons').expect(200);
    expect((await t.db.orderLog.findFirstOrThrow({ where: { orderId: a.id, field: 'status' } })).actorId).toBe(confirmer.id);
    // Cancelling is its own permission: Edit orders alone is not enough, and the generic status route never cancels.
    await editor.c.patch(`/admin/orders/${a.id}/status`).send({ status: 'CANCELLED' }).expect(400);
    await canceller.c.get('/admin/orders/cancel-reasons').expect(200);
    await canceller.c.post(`/admin/orders/${a.id}/cancel`).send({ reason: 'Out of stock' }).expect(200);
    void c; void d; void e;
  });
});

describe('what staff see on the order', () => {
  it('returns the customer success record, the risky flag, the creator and the Order log with who did what', async () => {
    const v = vid(await make({}, { stockQuantity: 10 }));
    const buyer = t.client(); const email = `${uniq('card')}@test.local`;
    await t.register(buyer, { name: 'Card Buyer', email, password });
    const o = await place([[v, 1]], buyer);
    let body = (await admin.get(`/admin/orders/${o.id}`).expect(200)).body;
    expect(body.customer).toMatchObject({ successRate: null, risky: false, deliveredCount: 0, returnedCount: 0, rejectedCount: 0 });
    expect(body.logs).toEqual([]);
    await t.db.user.update({ where: { email }, data: { ordersCount: 5, deliveredCount: 1, returnedCount: 2, rejectedCount: 1, tag: 'RISKY' } });
    await confirm(o.id, { discount: '10' }).expect(200);
    body = (await admin.get(`/admin/orders/${o.id}`).expect(200)).body;
    expect(body.customer).toMatchObject({ successRate: 33, risky: true, returnedCount: 2, rejectedCount: 1, tag: 'RISKY' });
    expect(body.logs.map((l: { field: string }) => l.field)).toEqual(expect.arrayContaining(['discount', 'deliveryDate', 'status']));
    expect(body.logs.every((l: { actor: { name: string } }) => l.actor.name.length > 0)).toBe(true);
    expect(body).toMatchObject({ status: 'CONFIRMED', invoiceNumber: expect.any(Number), targetCredit: { id: await adminId() } });
    // A guest order belongs to the customer with that phone, so staff see that record too.
    const g = await place([[v, 1]]);
    expect((await admin.get(`/admin/orders/${g.id}`).expect(200)).body.customer).toMatchObject({ id: expect.any(String), risky: false });
  });
});
