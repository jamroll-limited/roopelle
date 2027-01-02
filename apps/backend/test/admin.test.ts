import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { address, boot, checkoutAddress, productBody, uniq } from './helpers.js';
let t: Awaited<ReturnType<typeof boot>>; let admin: Awaited<ReturnType<typeof t.admin>>; let seq = 0;
beforeAll(async () => { t = await boot(); admin = await t.admin(); });
afterAll(async () => { await t.app.close(); });
const phone = () => `018${String(Date.now()).slice(-5)}${String(++seq).padStart(3, '0')}`;
const order = async (o: { phone?: string; quantity?: number; price?: string; name?: string; note?: string } = {}) => {
  const p = (await admin.post('/admin/products').send(productBody({}, { regularPrice: o.price ?? '1000', stockQuantity: 50 })).expect(201)).body; const c = t.client(); await c.post('/cart/items').send({ variantId: p.variants[0].id, quantity: o.quantity ?? 1 }).expect(201); await c.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200); const ph = o.phone ?? phone();
  const r = (await c.post('/checkout').send({ phone: ph, shippingAddress: { ...(await checkoutAddress(t.db)), phone: ph, fullName: o.name ?? address.fullName }, paymentMethod: 'cod', acceptTerms: true, customerNote: o.note }).expect(201)).body;
  return t.db.order.findFirstOrThrow({ where: { number: Number(r.orderNumber.slice(3)) } });
};
const to = async (id: string, ...s: string[]) => {
  for (const status of s) {
    if (status === 'REJECTED') await admin.post(`/admin/orders/${id}/reject`).send({ reason: 'Customer unreachable' }).expect(200);
    else if (status === 'HANDED_OVER') await t.handOver(admin, id);
    else await admin.patch(`/admin/orders/${id}/status`).send({ status, notifyCustomer: false }).expect(200);
  }
};
const deliver = (o: Awaited<ReturnType<typeof order>>) => admin.post(`/admin/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: String(o.grandTotal) }).expect(200);
const find = async (q: string) => (await admin.get(`/admin/orders?${q}`).expect(200)).body;

describe('admin orders', () => {
  it('filters by name, phone, status, courier, amount and date; ignores broken values; counts every status', async () => {
    const name = uniq('Nadia'); const a = await order({ name, price: '3333' }); const b = await order({ name }); await to(b.id, 'REJECTED'); await admin.put(`/admin/orders/${a.id}/courier`).send({ carrier: 'Pathao' }).expect(200);
    const ids = async (q: string) => ((await find(`q=${name}&${q}`)).items as { id: string }[]).map((x) => x.id).sort(); const all = [a.id, b.id].sort();
    expect(await ids('')).toEqual(all); expect(await ids('status=REJECTED')).toEqual([b.id]); expect(await ids('status=PENDING')).toEqual([a.id]); expect(await ids('courier=pathao')).toEqual([a.id]); expect(await ids('courier=none')).toEqual([b.id]); expect(await ids('min=3000')).toEqual([a.id]); expect(await ids('max=3000')).toEqual([b.id]); expect(await ids('payment=UNPAID')).toEqual(all);
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' }); expect(await ids(`from=${today}&to=${today}`)).toEqual(all); expect(await ids('to=2020-01-01')).toEqual([]); expect(await ids('from=nonsense&status=NOPE&min=x')).toEqual(all);
    expect((await find(`q=%2B88${a.phone}`)).items[0]).toMatchObject({ id: a.id, customerName: name, courier: 'Pathao', success: null }); const { counts, items } = await find('perPage=1'); const { all: every, awaiting, ...per } = counts; expect(every).toBe(awaiting + Object.values<number>(per).reduce((x, n) => x + n, 0)); expect(Object.keys(per).sort()).toEqual(['CANCELLED', 'CONFIRMED', 'DELIVERED', 'HANDED_OVER', 'PACKED', 'PARTIAL_DELIVERY', 'PENDING', 'REJECTED', 'RETURNED']); expect(JSON.stringify(items)).not.toMatch(/accessTokenHash|userAgent/);
  });
  it('success matches Customers: partial counts as delivered, rejected and unfinished orders never enter the denominator', async () => {
    const ph = phone(); const rejected = await order({ phone: ph });
    await admin.put(`/admin/orders/${rejected.id}/courier`).send({ carrier: 'Steadfast' }).expect(200);
    await to(rejected.id, 'REJECTED');
    const history = async () => (await admin.get(`/admin/orders/${rejected.id}/customer`).expect(200)).body;
    expect(await history()).toMatchObject({ success: null, cancelled: 0, couriers: [{ courier: 'Steadfast', cancelled: 0 }] });
    expect((await find(`q=${ph}`)).items[0].success).toBeNull();
    const delivered = await order({ phone: ph }); const partial = await order({ phone: ph, quantity: 2 }); const returned = await order({ phone: ph });
    const pending = await order({ phone: ph });
    for (const o of [delivered, partial, returned]) {
      await admin.put(`/admin/orders/${o.id}/courier`).send({ carrier: 'Steadfast' }).expect(200);
      await to(o.id, 'CONFIRMED', 'PACKED', 'HANDED_OVER');
    }
    await deliver(delivered);
    const item = (await admin.get(`/admin/orders/${partial.id}`).expect(200)).body.items[0];
    await admin.post(`/admin/orders/${partial.id}/outcome`).send({ outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: [{ itemId: item.id, keptQuantity: 1 }] }).expect(200);
    await admin.post(`/admin/orders/${returned.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(200);
    const success = { total: 3, delivered: 2, rate: 67, last: [false, true, true], trend: 'same' };
    expect((await find(`q=${ph}`)).items[0].success).toEqual(success);
    expect((await admin.get(`/admin/orders/${partial.id}`).expect(200)).body.customer.successRate).toBe(67);
    expect(await history()).toMatchObject({ total: 5, delivered: 2, returned: 1, cancelled: 0, success, couriers: [{ courier: 'Steadfast', total: 4, delivered: 2, returned: 1, cancelled: 0 }] });
    await admin.put(`/admin/orders/${pending.id}/courier`).send({ carrier: 'Steadfast' }).expect(200);
    await to(pending.id, 'CONFIRMED');
    await admin.post(`/admin/orders/${pending.id}/cancel`).send({ reason: 'Out of stock' }).expect(200);
    expect(await history()).toMatchObject({ total: 5, cancelled: 1, success, couriers: [{ courier: 'Steadfast', total: 5, cancelled: 1 }] });
  });
  it('combines division, district and exact customer across tabs and CSV, summing only the visible page including delivery once', async () => {
    const name = uniq('Customer'); const ph = phone();
    const a = await order({ name, phone: ph, price: '1234.56' }); const b = await order({ name, phone: ph, price: '555.55' });
    await order({ name });
    const date = (await admin.post(`/admin/orders/${b.id}/confirm`).send({ deliveryCharge: '37.45' }).expect(200)).body.deliveryDate;
    const station = await t.db.policeStation.findUniqueOrThrow({ where: { id: (await checkoutAddress(t.db)).policeStationId }, include: { district: true } });
    expect((await admin.get(`/admin/orders/customer-options?q=${ph}`).expect(200)).body).toEqual([{ id: a.userId, name, phone: ph }]);
    const q = `customer=${a.userId}&division=${station.district.divisionId}&district=${station.districtId}&station=${station.id}`;
    const p = await find(`${q}&perPage=1`);
    expect(p).toMatchObject({ total: 2, counts: { all: 2, CONFIRMED: 1, PENDING: 1 }, pageTotals: { grandTotal: '593.00', shippingTotal: '37.45' }, items: [{ id: b.id, deliveryDate: date }] });
    const all = await find(q);
    expect(all.pageTotals).toEqual({ grandTotal: a.grandTotal.plus(593).toFixed(2), shippingTotal: a.shippingTotal.plus('37.45').toFixed(2) });
    for (const key of ['division', 'district', 'customer']) {
      const none = new URLSearchParams(q); none.set(key, 'unknown');
      expect(await find(none.toString())).toMatchObject({ total: 0, counts: { all: 0 }, pageTotals: { grandTotal: '0.00', shippingTotal: '0.00' } });
      expect((await admin.get(`/admin/orders/export.csv?${none}`).expect(200)).text.trim().split('\r\n')).toHaveLength(1);
    }
    const csv = (await admin.get(`/admin/orders/export.csv?${q}&status=CONFIRMED`).expect(200)).text.trim().split('\r\n');
    expect(csv).toHaveLength(2); expect(csv[0]).toContain('Delivery date'); expect(csv[1]).toContain(`RP-${b.number}`); expect(csv[1]).toContain(date.slice(0, 10)); expect(csv[1]).toContain('37.45');
  });
  it('courier: assign, change, track, unassign; never on a closed order', async () => {
    const o = await order(); const put = (b: object) => admin.put(`/admin/orders/${o.id}/courier`).send(b); await put({ carrier: 'RedX' }).expect(200); await put({ carrier: 'Pathao', trackingNumber: 'T9' }).expect(200); expect(await t.db.shipment.findMany({ where: { orderId: o.id } })).toMatchObject([{ carrier: 'Pathao', trackingNumber: 'T9', status: 'PENDING' }]);
    await put({ carrier: 'Pathao', trackingUrl: 'javascript:alert(1)' }).expect(400); await put({ carrier: '' }).expect(200); expect(await t.db.shipment.count({ where: { orderId: o.id } })).toBe(0); expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('PENDING');
    await to(o.id, 'REJECTED'); await put({ carrier: 'RedX' }).expect(400); await admin.get('/admin/orders/couriers').expect(200);
  });
  it('another courier never keeps the old tracking; a shipped order keeps its courier; shipping and delivery reach the parcel', async () => {
    const o = await order(); await admin.put(`/admin/orders/${o.id}/courier`).send({ carrier: 'RedX', trackingNumber: 'OLD', trackingUrl: 'https://x.example/OLD' }).expect(200); const s = () => t.db.shipment.findFirstOrThrow({ where: { orderId: o.id } });
    await admin.post('/admin/orders/bulk').send({ ids: [o.id], carrier: 'redx' }).expect(200); expect((await s()).trackingNumber).toBe('OLD'); await admin.post('/admin/orders/bulk').send({ ids: [o.id], carrier: 'Pathao' }).expect(200); expect(await s()).toMatchObject({ carrier: 'Pathao', trackingNumber: null, trackingUrl: null });
    await to(o.id, 'CONFIRMED', 'PACKED', 'HANDED_OVER'); expect((await s()).status).toBe('IN_TRANSIT'); await admin.put(`/admin/orders/${o.id}/courier`).send({ carrier: '' }).expect(400); await deliver(o); expect(await s()).toMatchObject({ status: 'DELIVERED' });
  });
  it('an online order that was never paid does not make a customer look risky', async () => {
    const o = await order(); await t.db.order.update({ where: { id: o.id }, data: { paymentMethod: 'sslcommerz', status: 'CANCELLED' } }); expect((await find(`q=${o.phone}`)).items[0].success).toBeNull();
  });
  it('compares this year with the same part of last year, and splits days at midnight in Dhaka', async () => {
    const sales = async (r: string) => (await admin.get(`/admin/dashboard/sales?range=${r}`).expect(200)).body; const b = await sales('year'); const now = Date.now(); const [early, late] = [await order({ price: '700' }), await order({ price: '800' })]; const d = new Date(now); d.setUTCFullYear(d.getUTCFullYear() - 1);
    await t.db.order.update({ where: { id: early.id }, data: { placedAt: new Date(d.getTime() - 3_600_000) } }); await t.db.order.update({ where: { id: late.id }, data: { placedAt: new Date(d.getTime() + 3_600_000) } }); const a = await sales('year'); expect(Number(a.previousTotal) - Number(b.previousTotal)).toBeCloseTo(Number(early.grandTotal));
    const m = await sales('month'); const at = (p: { date: string; orders: number }[], k: string) => p.find((x) => x.date === k)!.orders; const x = await order(); const day = (t0: number) => new Date(t0).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' }); const key = day(now - 5 * 86_400_000); await t.db.order.update({ where: { id: x.id }, data: { placedAt: new Date(`${key}T00:00:30+06:00`) } }); const m2 = await sales('month'); expect(at(m2.points, key) - at(m.points, key)).toBe(1);
    expect((await find(`q=${x.phone}&from=${key}&to=${key}`)).total).toBe(1); expect((await find(`q=${x.phone}&to=${day(now - 6 * 86_400_000)}`)).total).toBe(0);
  });
  it('bulk changes what it can, reports the rest, and never cancels without a reason', async () => {
    const [a, b] = [await order(), await order()]; await to(b.id, 'REJECTED'); const r = (await admin.post('/admin/orders/bulk').send({ ids: [a.id, b.id, a.id], status: 'CONFIRMED' }).expect(200)).body; expect(r.updated).toBe(1); expect(r.failed).toHaveLength(1); expect(r.failed[0].order).toBe(`RP-${b.number}`);
    expect((await admin.post('/admin/orders/bulk').send({ ids: [a.id], carrier: 'Pathao' }).expect(200)).body.updated).toBe(1); await admin.post('/admin/orders/bulk').send({ ids: [a.id], status: 'NOPE' }).expect(400); await admin.post('/admin/orders/bulk').send({ ids: [a.id] }).expect(400); await admin.post('/admin/orders/bulk').send({ ids: [a.id], status: 'CANCELLED' }).expect(400);
  });
  it('exports the filtered orders, with formulas defused, and records it', async () => {
    const name = uniq('Exp'); await order({ name, note: '=1+1' }); const r = await admin.get(`/admin/orders/export.csv?q=${name}`).expect(200).expect('content-type', /csv/); const lines = r.text.trim().split('\r\n'); expect(lines).toHaveLength(2); expect(lines[1]).toContain(name); expect(lines[1]).toContain("'=1+1"); expect(await t.db.auditLog.count({ where: { action: 'order.export' } })).toBeGreaterThan(0);
  });
});
describe('admin dashboard', () => {
  it('sales and top lists add up from real orders only', async () => {
    const before = (await admin.get('/admin/dashboard/sales?range=month').expect(200)).body; const a = await order({ price: '1500' }); const b = await order({ price: '900' }); await to(b.id, 'REJECTED');
    const m = (await admin.get('/admin/dashboard/sales?range=month')).body; expect(m.points).toHaveLength(30); expect(Number(m.total) - Number(before.total)).toBeCloseTo(Number(a.grandTotal)); const y = (await admin.get('/admin/dashboard/sales?range=year')).body; expect(y.points).toHaveLength(12); expect(y.points.filter((x: { future: boolean }) => x.future).length).toBe(11 - new Date(new Date().toLocaleString('en', { timeZone: 'Asia/Dhaka' })).getMonth());
    const sold = (await admin.get('/admin/dashboard/sales?range=month&basis=delivered').expect(200)).body; const figures = (await admin.get('/admin/dashboard/figures?refresh=1').expect(200)).body;
    expect(sold.points.filter((x: { date: string }) => x.date >= figures.sold.monthFrom).reduce((n: number, x: { revenue: string }) => n + Number(x.revenue), 0)).toBeCloseTo(Number(figures.sold.month)); expect(m.orders).toBe(m.points.reduce((n: number, x: { orders: number }) => n + x.orders, 0));
    expect((await admin.get('/admin/dashboard')).body.recentOrders[0]).toMatchObject({ customerName: expect.any(String), courier: null });
    await admin.get('/admin/dashboard/status?range=today').expect(404); // replaced by /admin/dashboard/figures (ticket 25)
    const brand = (await admin.post('/admin/brands').send({ name: uniq('Top') }).expect(201)).body; const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId: a.id } }); await t.db.product.update({ where: { id: item.productId! }, data: { brandId: brand.id } }); await t.db.orderItem.update({ where: { id: item.id }, data: { lineTotal: '9000000' } });
    expect((await admin.get('/admin/dashboard/top?by=brand&range=today')).body[0]).toMatchObject({ id: brand.id, quantity: 1 }); expect((await admin.get('/admin/dashboard/top?by=product&range=week')).body[0].id).toBe(item.productId); await admin.get('/admin/dashboard/top?by=category').expect(200); await admin.get('/admin/dashboard/top?by=secret').expect(400);
  });
  it('shows each person only what their role may see', async () => {
    const keys = ['dashboard.view', 'product.view', 'product.edit', 'product.delete', 'product.cost', 'catalog.edit', 'adjustment.approve', 'import.run']; await t.db.role.upsert({ where: { name: 'PRODUCT_ONLY' }, update: {}, create: { name: 'PRODUCT_ONLY', permissions: { create: (await t.db.permission.findMany({ where: { key: { in: keys } } })).map((p) => ({ permissionId: p.id })) } } });
    const email = `${uniq('pm')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Prod Man', email, password: 'Password1', roles: ['PRODUCT_ONLY'] }).expect(201); const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password1' }).expect(200);
    const o = (await c.get('/admin/overview').expect(200)).body; expect([o.customers.top, o.todo.requests, o.todo.reviews]).toEqual([null, null, null]); expect(o.todo).not.toHaveProperty('pendingOrders'); expect(o.todo.lowStock).toBeTypeOf('number'); expect(o.payments).toBeNull(); await c.get('/admin/dashboard').expect(403); await c.get('/admin/dashboard/sales').expect(403); await c.get('/admin/dashboard/top?by=product').expect(403); await t.db.role.upsert({ where: { name: 'ORDER_VIEWER' }, update: {}, create: { name: 'ORDER_VIEWER', permissions: { create: (await t.db.permission.findMany({ where: { key: { in: ['dashboard.view', 'order.view'] } } })).map((p) => ({ permissionId: p.id })) } } }); const sup = `${uniq('cs')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Sup Port', email: sup, password: 'Password1', roles: ['ORDER_VIEWER'] }).expect(201); const c2 = t.client(); await c2.post('/auth/login').send({ email: sup, password: 'Password1' }).expect(200); await c2.get('/admin/orders').expect(200); for (const p of ['/admin/orders/export.csv', '/admin/dashboard/sales']) await c2.get(p).expect(403); await c2.put('/admin/orders/x/courier').send({ carrier: 'A' }).expect(403); await c2.post('/admin/orders/bulk').send({ ids: ['x'], carrier: 'A' }).expect(403);
    for (const p of ['/admin/orders', '/admin/orders/export.csv', '/admin/orders/couriers', '/admin/orders/x/customer']) await c.get(p).expect(403); await c.post('/admin/orders/bulk').send({ ids: ['x'], status: 'CONFIRMED' }).expect(403); await t.client().get('/admin/overview').expect(401);
  });
});
