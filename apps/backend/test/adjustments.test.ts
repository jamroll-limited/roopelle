import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { StockService } from '../src/modules/stock/stock.service.js';
import { boot, productBody, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const stock = t.app.get(StockService);
afterAll(async () => { await t.app.close(); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const password = 'Password123';
const DEFAULT_REASONS = ['Damaged', 'Expired', 'Lost', 'Sample or gift', 'Count correction'];
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('adj')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Adjust Tester', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
/** Store can create; a Manager can also approve and read reports. */
const store = () => staff([P.ADJUSTMENT_CREATE, P.PRODUCT_VIEW]);
const manager = () => staff([P.ADJUSTMENT_CREATE, P.ADJUSTMENT_APPROVE, P.REPORT_VIEW]);

/** A product with one Batch of `quantity` at `unitCost`; the variant also starts with no other stock. */
const stocked = async (quantity: number, unitCost = '12.50') => {
  const p = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 0 })).expect(201)).body;
  const variantId: string = p.variants[0].id;
  const batch = await t.db.$transaction((tx) => stock.receive(tx, { variantId, quantity, kind: 'IMPORT', code: uniq('B-'), unitCost }));
  return { variantId, batchId: batch.id, productId: p.id as string };
};
type Send = { variantId: string; batchId: string; direction?: 'PLUS' | 'MINUS'; quantity?: number; reason?: string; note?: string };
const adjust = (c: TestClient, s: Send, photo = false) => {
  const r = c.post('/admin/adjustments').field('variantId', s.variantId).field('batchId', s.batchId).field('direction', s.direction ?? 'MINUS').field('quantity', String(s.quantity ?? 1)).field('reason', s.reason ?? 'Damaged').field('note', s.note ?? 'Broke in the shelf');
  return photo ? r.attach('image', PNG, 'a.png') : r;
};
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const batchQty = async (batchId: string) => (await t.db.stockBatch.findUniqueOrThrow({ where: { id: batchId } })).quantity;
/** On-hand, the sum of movements and the sum of Batches must agree. */
const same = async (variantId: string, n: number) => {
  const [inv, mv, bt] = await Promise.all([onHand(variantId), t.db.stockMovement.aggregate({ where: { variantId }, _sum: { quantity: true } }), t.db.stockBatch.aggregate({ where: { variantId }, _sum: { quantity: true } })]);
  expect([inv, mv._sum.quantity ?? 0, bt._sum.quantity ?? 0]).toEqual([n, n, n]);
};
const audit = (id: string) => t.db.auditLog.findMany({ where: { entityType: 'Adjustment', entityId: id }, orderBy: { createdAt: 'asc' } });
const setReasons = (value: string[]) => admin.put('/admin/settings/adjustment.reasons').send({ value }).expect(200);

describe('adjustments: applying', () => {
  it('applies a Manager or Admin Adjustment at once, as an ADJUSTMENT movement on the chosen Batch', async () => {
    const s = await stocked(10); const m = await manager();
    const minus = (await adjust(m, { ...s, direction: 'MINUS', quantity: 3, reason: 'Expired', note: 'Past date' }).expect(201)).body;
    expect(minus).toMatchObject({ status: 'APPLIED', quantity: -3, reason: 'Expired', note: 'Past date', photo: null, batchId: s.batchId });
    expect(minus.decidedAt).toBeTruthy();
    expect(await batchQty(s.batchId)).toBe(7); await same(s.variantId, 7);
    const plus = (await adjust(admin, { ...s, direction: 'PLUS', quantity: 5, reason: 'Count correction' }).expect(201)).body;
    expect(plus).toMatchObject({ status: 'APPLIED', quantity: 5 });
    expect(await batchQty(s.batchId)).toBe(12); await same(s.variantId, 12);
    const moves = await t.db.stockMovement.findMany({ where: { variantId: s.variantId, kind: 'ADJUSTMENT' }, orderBy: { seq: 'asc' } });
    expect(moves.map((x) => [x.quantity, x.batchId, x.referenceType, x.referenceId])).toEqual([[-3, s.batchId, 'adjustment', minus.id], [5, s.batchId, 'adjustment', plus.id]]);
    expect(moves[0].note).toContain('Expired');
    const card = (await admin.get(`/admin/inventory/${s.variantId}/stock-card`).expect(200)).body;
    expect(card.movements.filter((x: { kind: string }) => x.kind === 'ADJUSTMENT').map((x: { quantity: number }) => x.quantity)).toEqual([-3, 5]);
    expect(card.onHand).toBe(12);
  });

  it('keeps a Store Adjustment pending, with no stock change, until a Manager approves it', async () => {
    const s = await stocked(10); const st = await store(); const m = await manager();
    const a = (await adjust(st, { ...s, quantity: 4, reason: 'Lost' }).expect(201)).body;
    expect(a).toMatchObject({ status: 'PENDING', quantity: -4, decidedAt: null });
    expect(await batchQty(s.batchId)).toBe(10); await same(s.variantId, 10);
    expect(await t.db.stockMovement.count({ where: { variantId: s.variantId, kind: 'ADJUSTMENT' } })).toBe(0);
    const pending = (await m.get('/admin/adjustments/pending').expect(200)).body;
    expect(pending.items.map((x: { id: string }) => x.id)).toContain(a.id);
    const done = (await m.post(`/admin/adjustments/${a.id}/approve`).expect(200)).body;
    expect(done).toMatchObject({ status: 'APPLIED', decidedByName: 'Adjust Tester' });
    expect(await batchQty(s.batchId)).toBe(6); await same(s.variantId, 6);
    expect(await t.db.stockMovement.count({ where: { variantId: s.variantId, kind: 'ADJUSTMENT' } })).toBe(1);
    expect((await m.get('/admin/adjustments/pending').expect(200)).body.items.map((x: { id: string }) => x.id)).not.toContain(a.id);
    await m.post(`/admin/adjustments/${a.id}/approve`).expect(409); // a second approval never posts twice
    await same(s.variantId, 6);
  });

  it('declines with a note, keeps the row and changes nothing', async () => {
    const s = await stocked(10); const st = await store(); const m = await manager();
    const a = (await adjust(st, { ...s, quantity: 2 }).expect(201)).body;
    await m.post(`/admin/adjustments/${a.id}/decline`).send({}).expect(400);
    await m.post(`/admin/adjustments/${a.id}/decline`).send({ note: '  ' }).expect(400);
    const d = (await m.post(`/admin/adjustments/${a.id}/decline`).send({ note: 'Count it again first' }).expect(200)).body;
    expect(d).toMatchObject({ status: 'DECLINED', decisionNote: 'Count it again first' });
    expect(await batchQty(s.batchId)).toBe(10); await same(s.variantId, 10);
    expect(await t.db.stockMovement.count({ where: { variantId: s.variantId, kind: 'ADJUSTMENT' } })).toBe(0);
    const kept = (await m.get(`/admin/adjustments?variantId=${s.variantId}`).expect(200)).body.items;
    expect(kept).toHaveLength(1); expect(kept[0]).toMatchObject({ id: a.id, status: 'DECLINED', decisionNote: 'Count it again first' });
    await m.post(`/admin/adjustments/${a.id}/approve`).expect(409);
    await m.post(`/admin/adjustments/${a.id}/decline`).send({ note: 'again' }).expect(409);
    await m.post('/admin/adjustments/nope/approve').expect(404);
  });

  it('audit-logs create, approve and decline', async () => {
    const s = await stocked(10); const st = await store(); const m = await manager();
    const now = (await adjust(m, { ...s }).expect(201)).body;
    const ok = (await adjust(st, { ...s }).expect(201)).body; await m.post(`/admin/adjustments/${ok.id}/approve`).expect(200);
    const no = (await adjust(st, { ...s }).expect(201)).body; await m.post(`/admin/adjustments/${no.id}/decline`).send({ note: 'No' }).expect(200);
    expect((await audit(now.id)).map((x) => x.action)).toEqual(['adjustment.create']);
    expect((await audit(ok.id)).map((x) => x.action)).toEqual(['adjustment.create', 'adjustment.approve']);
    expect((await audit(no.id)).map((x) => x.action)).toEqual(['adjustment.create', 'adjustment.decline']);
    expect((await audit(ok.id))[0]).toMatchObject({ before: null, after: expect.objectContaining({ status: 'PENDING' }) });
  });
});

describe('adjustments: a minus larger than the Batch', () => {
  it('is refused at creation, for Store and for Manager, and nothing is saved', async () => {
    const s = await stocked(5); const st = await store(); const m = await manager();
    await adjust(st, { ...s, quantity: 6 }).expect(409);
    await adjust(m, { ...s, quantity: 6 }).expect(409);
    expect(await t.db.adjustment.count({ where: { variantId: s.variantId } })).toBe(0);
    await same(s.variantId, 5);
    await adjust(m, { ...s, quantity: 5 }).expect(201); // exactly what the Batch holds is allowed
    expect(await batchQty(s.batchId)).toBe(0); await same(s.variantId, 0);
    await adjust(m, { ...s, quantity: 1 }).expect(409);
  });

  it('is refused again at approval when stock moved after it was requested, and stays pending', async () => {
    const s = await stocked(10); const st = await store(); const m = await manager();
    const a = (await adjust(st, { ...s, quantity: 8 }).expect(201)).body;
    await t.db.$transaction((tx) => stock.take(tx, { variantId: s.variantId, quantity: 5, kind: 'SALE', referenceType: 'test', referenceId: 'x' })); // a sale in between
    const r = await m.post(`/admin/adjustments/${a.id}/approve`).expect(409);
    expect(r.body.message).toMatch(/only 5 left/);
    expect(await t.db.adjustment.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: 'PENDING', decidedAt: null, decidedById: null });
    expect(await batchQty(s.batchId)).toBe(5); await same(s.variantId, 5);
    expect(await t.db.stockMovement.count({ where: { variantId: s.variantId, kind: 'ADJUSTMENT' } })).toBe(0);
    await m.post(`/admin/adjustments/${a.id}/decline`).send({ note: 'Stock sold meanwhile' }).expect(200); // it can still be declined
  });

  it('never takes a Batch below zero when two approvals race', async () => {
    const s = await stocked(10); const st = await store(); const m = await manager();
    const a = (await adjust(st, { ...s, quantity: 7 }).expect(201)).body; const b = (await adjust(st, { ...s, quantity: 7 }).expect(201)).body;
    const results = await Promise.all([m.post(`/admin/adjustments/${a.id}/approve`), m.post(`/admin/adjustments/${b.id}/approve`)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await batchQty(s.batchId)).toBe(3); await same(s.variantId, 3);
  });

  it('rejects a Batch that is not the variant\'s, and bad input', async () => {
    const a = await stocked(5); const b = await stocked(5); const m = await manager();
    await adjust(m, { variantId: a.variantId, batchId: b.batchId }).expect(404);
    await adjust(m, { ...a, quantity: 0 }).expect(400);
    await m.post('/admin/adjustments').field('variantId', a.variantId).field('batchId', a.batchId).field('direction', 'MINUS').field('quantity', '1.5').field('reason', 'Damaged').field('note', 'x').expect(400);
    await m.post('/admin/adjustments').field('variantId', a.variantId).field('batchId', a.batchId).field('direction', 'SIDEWAYS').field('quantity', '1').field('reason', 'Damaged').field('note', 'x').expect(400);
    await adjust(m, { ...a, note: '   ' }).expect(400);
    await same(a.variantId, 5); await same(b.variantId, 5);
  });
});

describe('adjustments: reasons and photo', () => {
  it('reads reasons from App settings, defaulting to the five, and uses an edited list', async () => {
    const s = await stocked(10); const st = await store(); const m = await manager();
    expect((await st.get('/admin/adjustments/reasons').expect(200)).body).toEqual(DEFAULT_REASONS);
    await st.get('/admin/settings').expect(403); // Store reads the reasons without settings access
    await adjust(st, { ...s, reason: 'Spilled' }).expect(400);
    try {
      await setReasons(['Spilled', 'Damaged']);
      expect((await st.get('/admin/adjustments/reasons').expect(200)).body).toEqual(['Spilled', 'Damaged']);
      await adjust(m, { ...s, reason: 'Spilled' }).expect(201);
      await adjust(m, { ...s, reason: 'Lost' }).expect(400); // no longer in the list
      const kept = (await m.get(`/admin/adjustments?variantId=${s.variantId}`).expect(200)).body.items;
      expect(kept.map((x: { reason: string }) => x.reason)).toEqual(['Spilled']);
    } finally { await setReasons(DEFAULT_REASONS); }
    expect((await t.db.setting.findUniqueOrThrow({ where: { key: 'adjustment.reasons' } })).value).toEqual(DEFAULT_REASONS);
  });

  it('stores an optional photo, serves it to staff only, and never through /media', async () => {
    const s = await stocked(10); const st = await store(); const m = await manager();
    const none = (await adjust(st, { ...s }).expect(201)).body; expect(none.photo).toBeNull();
    const a = (await adjust(st, { ...s }, true).expect(201)).body;
    expect(a.photo).toMatch(/^[a-f0-9-]+\.webp$/);
    expect(JSON.stringify(a)).not.toContain('public/adjustments');
    const row = await t.db.adjustment.findUniqueOrThrow({ where: { id: a.id } }); expect(row.photoKey).toBe(`public/adjustments/${a.photo}`);
    const got = await st.get(`/admin/adjustments/image/${a.photo}`).expect(200).expect('content-type', 'image/webp');
    expect(got.body.length).toBeGreaterThan(10);
    await m.get(`/admin/adjustments/image/${a.photo}`).expect(200);
    await t.client().get(`/admin/adjustments/image/${a.photo}`).expect(401);
    await t.client().get(`/media/adjustments/${a.photo}`).expect(404);
    await st.get('/admin/adjustments/image/..%2Fx.webp').expect(404);
    await st.get('/admin/adjustments/image/ffffffff-ffff-ffff-ffff-ffffffffffff.webp').expect(404);
    await admin.post('/admin/adjustments').field('variantId', s.variantId).field('batchId', s.batchId).field('direction', 'MINUS').field('quantity', '1').field('reason', 'Damaged').field('note', 'x').attach('image', Buffer.from('<svg onload=alert(1)>'), { filename: 'a.png', contentType: 'image/png' }).expect(400);
    expect(await t.db.adjustment.count({ where: { variantId: s.variantId } })).toBe(2);
  });
});

describe('adjustments: lists', () => {
  it('lists history by status and variant with paging, and hides nothing from the creator', async () => {
    const s = await stocked(50); const st = await store(); const m = await manager();
    for (let i = 0; i < 3; i++) await adjust(st, { ...s, quantity: i + 1, reason: 'Lost' }).expect(201);
    const first = (await adjust(st, { ...s }).expect(201)).body; await m.post(`/admin/adjustments/${first.id}/decline`).send({ note: 'No' }).expect(200);
    const all = (await st.get(`/admin/adjustments?variantId=${s.variantId}&perPage=3`).expect(200)).body;
    expect(all).toMatchObject({ total: 4, page: 1, perPage: 3, totalPages: 2 }); expect(all.items).toHaveLength(3);
    expect(all.items[0]).toMatchObject({ sku: expect.any(String), productName: expect.any(String), createdByName: 'Adjust Tester', batch: { id: s.batchId, quantity: 50 } });
    expect((await st.get(`/admin/adjustments?variantId=${s.variantId}&status=DECLINED`).expect(200)).body.total).toBe(1);
    expect((await m.get(`/admin/adjustments/pending?variantId=${s.variantId}`).expect(200)).body.total).toBe(3);
    expect((await m.get(`/admin/adjustments?variantId=${s.variantId}&q=lost`).expect(200)).body.total).toBe(3);
    await st.get('/admin/adjustments?status=BOGUS').expect(400);
  });

  it('finds variants and their Batches without sending cost', async () => {
    const s = await stocked(7, '99.99'); const st = await store();
    const label = (await st.get(`/admin/adjustments/variants/${s.variantId}`).expect(200)).body;
    expect(label).toMatchObject({ id: s.variantId, onHand: 7, batches: [{ id: s.batchId, quantity: 7 }] });
    expect(JSON.stringify(label)).not.toContain('99.99'); expect(JSON.stringify(label)).not.toContain('unitCost');
    const sku = (await t.db.productVariant.findUniqueOrThrow({ where: { id: s.variantId } })).sku!;
    const found = (await st.get(`/admin/adjustments/variants?q=${encodeURIComponent(sku)}`).expect(200)).body;
    expect(found).toEqual([{ id: s.variantId, label: expect.stringContaining(sku) }]);
    await st.get('/admin/adjustments/variants/nope').expect(404);
  });
});

describe('adjustments: loss report', () => {
  const ym = (d: Date) => d.toLocaleString('sv-SE', { timeZone: 'Asia/Dhaka' }).slice(0, 7);
  it('sums applied minus quantity x Batch cost by month and reason, ignoring plus, pending and declined', async () => {
    const cheap = await stocked(100, '10.00'); const dear = await stocked(100, '2.50'); const st = await store(); const m = await manager();
    // the report window is its own month range so earlier tests in this file do not leak in
    const probe = new Date(Date.UTC(2031, 2, 10)); // March 2031 and April 2031
    const apply = async (s: Send, at: Date) => { const a = (await adjust(m, s).expect(201)).body; await t.db.adjustment.update({ where: { id: a.id }, data: { decidedAt: at } }); return a; };
    await apply({ ...cheap, quantity: 3, reason: 'Damaged' }, probe);
    await apply({ ...cheap, quantity: 2, reason: 'Damaged' }, probe);
    await apply({ ...dear, quantity: 4, reason: 'Damaged' }, probe);
    await apply({ ...dear, quantity: 10, reason: 'Expired' }, probe);
    await apply({ ...cheap, quantity: 1, reason: 'Lost' }, new Date(Date.UTC(2031, 3, 5)));
    await apply({ ...cheap, direction: 'PLUS', quantity: 50, reason: 'Count correction' }, probe); // plus is not a loss
    await adjust(st, { ...cheap, quantity: 9, reason: 'Lost' }).expect(201); // pending
    const declined = (await adjust(st, { ...cheap, quantity: 9, reason: 'Lost' }).expect(201)).body; await m.post(`/admin/adjustments/${declined.id}/decline`).send({ note: 'No' }).expect(200);
    await t.db.adjustment.updateMany({ where: { status: { not: 'APPLIED' } }, data: { decidedAt: probe } });
    const r = (await m.get('/admin/adjustments/report?from=2031-03&to=2031-04').expect(200)).body;
    expect(r.rows).toEqual([
      { month: '2031-04', reason: 'Lost', quantity: 1, value: '10.00' },
      { month: '2031-03', reason: 'Damaged', quantity: 9, value: '60.00' }, // 5 x 10.00 + 4 x 2.50
      { month: '2031-03', reason: 'Expired', quantity: 10, value: '25.00' },
    ]);
    expect(r).toMatchObject({ from: '2031-03', to: '2031-04', totalQuantity: 20, totalValue: '95.00' });
    const march = (await m.get('/admin/adjustments/report?from=2031-03&to=2031-03').expect(200)).body; expect(march.totalValue).toBe('85.00');
    const empty = (await m.get('/admin/adjustments/report?from=2031-05&to=2031-06').expect(200)).body; expect(empty).toMatchObject({ rows: [], totalQuantity: 0, totalValue: '0.00' });
  });

  it('uses the Bangladesh month, defaults to the last twelve months, and rejects bad ranges', async () => {
    const m = await manager();
    // 2031-06-30 20:00 UTC is already 1 July in Dhaka (UTC+6)
    const s = await stocked(10, '4.00'); const a = (await adjust(m, { ...s, quantity: 2, reason: 'Lost' }).expect(201)).body;
    await t.db.adjustment.update({ where: { id: a.id }, data: { decidedAt: new Date('2031-06-30T20:00:00Z') } });
    const r = (await m.get('/admin/adjustments/report?from=2031-06&to=2031-07').expect(200)).body;
    expect(r.rows).toEqual([{ month: '2031-07', reason: 'Lost', quantity: 2, value: '8.00' }]);
    const d = (await m.get('/admin/adjustments/report').expect(200)).body; expect(d.to).toBe(ym(new Date())); expect(d.from < d.to).toBe(true);
    await m.get('/admin/adjustments/report?from=2031-08&to=2031-07').expect(400);
    await m.get('/admin/adjustments/report?from=2031-13').expect(400);
    await m.get('/admin/adjustments/report?from=soon').expect(400);
  });

  it('exports the same numbers to CSV, with a total and spreadsheet-safe cells', async () => {
    const m = await manager(); const s = await stocked(10, '4.00');
    await t.db.$transaction(async (tx) => { await tx.setting.update({ where: { key: 'adjustment.reasons' }, data: { value: [...DEFAULT_REASONS, '=Odd'] } }); });
    try {
      const a = (await adjust(m, { ...s, quantity: 3, reason: '=Odd' }).expect(201)).body;
      await t.db.adjustment.update({ where: { id: a.id }, data: { decidedAt: new Date('2032-01-15T06:00:00Z') } });
      const res = await m.get('/admin/adjustments/report.csv?from=2032-01&to=2032-01').expect(200).expect('content-type', /text\/csv/).expect('content-disposition', /adjustment-loss-2032-01-to-2032-01\.csv/);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text.replace(/^\ufeff/, '').split('\r\n').filter(Boolean)).toEqual(['Month,Reason,Quantity lost,Loss value', "2032-01,'=Odd,3,12.00", 'Total,,3,12.00']);
    } finally { await setReasons(DEFAULT_REASONS); }
  });
});

describe('adjustments: permissions', () => {
  it('lets Store create but not approve, decline or read the report', async () => {
    const s = await stocked(10); const st = await store(); const m = await manager();
    const a = (await adjust(st, { ...s }).expect(201)).body;
    await st.post(`/admin/adjustments/${a.id}/approve`).expect(403);
    await st.post(`/admin/adjustments/${a.id}/decline`).send({ note: 'x' }).expect(403);
    await st.get('/admin/adjustments/pending').expect(403);
    await st.get('/admin/adjustments/report').expect(403);
    await st.get('/admin/adjustments/report.csv').expect(403);
    expect(await t.db.adjustment.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: 'PENDING' });
    await m.post(`/admin/adjustments/${a.id}/approve`).expect(200);
  });

  it('refuses anyone without the create permission, and anonymous callers', async () => {
    const s = await stocked(10); const nobody = await staff([P.PRODUCT_VIEW]); const approver = await staff([P.ADJUSTMENT_APPROVE]); const viewer = await staff([P.REPORT_VIEW]); const anon = t.client();
    for (const c of [nobody, approver, viewer]) { await adjust(c, { ...s }).expect(403); await c.get('/admin/adjustments').expect(403); await c.get('/admin/adjustments/reasons').expect(403); await c.get('/admin/adjustments/variants').expect(403); }
    await approver.get('/admin/adjustments/pending').expect(200); // approving alone is enough to see what waits
    await viewer.get('/admin/adjustments/report').expect(200);
    await adjust(anon, { ...s }).expect(401); await anon.get('/admin/adjustments').expect(401); await anon.get('/admin/adjustments/report.csv').expect(401); await anon.post('/admin/adjustments/x/approve').expect(401);
    expect(await t.db.adjustment.count({ where: { variantId: s.variantId } })).toBe(0);
  });

  it('ships Store with create only, and Manager and Admin with approve, in the seeded roles', async () => {
    const roles = (await admin.get('/admin/roles').expect(200)).body as { name: string; permissions: { permission: { key: string } }[] }[];
    const keys = (n: string) => roles.find((r) => r.name === n)!.permissions.map((p) => p.permission.key);
    expect(keys('STORE')).toContain(P.ADJUSTMENT_CREATE); expect(keys('STORE')).not.toContain(P.ADJUSTMENT_APPROVE);
    for (const n of ['MANAGER', 'ADMIN']) expect(keys(n)).toEqual(expect.arrayContaining([P.ADJUSTMENT_CREATE, P.ADJUSTMENT_APPROVE]));
  });
});
