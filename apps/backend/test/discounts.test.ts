import { randomInt } from 'node:crypto';
import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { pickDiscount } from '../src/modules/cart/discount.js';
import { boot, dhakaStationId, address, productBody, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
// Discounts are global: every test removes its own so the other files' totals stay untouched.
const clean = () => t.db.orderDiscount.deleteMany({ where: { name: { startsWith: 'T36 ' } } });
afterEach(clean);
afterAll(async () => { await clean(); await t.app.close(); });

const make = async (price = '1000') => (await admin.post('/admin/products').send(productBody({}, { regularPrice: price, stockQuantity: 50 })).expect(201)).body;
const rule = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/discounts').send({ name: uniq('T36 '), minSubtotal: '0', type: 'FIXED', value: '10', ...o }).expect(201)).body as { id: string; name: string };
/** A cart of `qty` of a 1000 product, delivering to `district`. */
const cart = async (qty = 1, district = 'Dhaka', price = '1000') => {
  const p = await make(price); const c = t.client();
  await c.post('/cart/items').send({ variantId: p.variants[0].id, quantity: qty }).expect(201);
  await c.put('/cart/shipping').send({ district }).expect(200);
  return { c, p };
};
const read = async (c: TestClient) => (await c.get('/cart').expect(200)).body;
const place = async (c: TestClient, district = 'Dhaka') => {
  const o = (await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, district, policeStationId: await dhakaStationId(t.db) }, paymentMethod: 'cod', acceptTerms: true }).expect(201)).body;
  return t.db.order.findFirstOrThrow({ where: { number: Number(o.orderNumber.slice(3)) } });
};
const r = (name: string, minSubtotal: string, type: 'PERCENT' | 'FIXED', value: string, maxDiscount: string | null = null) => ({ name, minSubtotal, type, value, maxDiscount });

describe('pickDiscount', () => {
  it('takes the largest amount; a tie goes to the higher minimum, then the name', () => {
    expect(pickDiscount([r('A', '0', 'PERCENT', '5'), r('B', '0', 'FIXED', '80'), r('C', '5000', 'PERCENT', '50')], 100_000)).toEqual({ name: 'B', amountMinor: 8000 });
    expect(pickDiscount([r('Z', '0', 'FIXED', '50'), r('Y', '500', 'FIXED', '50')], 100_000)?.name).toBe('Y');
    expect(pickDiscount([r('B', '500', 'FIXED', '50'), r('A', '500', 'FIXED', '50')], 100_000)?.name).toBe('A');
  });
  it('applies at exactly the minimum and not below it', () => {
    expect(pickDiscount([r('A', '1000', 'FIXED', '50')], 100_000)).toEqual({ name: 'A', amountMinor: 5000 });
    expect(pickDiscount([r('A', '1000', 'FIXED', '50')], 99_999)).toBeNull();
    expect(pickDiscount([], 100_000)).toBeNull();
  });
  it('caps a percentage at its maximum and a fixed amount at the items total', () => {
    expect(pickDiscount([r('P', '0', 'PERCENT', '50', '120')], 100_000)?.amountMinor).toBe(12_000);
    expect(pickDiscount([r('P', '0', 'PERCENT', '50', '900')], 100_000)?.amountMinor).toBe(50_000);
    expect(pickDiscount([r('F', '0', 'FIXED', '5000', '120')], 100_000)?.amountMinor).toBe(100_000);
  });
});

describe('automatic Discounts in the cart and at checkout', () => {
  it('picks the best active rule for the items total and shows it next to the coupon', async () => {
    const small = await rule({ name: uniq('T36 A '), type: 'PERCENT', value: '5' }); const best = await rule({ name: uniq('T36 B '), value: '80' }); const big = await rule({ name: uniq('T36 C '), minSubtotal: '3000', type: 'PERCENT', value: '20' });
    const one = await cart(1); const a = await read(one.c);
    expect([a.discount, a.coupon, a.discountTotal, a.shippingTotal, a.grandTotal]).toEqual([{ name: best.name, amount: '80.00' }, null, '80.00', '70.00', '990.00']);
    const three = await cart(3); expect((await read(three.c)).discount).toEqual({ name: big.name, amount: '600.00' });
    await admin.put(`/admin/discounts/${best.id}`).send({ name: best.name, minSubtotal: '0', type: 'FIXED', value: '80', isActive: false }).expect(200);
    expect((await read(one.c)).discount).toEqual({ name: small.name, amount: '50.00' });
  });
  it('applies at exactly the minimum, not below it, and not when inactive', async () => {
    const d = await rule({ minSubtotal: '1000', value: '100' });
    expect((await read((await cart(1)).c)).discount).toMatchObject({ amount: '100.00' });
    const below = await read((await cart(1, 'Dhaka', '999')).c); expect([below.discount, below.discountTotal, below.grandTotal]).toEqual([null, '0.00', '1069.00']);
    await admin.put(`/admin/discounts/${d.id}`).send({ name: d.name, minSubtotal: '1000', type: 'FIXED', value: '100', isActive: false }).expect(200);
    expect((await read((await cart(1)).c)).discount).toBeNull();
  });
  it('caps a percentage at its maximum and a fixed amount at the items total', async () => {
    const pct = await rule({ type: 'PERCENT', value: '50', maxDiscount: '120' });
    expect((await read((await cart(1)).c)).discount).toEqual({ name: pct.name, amount: '120.00' });
    await clean(); const fixed = await rule({ value: '5000' }); const full = await read((await cart(1)).c);
    expect([full.discount, full.discountTotal, full.grandTotal]).toEqual([{ name: fixed.name, amount: '1000.00' }, '1000.00', '70.00']);
  });
  it('stacks with a coupon, which never takes more than the items total leaves', async () => {
    await rule({ type: 'PERCENT', value: '10' }); const code = uniq('T36C').toUpperCase(); await admin.post('/admin/coupons').send({ code, type: 'FIXED', value: '500' }).expect(201);
    const { c } = await cart(1); const both = (await c.post('/cart/coupon').send({ code }).expect(200)).body;
    expect([both.discount.amount, both.coupon.discount, both.discountTotal, both.grandTotal]).toEqual(['100.00', '500.00', '600.00', '470.00']);
    await clean(); await rule({ value: '800' }); const capped = await read(c);
    expect([capped.discount.amount, capped.coupon.discount, capped.discountTotal, capped.grandTotal]).toEqual(['800.00', '200.00', '1000.00', '70.00']);
  });
  it('prices delivery on the total after the Discount', async () => {
    const { c } = await cart(2, 'Sylhet'); expect((await read(c)).shippingTotal).toBe('0.00'); // 2000: free delivery
    await rule({ value: '500' }); const after = await read(c); expect([after.discountTotal, after.shippingTotal, after.grandTotal]).toEqual(['500.00', '130.00', '1630.00']);
  });
  it('stores the Discount on the order, with discountTotal holding it plus the coupon, and the coupon use only its share', async () => {
    const d = await rule({ value: '800' }); const code = uniq('T36C').toUpperCase(); await admin.post('/admin/coupons').send({ code, type: 'FIXED', value: '500' }).expect(201);
    const { c } = await cart(1); await c.post('/cart/coupon').send({ code }).expect(200);
    const o = await place(c);
    expect([o.autoDiscountName, o.autoDiscountTotal?.toFixed(2), o.discountTotal.toFixed(2), o.couponCode, o.subtotal.toFixed(2), o.grandTotal.toFixed(2)]).toEqual([d.name, '800.00', '1000.00', code, '1000.00', '70.00']);
    expect((await t.db.couponUsage.findFirstOrThrow({ where: { orderId: o.id } })).discount.toFixed(2)).toBe('200.00');
    const seen = (await admin.get(`/admin/orders/${o.id}`).expect(200)).body; expect([seen.autoDiscountName, Number(seen.autoDiscountTotal)]).toEqual([d.name, 800]);
  });
  it('an order below every minimum stores no Discount', async () => {
    await rule({ minSubtotal: '5000' }); const o = await place((await cart(1)).c);
    expect([o.autoDiscountName, o.autoDiscountTotal, o.discountTotal.toFixed(2)]).toEqual([null, null, '0.00']);
  });
  it('Confirm keeps the Discount, and a lower staff discount shrinks it so the coupon share stays whole', async () => {
    const d = await rule({ value: '80' });
    const keep = await place((await cart(1)).c);
    await admin.post(`/admin/orders/${keep.id}/confirm`).send({}).expect(200);
    expect(await t.db.order.findUniqueOrThrow({ where: { id: keep.id } })).toMatchObject({ autoDiscountName: d.name, discountTotal: expect.anything() });
    const cut = await place((await cart(1)).c); await admin.post(`/admin/orders/${cut.id}/confirm`).send({ discount: '30' }).expect(200);
    const after = await t.db.order.findUniqueOrThrow({ where: { id: cut.id } }); expect([after.autoDiscountName, after.autoDiscountTotal?.toFixed(2), after.discountTotal.toFixed(2)]).toEqual([d.name, '30.00', '30.00']);
    const none = await place((await cart(1)).c); await admin.post(`/admin/orders/${none.id}/confirm`).send({ discount: '0' }).expect(200);
    const gone = await t.db.order.findUniqueOrThrow({ where: { id: none.id } }); expect([gone.autoDiscountName, gone.autoDiscountTotal, gone.discountTotal.toFixed(2)]).toEqual([null, null, '0.00']);
  });
  it('a manual order gets no Discount', async () => {
    await rule({ value: '100' }); const v = (await make()).variants[0].id;
    const res = (await admin.post('/admin/orders/manual').send({ phone: `017${randomInt(10000000, 100000000)}`, name: 'Phone Buyer', policeStationId: await dhakaStationId(t.db), line1: 'House 5, Road 3', items: [{ variantId: v, quantity: 1 }], source: 'PHONE' }).expect(201)).body;
    const o = await t.db.order.findUniqueOrThrow({ where: { id: res.id } });
    expect([o.autoDiscountName, o.autoDiscountTotal, o.discountTotal.toFixed(2), o.grandTotal.toFixed(2)]).toEqual([null, null, '0.00', '1070.00']);
  });
});

describe('Discount admin routes', () => {
  const staff = async (permissions: string[]) => {
    const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
    const email = `${uniq('disc')}@test.local`; await admin.post('/admin/staff').send({ name: 'Desk', email, password: 'Password123', roles: [role.name] }).expect(201);
    const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200); return c;
  };
  it('needs Edit promotions for every route', async () => {
    const d = await rule(); const other = await staff([P.ORDER_VIEW]);
    await other.get('/admin/discounts').expect(403);
    await other.post('/admin/discounts').send({ name: uniq('T36 '), minSubtotal: '0', type: 'FIXED', value: '10' }).expect(403);
    await other.put(`/admin/discounts/${d.id}`).send({ name: d.name, minSubtotal: '0', type: 'FIXED', value: '10' }).expect(403);
    await other.delete(`/admin/discounts/${d.id}`).expect(403);
    const editor = await staff([P.PROMOTION_EDIT]); expect((await editor.get('/admin/discounts').expect(200)).body.some((x: { id: string }) => x.id === d.id)).toBe(true);
  });
  it('audits create, update and delete, and rejects bad input', async () => {
    const d = await rule(); expect(await t.db.auditLog.count({ where: { action: 'discount.create', entityId: d.id } })).toBe(1);
    await admin.put(`/admin/discounts/${d.id}`).send({ name: d.name, minSubtotal: '500', type: 'PERCENT', value: '10', maxDiscount: '200' }).expect(200);
    expect(await t.db.orderDiscount.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ type: 'PERCENT', isActive: true });
    expect(await t.db.auditLog.count({ where: { action: 'discount.update', entityId: d.id } })).toBe(1);
    await admin.delete(`/admin/discounts/${d.id}`).expect(204);
    expect([await t.db.orderDiscount.count({ where: { id: d.id } }), await t.db.auditLog.count({ where: { action: 'discount.delete', entityId: d.id } })]).toEqual([0, 1]);
    const bad = { name: uniq('T36 '), minSubtotal: '0', type: 'PERCENT', value: '10' };
    await admin.post('/admin/discounts').send({ ...bad, value: '101' }).expect(400);
    await admin.post('/admin/discounts').send({ ...bad, value: '0' }).expect(400);
    await admin.post('/admin/discounts').send({ ...bad, name: ' ' }).expect(400);
    await admin.put('/admin/discounts/missing').send(bad).expect(404);
  });
});
