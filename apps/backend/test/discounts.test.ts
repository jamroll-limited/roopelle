import { randomInt } from 'node:crypto';
import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { Prisma } from '../src/generated/prisma/client.js';
import { pickDiscount } from '../src/modules/cart/discount.js';
import { partialTotal } from '../src/modules/orders/outcome.js';
import { boot, checkoutAddress, dhakaStationId, productBody, uniq, type TestClient } from './helpers.js';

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
const checkout = async (c: TestClient) => (await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true }).expect(201)).body;
const view = async (c: TestClient, receipt: { orderNumber: string; accessToken: string }) => (await c.get(`/orders/${receipt.orderNumber}`).query({ token: receipt.accessToken }).expect(200)).body;
const place = async (c: TestClient) => {
  const o = await checkout(c);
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
  it('keeps the last poisha when a large partial delivery gets just under half a poisha of discount', () => {
    const d = (value: string) => new Prisma.Decimal(value);
    const order = {
      paymentStatus: 'UNPAID', subtotal: d('9999999950.01'), discountTotal: d('9998999950.01'), grandTotal: d('1000000'),
      shippingTotal: d('0'), packagingTotal: d('0'), taxTotal: d('0'),
      items: [{ id: 'kept', quantity: 1, lineTotal: d('5000000025.01') }, { id: 'refused', quantity: 1, lineTotal: d('4999999925') }],
    };
    expect(partialTotal(order, new Map([['kept', 1], ['refused', 0]]))).toBe(50_000_001);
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
  it('rounds 1.13% of ৳50 half-up for both the automatic Discount and coupon through checkout', async () => {
    const d = await rule({ type: 'PERCENT', value: '1.13' }); const code = uniq('T36C').toUpperCase();
    await admin.post('/admin/coupons').send({ code, type: 'PERCENT', value: '1.13' }).expect(201);
    const { c } = await cart(1, 'Dhaka', '50');
    const both = (await c.post('/cart/coupon').send({ code }).expect(200)).body;
    expect([both.discount.amount, both.coupon.discount, both.discountTotal, both.grandTotal]).toEqual(['0.57', '0.57', '1.14', '118.86']);
    const receipt = await checkout(c);
    expect(await view(c, receipt)).toMatchObject({ autoDiscountName: d.name, autoDiscountTotal: '0.57', couponCode: code, discountTotal: '1.14', grandTotal: '118.86' });
  });
  it('rounds down just below half a poisha even when the basis-point product exceeds the safe integer range', async () => {
    const d = await rule({ type: 'PERCENT', value: '99.99' });
    const { c } = await cart(1, 'Dhaka', '9999999950.01');
    expect((await read(c)).discount).toEqual({ name: d.name, amount: '9998999950.01' });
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
  it.each([
    { discount: '900', auto: '700', coupon: '200.00', grandTotal: '170' },
    { discount: '100', auto: null, coupon: '100.00', grandTotal: '970' },
    { discount: '0', auto: null, coupon: '0.00', grandTotal: '1070' },
  ])('Confirm cuts the automatic Discount first at ৳$discount and preserves one coupon use', async ({ discount, auto, coupon, grandTotal }) => {
    const d = await rule({ value: '800' }); const code = uniq('T36C').toUpperCase();
    await admin.post('/admin/coupons').send({ code, type: 'FIXED', value: '500', usageLimit: 1 }).expect(201);
    const { c, p } = await cart(); await c.post('/cart/coupon').send({ code }).expect(200);
    const receipt = await checkout(c); const before = await view(c, receipt);
    expect(before).toMatchObject({ autoDiscountTotal: '800', discountTotal: '1000', couponCode: code });
    await admin.post(`/admin/orders/${before.id}/confirm`).send({ discount }).expect(200);
    expect(await view(c, receipt)).toMatchObject({ status: 'CONFIRMED', autoDiscountName: auto ? d.name : null, autoDiscountTotal: auto, discountTotal: discount, couponCode: code, grandTotal });
    expect((await t.db.couponUsage.findUniqueOrThrow({ where: { orderId: before.id } })).discount.toFixed(2)).toBe(coupon);
    await c.post('/cart/items').send({ variantId: p.variants[0].id, quantity: 1 }).expect(201);
    expect((await c.post('/cart/coupon').send({ code }).expect(400)).body.message).toBe('This coupon has reached its usage limit');
    expect((await admin.get('/admin/coupons').expect(200)).body).toContainEqual(expect.objectContaining({ code, usedCount: 1 }));
  });
  it('Confirm keeps, reduces or removes an automatic Discount without a coupon', async () => {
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
    const email = `${uniq('disc')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Desk', email, password: 'Password123', roles: [role.name] }).expect(201);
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
