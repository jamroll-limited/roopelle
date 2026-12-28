import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { boot, buyStock, productBody, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });

type PlanLine = { id: string; source: string; quantity: number; note: string | null; label: string | null; title: string; variant: { id: string; sku: string; name: string; onHand: number; alertLevel: number; suggested: number } | null; request: { id: string; productName: string; status: string } | null };
const as = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T31_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('t31')}@test.local`;
  await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'T31 Employee', email, password: 'Password123', roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200); return c;
};
/** A variant with its on-hand and alert level set straight on the stock record. */
const make = async (onHand: number, alertLevel: number | null = null) => {
  const p = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: onHand })).expect(201)).body as { id: string; name: string; variants: { id: string; sku: string }[] };
  await t.db.inventory.update({ where: { variantId: p.variants[0].id }, data: { quantity: onHand, lowStockThreshold: alertLevel } });
  return { product: p, id: p.variants[0].id, sku: p.variants[0].sku };
};
const request = (status: 'NEW' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' = 'NEW') => t.db.productRequest.create({ data: { productName: uniq('Serum '), brandName: 'Cosrx', contact: '01712345678', status } });
const plan = async (c: TestClient = admin) => (await c.get('/admin/purchase-plan').expect(200)).body.lines as PlanLine[];
const ofVariant = (lines: PlanLine[], id: string) => lines.filter((l) => l.variant?.id === id && !l.request);
const ofRequest = (lines: PlanLine[], id: string) => lines.filter((l) => l.request?.id === id);
const supplier = async () => (await admin.post('/admin/suppliers').send({ name: uniq('Shop ') }).expect(201)).body as { id: string };
const buy = (supplierId: string, lines: { variantId: string; quantity: number }[], o: Record<string, unknown> = {}) => admin.post('/admin/purchases').send({ supplierId, purchasedAt: today, lines: lines.map((l) => ({ unitCost: '25', batchCode: uniq('B'), ...l })), ...o });
/** The same invoice, received, checked and approved: its stock is in. */
const bought = (supplierId: string, lines: { variantId: string; quantity: number }[], o: Record<string, unknown> = {}) => buyStock(admin, { supplierId, purchasedAt: today, lines: lines.map((l) => ({ unitCost: '25', batchCode: uniq('B'), ...l })), ...o });

describe('the plan lists what is low and what is asked for', () => {
  it('lists every variant at or below its alert level, with the suggested quantity, and nothing above it', async () => {
    const zero = await make(0); const three = await make(3); const atLevel = await make(5); const above = await make(6);
    const ownLevel = await make(2, 2); const aboveOwn = await make(3, 2);
    const off = await make(0); await t.db.productVariant.update({ where: { id: off.id }, data: { isActive: false } });
    const untracked = await make(0); await t.db.inventory.update({ where: { variantId: untracked.id }, data: { trackInventory: false } });

    const lines = await plan();
    // Every variant the Low stock page shows is on the plan, one line each, unless units of it are on the way.
    const coming = new Set((await t.db.purchaseLine.findMany({ where: { purchase: { status: { notIn: ['APPROVED', 'CANCELLED'] } } }, select: { variantId: true } })).map((l) => l.variantId));
    const low = ((await admin.get('/admin/inventory/low-stock').expect(200)).body as { variantId: string }[]).filter((x) => !coming.has(x.variantId));
    expect(low.length).toBeGreaterThanOrEqual(4);
    for (const x of low) expect(ofVariant(lines, x.variantId), x.variantId).toHaveLength(1);
    // Suggested quantity reaches twice the alert level, and is at least one.
    expect(ofVariant(lines, zero.id)[0]).toMatchObject({ source: 'AUTO', quantity: 10, title: zero.product.name, variant: { sku: zero.sku, onHand: 0, alertLevel: 5, suggested: 10 } });
    expect(ofVariant(lines, three.id)[0].quantity).toBe(7);
    expect(ofVariant(lines, atLevel.id)[0].quantity).toBe(5);
    expect(ofVariant(lines, ownLevel.id)[0]).toMatchObject({ quantity: 2, variant: { alertLevel: 2, onHand: 2 } });
    for (const v of [above, aboveOwn, off, untracked]) expect(ofVariant(lines, v.id)).toHaveLength(0);
  });

  it('lists every open Product request (New and In progress) and no closed one', async () => {
    const a = await request('NEW'); const b = await request('IN_PROGRESS'); const done = await request('RESOLVED'); const closed = await request('CLOSED');
    const lines = await plan();
    for (const r of [a, b]) expect(ofRequest(lines, r.id)).toHaveLength(1);
    expect(ofRequest(lines, a.id)[0]).toMatchObject({ source: 'AUTO', quantity: 1, variant: null, title: a.productName, request: { productName: a.productName, status: 'NEW' } });
    for (const r of [done, closed]) expect(ofRequest(lines, r.id)).toHaveLength(0);
    const open = await t.db.productRequest.findMany({ where: { status: { in: ['NEW', 'IN_PROGRESS'] } }, select: { id: true } });
    for (const r of open) expect(ofRequest(lines, r.id), r.id).toHaveLength(1);
  });

  it('never lists a variant or request twice, however often or however many times at once the plan is opened', async () => {
    const v = await make(1); const r = await request();
    await Promise.all(Array.from({ length: 6 }, () => admin.get('/admin/purchase-plan').expect(200)));
    await plan();
    const lines = await plan();
    expect(ofVariant(lines, v.id)).toHaveLength(1); expect(ofRequest(lines, r.id)).toHaveLength(1);
    expect(await t.db.purchasePlanLine.count({ where: { variantId: v.id, status: 'OPEN' } })).toBe(1);
  });

  it('drops an automatic line once its reason is gone, and lists the variant again if it runs low again', async () => {
    const v = await make(0); const r = await request();
    const first = ofVariant(await plan(), v.id)[0].id;
    await t.db.inventory.update({ where: { variantId: v.id }, data: { quantity: 40 } });
    await t.db.productRequest.update({ where: { id: r.id }, data: { status: 'CLOSED' } });
    const lines = await plan();
    expect(ofVariant(lines, v.id)).toHaveLength(0); expect(ofRequest(lines, r.id)).toHaveLength(0);
    await t.db.inventory.update({ where: { variantId: v.id }, data: { quantity: 1 } });
    const again = ofVariant(await plan(), v.id);
    expect(again).toHaveLength(1); expect(again[0].id).not.toBe(first); expect(again[0].quantity).toBe(9);
  });
});

describe('lines can be edited, removed and added by hand', () => {
  it('keeps a hand-edited quantity and note through every refresh', async () => {
    const v = await make(0); const line = ofVariant(await plan(), v.id)[0];
    const r = (await admin.patch(`/admin/purchase-plan/lines/${line.id}`).send({ quantity: 24, note: '  Ask for the new batch  ' }).expect(200)).body as PlanLine;
    expect(r).toMatchObject({ id: line.id, quantity: 24, note: 'Ask for the new batch' });
    await plan();
    expect(ofVariant(await plan(), v.id)[0]).toMatchObject({ id: line.id, quantity: 24, note: 'Ask for the new batch' });
    await admin.patch(`/admin/purchase-plan/lines/${line.id}`).send({ note: null }).expect(200);
    expect(ofVariant(await plan(), v.id)[0]).toMatchObject({ quantity: 24, note: null });
    for (const body of [{ quantity: 0 }, { quantity: 1.5 }, { quantity: 'many' }, { quantity: 1_000_001 }, { note: 'x'.repeat(501) }]) await admin.patch(`/admin/purchase-plan/lines/${line.id}`).send(body).expect(400);
    expect(ofVariant(await plan(), v.id)[0].quantity).toBe(24);
  });

  it('keeps a shortage dismissed when releasing and retaking a hold still leaves stock low at commit', async () => {
    const v = await make(1, 2); const line = ofVariant(await plan(), v.id)[0];
    await admin.delete(`/admin/purchase-plan/lines/${line.id}`).expect(204);
    await t.db.$transaction([4, 2].map((quantity) => t.db.inventory.update({ where: { variantId: v.id }, data: { quantity } })));
    expect(ofVariant(await plan(), v.id)).toEqual([]);
  });

  it('forgets a dismissed shortage when a receipt clears it, even if stock falls before the next plan read', async () => {
    const v = await make(0, 2); const line = ofVariant(await plan(), v.id)[0];
    await admin.delete(`/admin/purchase-plan/lines/${line.id}`).expect(204);
    const s = await supplier();
    await bought(s.id, [{ variantId: v.id, quantity: 2 }]);
    expect(ofVariant(await plan(), v.id)).toEqual([]);
    const receipt = await bought(s.id, [{ variantId: v.id, quantity: 1 }]);
    const [reason] = (await admin.get('/admin/adjustments/reasons').expect(200)).body as string[];
    await admin.post('/admin/adjustments').field('variantId', v.id).field('batchId', receipt.lines[0].batchId).field('direction', 'MINUS').field('quantity', '1').field('reason', reason).field('note', 'Broken bottle').expect(201);
    expect(ofVariant(await plan(), v.id)).toMatchObject([{ source: 'AUTO', quantity: 2 }]);
  });

  it('removes a line, and a removed automatic line stays off the plan while its reason lasts', async () => {
    const v = await make(0); const r = await request();
    const lines = await plan();
    await admin.delete(`/admin/purchase-plan/lines/${ofVariant(lines, v.id)[0].id}`).expect(204);
    await admin.delete(`/admin/purchase-plan/lines/${ofRequest(lines, r.id)[0].id}`).expect(204);
    for (let i = 0; i < 2; i++) { const now = await plan(); expect(ofVariant(now, v.id)).toHaveLength(0); expect(ofRequest(now, r.id)).toHaveLength(0); }
    // Removing is not deleting the request: it is still New.
    expect((await t.db.productRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('NEW');
    // Once the reason is gone and comes back, the variant is listed afresh.
    await t.db.inventory.update({ where: { variantId: v.id }, data: { quantity: 30 } }); await plan();
    await t.db.inventory.update({ where: { variantId: v.id }, data: { quantity: 0 } });
    expect(ofVariant(await plan(), v.id)).toHaveLength(1);
  });

  it('adds a product or free text by hand, and a hand-added line stays however much stock there is', async () => {
    const v = await make(50); const phrase = uniq('Sheet masks ');
    const a = (await admin.post('/admin/purchase-plan/lines').send({ variantId: v.id, quantity: 12, note: 'Promo coming' }).expect(201)).body as PlanLine;
    expect(a).toMatchObject({ source: 'MANUAL', quantity: 12, note: 'Promo coming', title: v.product.name, variant: { id: v.id, sku: v.sku, onHand: 50 } });
    const f = (await admin.post('/admin/purchase-plan/lines').send({ label: `  ${phrase} `, quantity: 3 }).expect(201)).body as PlanLine;
    expect(f).toMatchObject({ source: 'MANUAL', quantity: 3, title: phrase, label: phrase, variant: null, request: null });
    for (let i = 0; i < 2; i++) { const now = await plan(); expect(ofVariant(now, v.id)).toHaveLength(1); expect(now.filter((l) => l.id === f.id)).toHaveLength(1); }
    // A second line for the same product is refused, and so is one for a product that is already listed automatically.
    await admin.post('/admin/purchase-plan/lines').send({ variantId: v.id, quantity: 1 }).expect(409);
    const low = await make(0); await plan();
    await admin.post('/admin/purchase-plan/lines').send({ variantId: low.id, quantity: 1 }).expect(409);
    // Free text can be edited and removed like any line.
    await admin.patch(`/admin/purchase-plan/lines/${f.id}`).send({ label: 'Sheet masks, box of 50', quantity: 4 }).expect(200);
    expect((await plan()).find((l) => l.id === f.id)).toMatchObject({ title: 'Sheet masks, box of 50', quantity: 4 });
    await admin.delete(`/admin/purchase-plan/lines/${f.id}`).expect(204);
    expect((await plan()).some((l) => l.id === f.id)).toBe(false);
    // A removed line can be added again by hand.
    await admin.delete(`/admin/purchase-plan/lines/${a.id}`).expect(204);
    await admin.post('/admin/purchase-plan/lines').send({ variantId: v.id, quantity: 2 }).expect(201);
  });

  it('rejects bad input and unknown or settled lines', async () => {
    const add = (body: object) => admin.post('/admin/purchase-plan/lines').send(body);
    const v = await make(50);
    for (const body of [{ quantity: 1 }, { label: '   ', quantity: 1 }, { variantId: v.id, quantity: 0 }, { variantId: v.id, quantity: 2.5 }, { variantId: v.id }, { label: 'x'.repeat(201), quantity: 1 }, { variantId: 'no-such-variant', quantity: 1 }]) await add(body).expect(400);
    await admin.patch('/admin/purchase-plan/lines/nope').send({ quantity: 2 }).expect(404);
    await admin.delete('/admin/purchase-plan/lines/nope').expect(404);
    const line = (await add({ variantId: v.id, quantity: 2 }).expect(201)).body as PlanLine;
    await admin.delete(`/admin/purchase-plan/lines/${line.id}`).expect(204);
    await admin.delete(`/admin/purchase-plan/lines/${line.id}`).expect(409);
    await admin.patch(`/admin/purchase-plan/lines/${line.id}`).send({ quantity: 9 }).expect(409);
    expect(await t.db.purchasePlanLine.count({ where: { variantId: v.id, status: 'OPEN' } })).toBe(0);
  });

  it('gives a request line the variant it will be bought as', async () => {
    const r = await request(); const v = await make(50); const other = await make(50);
    const line = ofRequest(await plan(), r.id)[0];
    await admin.patch(`/admin/purchase-plan/lines/${line.id}`).send({ variantId: 'no-such-variant' }).expect(400);
    const set = (await admin.patch(`/admin/purchase-plan/lines/${line.id}`).send({ variantId: v.id, quantity: 6 }).expect(200)).body as PlanLine;
    expect(set).toMatchObject({ quantity: 6, variant: { id: v.id }, request: { id: r.id } });
    // Still one line for the request, and the chosen variant is not listed as a second line on its account.
    const lines = await plan();
    expect(ofRequest(lines, r.id)).toHaveLength(1); expect(ofVariant(lines, v.id)).toHaveLength(0);
    // A line that already names its product cannot be pointed at another one.
    const mine = (await admin.post('/admin/purchase-plan/lines').send({ variantId: v.id, quantity: 1 }).expect(201)).body as PlanLine;
    await admin.patch(`/admin/purchase-plan/lines/${mine.id}`).send({ variantId: other.id }).expect(400);
  });

  it('records each change in the audit log', async () => {
    const v = await make(50);
    const line = (await admin.post('/admin/purchase-plan/lines').send({ variantId: v.id, quantity: 2 }).expect(201)).body as PlanLine;
    await admin.patch(`/admin/purchase-plan/lines/${line.id}`).send({ quantity: 3 }).expect(200);
    await admin.delete(`/admin/purchase-plan/lines/${line.id}`).expect(204);
    const rows = await t.db.auditLog.findMany({ where: { entityType: 'PurchasePlanLine', entityId: line.id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.action).sort()).toEqual(['purchase-plan.add', 'purchase-plan.remove', 'purchase-plan.update']);
    expect(rows.every((r) => r.actorId)).toBe(true);
  });
});

describe('a Purchase settles the plan lines it carries', () => {
  it('marks the lines done with the Purchase, and moves the linked Product requests to Resolved with a note', async () => {
    const s = await supplier();
    const low = await make(1); const asked = await make(0); const other = await make(0); const r = await request('NEW'); const working = await request('IN_PROGRESS');
    const lines = await plan();
    const lowLine = ofVariant(lines, low.id)[0];
    const reqLine = ofRequest(lines, r.id)[0]; const workLine = ofRequest(lines, working.id)[0];
    // A request-only line is given the variant it will be bought as before it can be bought.
    await admin.patch(`/admin/purchase-plan/lines/${reqLine.id}`).send({ variantId: asked.id, quantity: 4 }).expect(200);
    const bystander = ofVariant(lines, other.id)[0];

    const purchase = await bought(s.id, [{ variantId: low.id, quantity: lowLine.quantity }, { variantId: asked.id, quantity: 4 }], { planLineIds: [lowLine.id, reqLine.id] });
    const rows = await t.db.purchasePlanLine.findMany({ where: { id: { in: [lowLine.id, reqLine.id, workLine.id, bystander.id] } } });
    const by = new Map(rows.map((x) => [x.id, x]));
    expect(by.get(lowLine.id)).toMatchObject({ status: 'DONE', purchaseId: purchase.id });
    expect(by.get(reqLine.id)).toMatchObject({ status: 'DONE', purchaseId: purchase.id, variantId: asked.id, productRequestId: r.id });
    // Lines the Purchase did not carry are untouched.
    expect(by.get(workLine.id)).toMatchObject({ status: 'OPEN', purchaseId: null }); expect(by.get(bystander.id)).toMatchObject({ status: 'OPEN', purchaseId: null });
    // The linked request moved on, with its history and who did it.
    expect((await t.db.productRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('RESOLVED');
    const me = await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
    expect(await t.db.productRequestStatusChange.findMany({ where: { requestId: r.id } })).toMatchObject([{ fromStatus: 'NEW', toStatus: 'RESOLVED', note: `Bought in ${purchase.purchaseNumber}`, actorId: me.id }]);
    expect((await t.db.productRequest.findUniqueOrThrow({ where: { id: working.id } })).status).toBe('IN_PROGRESS');
    expect(await t.db.auditLog.count({ where: { action: 'request.status', entityType: 'ProductRequest', entityId: r.id } })).toBe(1);
    // And the plan shows it: done lines and the resolved request are gone, the rest remains.
    const now = await plan();
    expect(now.some((l) => l.id === lowLine.id || l.id === reqLine.id)).toBe(false);
    expect(now.some((l) => l.id === workLine.id) && now.some((l) => l.id === bystander.id)).toBe(true);
    // The request page shows the note too.
    const shown = ((await admin.get('/admin/requests/products').expect(200)).body as { id: string; statusChanges: { toStatus: string; note: string }[] }[]).find((x) => x.id === r.id)!;
    expect(shown.statusChanges[0]).toMatchObject({ toStatus: 'RESOLVED', note: `Bought in ${purchase.purchaseNumber}` });
  });

  it('leaves a request alone that someone already closed, and still marks its line done', async () => {
    const s = await supplier(); const v = await make(0); const r = await request();
    const line = ofRequest(await plan(), r.id)[0];
    await admin.patch(`/admin/purchase-plan/lines/${line.id}`).send({ variantId: v.id }).expect(200);
    await t.db.productRequest.update({ where: { id: r.id }, data: { status: 'CLOSED' } });
    await bought(s.id, [{ variantId: v.id, quantity: 1 }], { planLineIds: [line.id] });
    expect(await t.db.purchasePlanLine.findUniqueOrThrow({ where: { id: line.id } })).toMatchObject({ status: 'DONE' });
    expect((await t.db.productRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('CLOSED');
    expect(await t.db.productRequestStatusChange.count({ where: { requestId: r.id } })).toBe(0);
  });

  it('saves nothing for a removed, nonexistent, already bought or mismatched plan line', async () => {
    const s = await supplier(); const v = await make(0); const w = await make(0); const r = await request();
    const lines = await plan(); const a = ofVariant(lines, v.id)[0]; const b = ofVariant(lines, w.id)[0]; const q = ofRequest(lines, r.id)[0];
    await admin.delete(`/admin/purchase-plan/lines/${b.id}`).expect(204);
    const purchases = await t.db.purchase.count();
    for (const planLineIds of [[a.id, b.id], [a.id, 'no-such-line'], [q.id, a.id]]) {
      const res = await buy(s.id, [{ variantId: v.id, quantity: 5 }], { planLineIds }).expect(400);
      expect(res.body.errors[0].path).toBe('planLineIds');
    }
    await admin.patch(`/admin/purchase-plan/lines/${q.id}`).send({ variantId: w.id }).expect(200);
    await buy(s.id, [{ variantId: v.id, quantity: 5 }], { planLineIds: [a.id, q.id] }).expect(400);
    expect(await t.db.purchase.count()).toBe(purchases);
    expect((await t.db.inventory.findUniqueOrThrow({ where: { variantId: v.id } })).quantity).toBe(0);
    expect(await t.db.stockBatch.count({ where: { variantId: v.id, supplierId: s.id } })).toBe(0);
    expect(await t.db.purchasePlanLine.findMany({ where: { id: { in: [a.id, q.id] } } })).toMatchObject([{ status: 'OPEN' }, { status: 'OPEN' }]);
    expect((await t.db.productRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('NEW');
    // The same lines cannot be bought twice: after one save they are done.
    await bought(s.id, [{ variantId: v.id, quantity: 5 }], { planLineIds: [a.id] });
    await buy(s.id, [{ variantId: v.id, quantity: 5 }], { planLineIds: [a.id] }).expect(400);
    expect((await t.db.inventory.findUniqueOrThrow({ where: { variantId: v.id } })).quantity).toBe(5);
  });

  it('saves nothing for the plan when the Purchase itself fails', async () => {
    const s = await supplier(); const v = await make(0); const r = await request();
    const lines = await plan(); const a = ofVariant(lines, v.id)[0]; const q = ofRequest(lines, r.id)[0];
    await admin.patch(`/admin/purchase-plan/lines/${q.id}`).send({ variantId: v.id }).expect(200);
    await buy(s.id, [{ variantId: v.id, quantity: 0 }], { planLineIds: [a.id, q.id] }).expect(400);
    await buy('no-such-supplier', [{ variantId: v.id, quantity: 2 }], { planLineIds: [a.id, q.id] }).expect(400);
    expect(await t.db.purchasePlanLine.count({ where: { id: { in: [a.id, q.id] }, status: 'OPEN' } })).toBe(2);
    expect((await t.db.productRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('NEW');
  });

  it('is optional: a Purchase without plan lines saves as before', async () => {
    const s = await supplier(); const v = await make(0);
    await bought(s.id, [{ variantId: v.id, quantity: 3 }]);
    await bought(s.id, [{ variantId: v.id, quantity: 3 }], { planLineIds: [] });
    expect((await t.db.inventory.findUniqueOrThrow({ where: { variantId: v.id } })).quantity).toBe(6);
  });
});

describe('permissions', () => {
  it('lets purchase.view read the plan, and only purchase.manage change it or save a Purchase from it', async () => {
    const viewer = await as([P.PURCHASE_VIEW]); const manager = await as([P.PURCHASE_MANAGE, P.PURCHASE_VIEW]); const nobody = await as([P.PRODUCT_VIEW]);
    const v = await make(50); const line = (await admin.post('/admin/purchase-plan/lines').send({ variantId: v.id, quantity: 2 }).expect(201)).body as PlanLine;
    const s = await supplier();

    expect(ofVariant(await plan(viewer), v.id)).toHaveLength(1);
    await viewer.post('/admin/purchase-plan/lines').send({ variantId: v.id, quantity: 1 }).expect(403);
    await viewer.patch(`/admin/purchase-plan/lines/${line.id}`).send({ quantity: 9 }).expect(403);
    await viewer.delete(`/admin/purchase-plan/lines/${line.id}`).expect(403);
    await viewer.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [{ variantId: v.id, quantity: 1, unitCost: '5', batchCode: 'X' }], planLineIds: [line.id] }).expect(403);
    expect(await t.db.purchasePlanLine.findUniqueOrThrow({ where: { id: line.id } })).toMatchObject({ status: 'OPEN', quantity: 2 });

    await nobody.get('/admin/purchase-plan').expect(403);
    await nobody.post('/admin/purchase-plan/lines').send({ variantId: v.id, quantity: 1 }).expect(403);
    await t.client().get('/admin/purchase-plan').expect(401);

    await manager.patch(`/admin/purchase-plan/lines/${line.id}`).send({ quantity: 9 }).expect(200);
    await manager.delete(`/admin/purchase-plan/lines/${line.id}`).expect(204);
    expect(await t.db.purchasePlanLine.findUniqueOrThrow({ where: { id: line.id } })).toMatchObject({ status: 'REMOVED', quantity: 9 });
  });

  it('is open to the Store role and not to the Delivery man', async () => {
    const role = async (name: string) => {
      const email = `${uniq('t31r')}@test.local`;
      await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Role Person', email, password: 'Password123', roles: [name] }).expect(201);
      const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200); return c;
    };
    expect(Array.isArray(await plan(await role('STORE')))).toBe(true);
    await (await role('DELIVERY_MAN')).get('/admin/purchase-plan').expect(403);
  });
});
