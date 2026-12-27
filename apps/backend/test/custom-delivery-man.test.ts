import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { boot, checkoutAddress, productBody, uniq } from './helpers.js';

const t = await boot();
const admin = await t.admin();
const password = 'Password123';
const partnerIds: string[] = [];

afterAll(async () => {
  await t.db.deliveryPartner.deleteMany({ where: { id: { in: partnerIds } } });
  await t.app.close();
});

const variantId = (async () =>
  (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 200 })).expect(201)).body.variants[0].id as string)();

const placeOrder = async (qty = 1) => {
  const c = t.client();
  await c.post('/cart/items').send({ variantId: await variantId, quantity: qty }).expect(201);
  await c.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200);
  const res = await c
    .post('/checkout')
    .send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true })
    .expect(201);
  return t.db.order.findUniqueOrThrow({ where: { number: Number(res.body.orderNumber.slice(3)) }, include: { items: true } });
};

const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CDM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('cdm')}@test.local`;
  await admin.post('/admin/staff').send({ name: 'CDM Tester', phone: '01700000000', joiningDate: '2024-01-01', email, password, roles: [role.name] }).expect(201);
  const c = t.client();
  await c.post('/auth/login').send({ email, password }).expect(200);
  return c;
};

describe('Custom delivery man assignment and direct delivery flow', () => {
  it('assigns an existing active Delivery partner or a custom delivery man across Pending, Confirmed and Packed, logs changes, and supports clearing', async () => {
    const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'COURIER', name: uniq('Express '), phone: '01812345678', courierCode: uniq('EXP') }).expect(201)).body;
    partnerIds.push(partner.id);
    const inactive = (await admin.post('/admin/delivery-partners').send({ kind: 'COURIER', name: uniq('Inactive '), courierCode: uniq('INA'), isActive: false }).expect(201)).body;
    partnerIds.push(inactive.id);

    const list = (await admin.get('/admin/orders/delivery-partners').expect(200)).body as { id: string; name: string; phone: string | null }[];
    expect(list).toContainEqual(expect.objectContaining({ id: partner.id, name: partner.name, phone: '01812345678' }));
    expect(list).not.toContainEqual(expect.objectContaining({ id: inactive.id }));

    const o = await placeOrder();

    // Reject inactive partner and phone-without-name.
    await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ partnerId: inactive.id }).expect(400);
    await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ phone: '01711112222' }).expect(400);

    // Assign existing partner while Pending (no SMS).
    const r1 = (await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ partnerId: partner.id, note: 'Call before arrival' }).expect(200)).body;
    expect(r1.deliveryMan).toEqual({
      partnerId: partner.id,
      partner: { id: partner.id, name: partner.name, kind: 'COURIER' },
      name: partner.name,
      phone: '01812345678',
      note: 'Call before arrival',
      status: 'ASSIGNED',
      custom: false,
    });
    expect(await t.db.smsLog.count({ where: { orderId: o.id, purpose: 'ORDER_DELIVERY_ASSIGNED' } })).toBe(0);

    // Confirm and switch to custom delivery man with SMS enabled.
    await admin.post(`/admin/orders/${o.id}/confirm`).send({}).expect(200);
    const r2 = (await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ name: 'Rahim Rider', phone: '+8801799887766', note: 'Bike delivery', notifyCustomer: true }).expect(200)).body;
    expect(r2.deliveryMan).toEqual({
      partnerId: null,
      partner: null,
      name: 'Rahim Rider',
      phone: '01799887766',
      note: 'Bike delivery',
      status: 'ASSIGNED',
      custom: true,
    });

    const assignSms = await t.db.smsLog.findMany({ where: { orderId: o.id, purpose: 'ORDER_DELIVERY_ASSIGNED' } });
    expect(assignSms).toHaveLength(1);
    expect(assignSms[0].message).toContain('Rahim Rider');
    expect(assignSms[0].message).toContain('01799887766');

    // Packing list and print label include the custom delivery man name and phone.
    const packing = (await admin.get('/admin/packing').expect(200)).body;
    const packedRow = packing.groups.flatMap((g: { stations: { orders: { id: string; deliveryMan: unknown }[] }[] }) => g.stations.flatMap((s) => s.orders)).find((x: { id: string }) => x.id === o.id);
    expect(packedRow?.deliveryMan).toEqual({ name: 'Rahim Rider', phone: '01799887766', partnerId: null, custom: true });

    const printed = (await admin.post('/admin/orders/print').send({ ids: [o.id] }).expect(200)).body.results[0];
    expect(printed).toMatchObject({ ok: true, action: 'packed', order: { deliveryMan: { name: 'Rahim Rider', phone: '01799887766', custom: true } } });

    // Clear assignment while Packed, then re-assign.
    const cleared = (await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ partnerId: null, name: null }).expect(200)).body;
    expect(cleared.deliveryMan).toBeNull();

    await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ name: 'Karim Bhai', phone: '01911223344' }).expect(200);
    const detail = (await admin.get(`/admin/orders/${o.id}`).expect(200)).body;
    expect(detail.deliveryMan).toMatchObject({ name: 'Karim Bhai', phone: '01911223344', custom: true });
    expect(detail.logs.filter((l: { field: string }) => l.field === 'deliveryMan').length).toBeGreaterThanOrEqual(4);
  });

  it('hands over a Packed order directly to its assigned delivery man with optional SMS, then records Delivered / Partial / Returned without Partner ledger errors', async () => {
    const o = await placeOrder(2);

    // Cannot direct-handover before Packed or without an assigned delivery man.
    await admin.post(`/admin/orders/${o.id}/hand-over`).send({}).expect(400);
    await admin.post(`/admin/orders/${o.id}/confirm`).send({}).expect(200);
    await admin.post('/admin/orders/print').send({ ids: [o.id] }).expect(200);
    await admin.post(`/admin/orders/${o.id}/hand-over`).send({}).expect(400);

    // Assign custom delivery man and hand over directly with SMS notification.
    await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ name: 'Salam Delivery', phone: '01611223344' }).expect(200);
    const ho = (await admin.post(`/admin/orders/${o.id}/hand-over`).send({ note: 'Sent from front desk', notifyCustomer: true }).expect(200)).body;
    expect(ho).toMatchObject({ id: o.id, status: 'HANDED_OVER', deliveryMan: { name: 'Salam Delivery', phone: '01611223344', custom: true } });

    // Once Handed over, delivery man assignment can no longer be edited.
    await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ name: 'Someone Else' }).expect(400);

    // Handed-over SMS went out with delivery man name and phone.
    const hoSms = await t.db.smsLog.findMany({ where: { orderId: o.id, purpose: 'ORDER_HANDED_OVER' } });
    expect(hoSms).toHaveLength(1);
    expect(hoSms[0].message).toContain('Salam Delivery');
    expect(hoSms[0].message).toContain('01611223344');

    // Record Partial delivery directly via admin outcome endpoint, then Manager changes to Delivered.
    const partial = (await admin.post(`/admin/orders/${o.id}/outcome`).send({ outcome: 'PARTIAL_DELIVERY', lines: [{ itemId: o.items[0].id, keptQuantity: 1 }], cashCollected: '1000', note: 'Customer kept 1' }).expect(200)).body;
    expect(partial.status).toBe('PARTIAL_DELIVERY');

    const fresh = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(fresh.status).toBe('PARTIAL_DELIVERY');
    expect(fresh.paymentStatus).toBe('PAID');
    // Direct custom delivery man handover does not post Partner ledger entries.
    expect(await t.db.partnerLedgerEntry.count({ where: { orderId: o.id } })).toBe(0);

    const changed = (await admin.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'RETURNED', cashCollected: '0', note: 'Returned next day' }).expect(200)).body;
    expect(changed.status).toBe('RETURNED');
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).customDeliveryStatus).toBe('RETURNED');
  });

  it('tracks custom delivery status updates (auto-packing & handing over from Confirmed) and supports direct Pathao send + resync from Order Detail', async () => {
    const o = await placeOrder();
    await admin.post(`/admin/orders/${o.id}/confirm`).send({}).expect(200);
    await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ name: 'Jamil Rider', phone: '01766554433' }).expect(200);

    // Moving a Confirmed order to PICKED_UP auto-packs and transitions to HANDED_OVER.
    const picked = (await admin.patch(`/admin/orders/${o.id}/delivery-status`).send({ status: 'PICKED_UP', note: 'Collected from shop', notifyCustomer: true }).expect(200)).body;
    expect(picked).toMatchObject({ status: 'HANDED_OVER', deliveryMan: { name: 'Jamil Rider', status: 'PICKED_UP' } });
    expect(await t.db.smsLog.count({ where: { orderId: o.id, purpose: 'ORDER_HANDED_OVER' } })).toBe(1);

    // Updating status while Handed Over to ON_HOLD logs status and optionally sends status SMS.
    const hold = (await admin.patch(`/admin/orders/${o.id}/delivery-status`).send({ status: 'ON_HOLD', note: 'Customer asked for evening', notifyCustomer: true }).expect(200)).body;
    expect(hold).toMatchObject({ status: 'HANDED_OVER', deliveryMan: { status: 'ON_HOLD' } });
    expect(await t.db.smsLog.count({ where: { orderId: o.id, purpose: 'ORDER_DELIVERY_STATUS' } })).toBe(1);

    // Direct Pathao send from Order Detail works on any Confirmed order (even if station is not Pathao) and clears custom delivery man.
    const pOrder = await placeOrder();
    await admin.post(`/admin/pathao/orders/${pOrder.id}/send`).send({}).expect(200).expect((r) => {
      expect(r.body.ok).toBe(false);
      expect(r.body.reason).toContain('Confirm');
    });

    await admin.post(`/admin/orders/${pOrder.id}/confirm`).send({}).expect(200);
    await admin.put(`/admin/orders/${pOrder.id}/delivery-man`).send({ name: 'Temporary Rider' }).expect(200);

    const avail = (await admin.get('/admin/pathao/availability').expect(200)).body;
    expect(avail.driver).toBe('fake');

    const sent = (await admin.post(`/admin/pathao/orders/${pOrder.id}/send`).send({}).expect(200)).body;
    expect(sent).toMatchObject({ ok: true, consignmentId: expect.any(String), trackingUrl: expect.any(String) });

    const afterPathao = (await admin.get(`/admin/orders/${pOrder.id}`).expect(200)).body;
    expect(afterPathao.status).toBe('HANDED_OVER');
    expect(afterPathao.deliveryMan).toBeNull();
    expect(afterPathao.consignment).toMatchObject({ state: 'BOOKED', consignmentId: sent.consignmentId });

    const synced = (await admin.post(`/admin/pathao/orders/${pOrder.id}/resync`).send({}).expect(200)).body;
    expect(synced.consignment).toMatchObject({ state: 'BOOKED', consignmentId: sent.consignmentId });
  });

  it('refuses direct handover when order is already in an open Handover, and enforces permissions', async () => {
    const o = await placeOrder();
    await admin.post(`/admin/orders/${o.id}/confirm`).send({}).expect(200);
    await admin.post('/admin/orders/print').send({ ids: [o.id] }).expect(200);
    await admin.put(`/admin/orders/${o.id}/delivery-man`).send({ name: 'Custom Man', phone: '01755556666' }).expect(200);

    // Create an in-house delivery man and scan the order into an open Handover.
    const email = `${uniq('inhouse')}@test.local`;
    const empId = (await admin.post('/admin/staff').send({ name: 'Inhouse Man', phone: '01722223333', joiningDate: '2024-01-01', email, password, roles: ['DELIVERY_MAN'] }).expect(201)).body.id;
    const p = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('Inhouse '), employeeId: empId, phone: '01722223333' }).expect(201)).body;
    partnerIds.push(p.id);
    const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
    const hoId = (await admin.post('/admin/handovers').send({ partnerId: p.id, deliveryDate: tomorrow }).expect(201)).body.id;
    const { invoiceNumber } = await t.db.order.findUniqueOrThrow({ where: { id: o.id }, select: { invoiceNumber: true } });
    await admin.post(`/admin/handovers/${hoId}/scan`).send({ code: String(invoiceNumber) }).expect(200);

    await admin.post(`/admin/orders/${o.id}/hand-over`).send({}).expect(400);
    expect((await admin.get(`/admin/orders/${o.id}`).expect(200)).body.hasOpenHandover).toBe(true);

    // Viewer without ORDER_EDIT can read delivery partners but cannot assign or direct-handover.
    const viewer = await staff([P.ORDER_VIEW]);
    await viewer.get('/admin/orders/delivery-partners').expect(200);
    await viewer.put(`/admin/orders/${o.id}/delivery-man`).send({ name: 'Blocked' }).expect(403);
    await viewer.post(`/admin/orders/${o.id}/hand-over`).send({}).expect(403);
  });
});
