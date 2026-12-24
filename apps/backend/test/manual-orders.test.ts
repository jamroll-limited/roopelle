import { randomInt } from 'node:crypto';
import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { boot, checkoutAddress, productBody, uniq } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.db.zone.deleteMany({ where: { name: { startsWith: 'MO ' } } }); await t.app.close(); });

const phone = () => `017${randomInt(10000000, 100000000)}`;
const make = async (o = {}, v = {}) => (await admin.post('/admin/products').send(productBody(o, v)).expect(201)).body;
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const adminId = async () => (await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } })).id;
/** A Police station of our own in a quiet district, inside a Zone that charges 95, so charges here are ours alone. */
const district = (await t.db.policeStation.findFirstOrThrow({ where: { district: { name: 'Pirojpur' } } })).districtId;
const station = async (charge = '95') => {
  const s = (await admin.post('/admin/locations/stations').send({ districtId: district, name: uniq('Manual ') }).expect(201)).body;
  const z = (await admin.post('/admin/zones').send({ name: uniq('MO '), charge }).expect(201)).body;
  await admin.post(`/admin/zones/${z.id}/stations`).send({ stationIds: [s.id] }).expect(201);
  return s as { id: string; name: string };
};
const body = (variantId: string, stn: { id: string }, o: Record<string, unknown> = {}) => ({ phone: phone(), name: 'Phone Buyer', policeStationId: stn.id, line1: 'House 5, Road 3', items: [{ variantId, quantity: 2 }], source: 'PHONE', ...o });
const create = (b: object, c = admin) => c.post('/admin/orders/manual').send(b);
const order = (id: string) => t.db.order.findUniqueOrThrow({ where: { id }, include: { items: true, addresses: true, payments: true } });
const password = 'Password123';
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('manual')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Phone Desk', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200);
  return { c, id: (await t.db.user.findUniqueOrThrow({ where: { email } })).id };
};

describe('manual phone and Facebook orders', () => {
  it('saves a Pending cash-on-delivery order for a new phone number, creating the Customer once and reusing them next time', async () => {
    const stn = await station(); const v = (await make({}, { regularPrice: '250', stockQuantity: 10 })).variants[0].id; const p = phone();
    const miss = await admin.get(`/admin/orders/customer-lookup?phone=${p}`).expect(200);
    expect(miss.body).toEqual({ phone: p, customer: null });

    const first = (await create(body(v, stn, { phone: p, name: 'New Caller', discount: '50' })).expect(201)).body;
    expect(first).toMatchObject({ status: 'PENDING', grandTotal: '545.00' }); // 2 x 250 - 50 + 95
    const o = await order(first.id);
    expect(o).toMatchObject({ status: 'PENDING', paymentMethod: 'cod', paymentStatus: 'UNPAID', phone: p, source: 'PHONE', subtotal: expect.anything(), invoiceNumber: null });
    expect([o.subtotal.toFixed(2), o.discountTotal.toFixed(2), o.shippingTotal.toFixed(2), o.grandTotal.toFixed(2)]).toEqual(['500.00', '50.00', '95.00', '545.00']);
    expect(o.addresses.map((a) => [a.type, a.fullName, a.line1, a.policeStationId]).sort()).toEqual([['BILLING', 'New Caller', 'House 5, Road 3', stn.id], ['SHIPPING', 'New Caller', 'House 5, Road 3', stn.id]]);
    expect(o.payments).toHaveLength(1);

    const found = (await admin.get(`/admin/orders/customer-lookup?phone=${p}`).expect(200)).body.customer;
    expect(found).toMatchObject({ id: o.userId, name: 'New Caller', ordersCount: 1 });
    expect(found.addresses).toHaveLength(1);
    expect(found.addresses[0]).toMatchObject({ line1: 'House 5, Road 3', policeStationId: stn.id, policeStation: { name: stn.name } });

    // The same phone again, in another format and with the same address: same Customer, same single saved address.
    const second = (await create(body(v, stn, { phone: `+88${p}`, name: 'Someone Else' })).expect(201)).body;
    expect((await order(second.id)).userId).toBe(o.userId);
    expect(await t.db.user.count({ where: { phone: p } })).toBe(1);
    const again = (await admin.get(`/admin/orders/customer-lookup?phone=${p}`).expect(200)).body.customer;
    expect([again.ordersCount, again.addresses.length]).toEqual([2, 1]);
    // A different street adds a second address.
    await create(body(v, stn, { phone: p, line1: 'Flat 9, Lane 1' })).expect(201);
    expect((await admin.get(`/admin/orders/customer-lookup?phone=${p}`).expect(200)).body.customer.addresses).toHaveLength(2);
  });

  it('takes no stock but counts the sale, and the order shows up Pending with its source and creator', async () => {
    const stn = await station(); const prod = await make({}, { stockQuantity: 10 }); const v = prod.variants[0].id; const p = phone();
    const res = (await create(body(v, stn, { phone: p, source: 'FACEBOOK' })).expect(201)).body;
    expect(await onHand(v)).toBe(10);
    expect(await t.db.stockMovement.count({ where: { referenceId: res.id } })).toBe(0);
    expect((await t.db.product.findUniqueOrThrow({ where: { id: prod.id } })).salesCount).toBe(2);

    const list = (await admin.get(`/admin/orders?status=PENDING&q=${p}`).expect(200)).body.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: res.id, orderNumber: res.orderNumber, status: 'PENDING', source: 'FACEBOOK', createdById: await adminId(), customerName: 'Phone Buyer' });
    const detail = (await admin.get(`/admin/orders/${res.id}`).expect(200)).body;
    expect(detail).toMatchObject({ source: 'FACEBOOK', createdBy: { id: await adminId() } });
    expect(await t.db.orderStatusHistory.count({ where: { orderId: res.id, toStatus: 'PENDING', actorId: await adminId() } })).toBe(1);
    expect(await t.db.auditLog.findFirst({ where: { action: 'order.create', entityId: res.id } })).not.toBeNull();
    // An order placed at checkout says WEBSITE and has no creator.
    const shopper = t.client(); await shopper.post('/cart/items').send({ variantId: v, quantity: 1 }).expect(201);
    await shopper.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200);
    const web = (await shopper.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true }).expect(201)).body;
    expect(await t.db.order.findUniqueOrThrow({ where: { number: Number(web.orderNumber.slice(3)) } })).toMatchObject({ source: 'WEBSITE', createdById: null });
  });

  it('prefills the delivery charge from the Police station (its own charge over its Zone) and lets staff override it', async () => {
    const stn = await station('95'); const v = (await make({}, { regularPrice: '100' })).variants[0].id;
    const charge = async (subtotal = '0') => (await admin.get(`/admin/orders/delivery-charge?policeStationId=${stn.id}&subtotal=${subtotal}`).expect(200)).body.deliveryCharge;
    expect(await charge()).toBe('95.00');
    await admin.patch(`/admin/locations/stations/${stn.id}`).send({ chargeOverride: '40' }).expect(200);
    expect(await charge()).toBe('40.00');
    const rule = (await create(body(v, stn)).expect(201)).body;
    expect((await order(rule.id)).shippingTotal.toFixed(2)).toBe('40.00');
    expect(rule.grandTotal).toBe('240.00');
    const free = (await create(body(v, stn, { deliveryCharge: '0' })).expect(201)).body;
    expect(free.grandTotal).toBe('200.00');
    const custom = (await create(body(v, stn, { deliveryCharge: '12.50' })).expect(201)).body;
    expect(custom.grandTotal).toBe('212.50');
    await admin.get('/admin/orders/delivery-charge?policeStationId=missing').expect(400);
  });

  it('finds variants by SKU or name with their price and stock', async () => {
    const prod = await make({ name: uniq('Findable ') }, { regularPrice: '300', salePrice: '240', stockQuantity: 7 });
    const sku = prod.variants[0].sku;
    const found = (await admin.get(`/admin/orders/variants?q=${encodeURIComponent(sku.toLowerCase())}`).expect(200)).body;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: prod.variants[0].id, sku, price: '240.00', regularPrice: '300.00', onHand: 7, trackInventory: true, allowBackorder: false });
    expect((await admin.get(`/admin/orders/variants?q=${encodeURIComponent(prod.name)}`).expect(200)).body.map((x: { id: string }) => x.id)).toContain(prod.variants[0].id);
    expect((await admin.get('/admin/orders/variants?q=zzz-no-such-thing').expect(200)).body).toEqual([]);
  });

  it('Save and confirm runs Confirm: stock is taken, the invoice number is set, and the creator gets the Target credit', async () => {
    const stn = await station(); const v = (await make({}, { stockQuantity: 10 })).variants[0].id;
    const res = (await create(body(v, stn, { confirm: true })).expect(201)).body;
    expect(res.status).toBe('CONFIRMED'); expect(res.invoiceNumber).toBeGreaterThan(0);
    const o = await order(res.id);
    expect(o).toMatchObject({ status: 'CONFIRMED', targetCreditId: await adminId(), createdById: await adminId() });
    expect(o.confirmedAt).not.toBeNull(); expect(o.deliveryDate).not.toBeNull();
    expect(await onHand(v)).toBe(8);
    expect(o.items[0].batchId).not.toBeNull();
    expect(await t.db.orderStatusHistory.count({ where: { orderId: o.id, toStatus: 'CONFIRMED' } })).toBe(1);
    expect(await t.db.auditLog.count({ where: { entityId: o.id, action: { in: ['order.create', 'order.confirm'] } } })).toBe(2);
  });

  it('Save and confirm with short stock keeps the order saved as Pending and lists the short lines', async () => {
    const stn = await station(); const p = phone(); const ok = (await make({}, { stockQuantity: 10 })).variants[0].id; const low = await make({ name: uniq('Low ') }, { stockQuantity: 1 });
    const b = body(ok, stn, { phone: p, confirm: true, items: [{ variantId: ok, quantity: 1 }, { variantId: low.variants[0].id, quantity: 3 }] });
    const res = await create(b).expect(409);
    expect(res.body.saved).toMatchObject({ id: expect.any(String), orderNumber: expect.stringMatching(/^RP-\d+$/) });
    expect(res.body.message).toContain(res.body.saved.orderNumber);
    expect(res.body.short).toHaveLength(1);
    expect(res.body.short[0]).toMatchObject({ variantId: low.variants[0].id, needed: 3, available: 1 });
    expect(res.body.errors[0].message).toContain(low.name);
    const o = await order(res.body.saved.id);
    expect(o).toMatchObject({ status: 'PENDING', invoiceNumber: null, source: 'PHONE', createdById: await adminId() });
    expect(await onHand(ok)).toBe(10); expect(await onHand(low.variants[0].id)).toBe(1);
    expect(await t.db.order.count({ where: { phone: p } })).toBe(1);
    // Saving without confirming is fine for the same short order.
    expect((await create({ ...b, phone: phone(), confirm: false }).expect(201)).body.status).toBe('PENDING');
  });

  it('rejects bad input: phone, station, items, discount, and charge', async () => {
    const stn = await station(); const v = (await make({}, { regularPrice: '100' })).variants[0].id; const dead = await make({ status: 'DRAFT' });
    await create(body(v, stn, { phone: '12345' })).expect(400);
    await admin.get('/admin/orders/customer-lookup?phone=12345').expect(400);
    await create(body(v, stn, { name: '' })).expect(400);
    await create(body(v, stn, { line1: '' })).expect(400);
    await create(body(v, stn, { source: 'WEBSITE' })).expect(400);
    await create(body(v, stn, { items: [] })).expect(400);
    await create(body(v, stn, { items: [{ variantId: v, quantity: 0 }] })).expect(400);
    await create(body(v, stn, { items: [{ variantId: 'missing', quantity: 1 }] })).expect(400);
    await create(body(v, stn, { items: [{ variantId: dead.variants[0].id, quantity: 1 }] })).expect(400);
    await create(body(v, stn, { policeStationId: 'missing' })).expect(400);
    await create(body(v, stn, { discount: '500' })).expect(400); // more than the 200 items total
    await create(body(v, stn, { deliveryCharge: '-1' })).expect(400);
    await admin.patch(`/admin/locations/stations/${stn.id}`).send({ isActive: false }).expect(200);
    await create(body(v, stn)).expect(400);
    // Repeated lines for one variant are added together.
    const stn2 = await station();
    const sum = (await create(body(v, stn2, { items: [{ variantId: v, quantity: 1 }, { variantId: v, quantity: 2 }] })).expect(201)).body;
    expect((await order(sum.id)).items.map((i) => i.quantity)).toEqual([3]);
  });

  it('needs Create orders for every manual route, and Confirm orders as well to save and confirm', async () => {
    const stn = await station(); const v = (await make({}, { stockQuantity: 10 })).variants[0].id; const p = phone();
    const viewer = await staff([P.ORDER_VIEW]);
    await viewer.c.get(`/admin/orders/customer-lookup?phone=${p}`).expect(403);
    await viewer.c.get('/admin/orders/variants?q=a').expect(403);
    await viewer.c.get(`/admin/orders/delivery-charge?policeStationId=${stn.id}`).expect(403);
    await create(body(v, stn, { phone: p }), viewer.c).expect(403);
    await t.client().get(`/admin/orders/customer-lookup?phone=${p}`).expect(401);
    expect(await t.db.order.count({ where: { phone: p } })).toBe(0);

    const desk = await staff([P.ORDER_VIEW, P.ORDER_CREATE]);
    await desk.c.get(`/admin/orders/customer-lookup?phone=${p}`).expect(200);
    await desk.c.get('/admin/orders/variants').expect(200);
    await create(body(v, stn, { phone: p, confirm: true }), desk.c).expect(403);
    expect(await t.db.order.count({ where: { phone: p } })).toBe(0);
    expect(await t.db.user.count({ where: { phone: p } })).toBe(0);
    const saved = (await create(body(v, stn, { phone: p }), desk.c).expect(201)).body;
    expect(await order(saved.id)).toMatchObject({ createdById: desk.id, status: 'PENDING' });

    // Whoever confirms later, the Target credit goes to the one who took the order.
    await admin.post(`/admin/orders/${saved.id}/confirm`).send({}).expect(200);
    expect(await order(saved.id)).toMatchObject({ status: 'CONFIRMED', targetCreditId: desk.id });

    const closer = await staff([P.ORDER_CREATE, P.ORDER_CONFIRM]);
    const both = (await create(body(v, stn, { confirm: true }), closer.c).expect(201)).body;
    expect(await order(both.id)).toMatchObject({ status: 'CONFIRMED', targetCreditId: closer.id });
  });
});

describe('One customer with several numbers', () => {
  it('links an unregistered number to the customer staff pick, and later orders on it find them', async () => {
    const stn = await station(); const v = (await make()).variants[0].id;
    const main = phone(); const other = phone();
    const first = (await create(body(v, stn, { phone: main, name: 'Rahima Khatun' })).expect(201)).body;
    const owner = (await order(first.id)).userId!;
    expect((await admin.get(`/admin/orders/customer-lookup?phone=${other}`).expect(200)).body.customer).toBeNull();
    const found = (await admin.get(`/admin/orders/customer-search?q=${main.slice(-6)}`).expect(200)).body as { id: string }[];
    expect(found.map((c) => c.id)).toContain(owner);

    const linked = (await create(body(v, stn, { phone: other, name: 'Rahima', customerId: owner })).expect(201)).body;
    expect(await order(linked.id)).toMatchObject({ userId: owner, phone: other });
    const look = (await admin.get(`/admin/orders/customer-lookup?phone=${other}`).expect(200)).body;
    expect(look).toMatchObject({ linked: true, customer: { id: owner, phone: main, extraPhones: [{ phoneKey: other }] } });
    // Next time nobody picks anyone: the number already leads to her.
    const again = (await create(body(v, stn, { phone: other })).expect(201)).body;
    expect((await order(again.id)).userId).toBe(owner);
    expect((await admin.get(`/admin/customers/${owner}`).expect(200)).body).toMatchObject({ ordersCount: 3, extraPhones: [{ phoneKey: other }] });
    expect((await admin.get(`/admin/customers?q=${other}`).expect(200)).body.items.map((c: { id: string }) => c.id)).toContain(owner);
  });

  it('never joins two customers: a number someone else has is refused', async () => {
    const stn = await station(); const v = (await make()).variants[0].id;
    const a = (await create(body(v, stn)).expect(201)).body; const b = (await create(body(v, stn)).expect(201)).body;
    const [oa, ob] = [await order(a.id), await order(b.id)];
    await create(body(v, stn, { phone: ob.phone, customerId: oa.userId })).expect(409);
    await admin.post(`/admin/customers/${oa.userId}/phones`).send({ phone: ob.phone }).expect(409);
    // Their own main number is no "other" number: the order just goes to them.
    expect((await order((await create(body(v, stn, { phone: oa.phone, customerId: oa.userId })).expect(201)).body.id)).userId).toBe(oa.userId);
  });

  it('adds and removes numbers from the customer page, and a main number cannot be taken by another customer', async () => {
    const stn = await station(); const v = (await make()).variants[0].id;
    const a = await order((await create(body(v, stn)).expect(201)).body.id); const b = await order((await create(body(v, stn)).expect(201)).body.id);
    const extra = phone();
    const list = (await admin.post(`/admin/customers/${a.userId}/phones`).send({ phone: `+88${extra}` }).expect(201)).body as { id: string; phoneKey: string }[];
    expect(list).toEqual([{ id: expect.any(String), phoneKey: extra }]);
    await admin.patch(`/admin/customers/${b.userId}`).send({ phone: extra }).expect(409);
    // Making it her main number takes it off the other-numbers list.
    await admin.patch(`/admin/customers/${a.userId}`).send({ phone: extra }).expect(200);
    expect((await admin.get(`/admin/customers/${a.userId}`).expect(200)).body).toMatchObject({ phone: extra, extraPhones: [] });
    const again = (await admin.post(`/admin/customers/${a.userId}/phones`).send({ phone: a.phone }).expect(201)).body as { id: string }[];
    await admin.delete(`/admin/customers/${a.userId}/phones/${again[0]!.id}`).expect(204);
    await admin.delete(`/admin/customers/${b.userId}/phones/${again[0]!.id}`).expect(404);
  });
});
