import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, uniq, type TestApp, type TestClient } from './helpers.js';

let t: TestApp; let admin: TestClient;
beforeAll(async () => { t = await boot(); admin = await t.admin(); });
afterAll(async () => { await t.app.close(); });

const newRequest = (o: { status?: 'NEW' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' } = {}) => t.db.productRequest.create({ data: { productName: uniq('Serum '), brandName: 'Cosrx', contact: '01712345678', status: o.status ?? 'NEW' } });
const bell = async (c: TestClient = admin) => (await c.get('/admin/requests/products/new-count').expect(200)).body.count as number;
const dbNew = () => t.db.productRequest.count({ where: { status: 'NEW' } });
const move = (id: string, body: object, c: TestClient = admin) => c.patch(`/admin/requests/products/${id}`).send(body);
const staff = async (role: string, keys: string[]) => {
  await t.db.role.upsert({ where: { name: role }, update: {}, create: { name: role, permissions: { create: (await t.db.permission.findMany({ where: { key: { in: keys } } })).map((p) => ({ permissionId: p.id })) } } });
  const email = `${uniq('rq')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Request Person', email, password: 'Password1', roles: [role] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password1' }).expect(200); return c;
};

describe('product request bell and status workflow', () => {
  it('counts exactly the New requests, including storefront submissions, and follows every move', async () => {
    const base = await bell(); expect(base).toBe(await dbNew());
    const a = await newRequest(); const b = await newRequest(); await newRequest({ status: 'RESOLVED' });
    // A real storefront submission raises the bell too.
    await t.client().post('/product-requests').set('X-Forwarded-For', `198.51.${randomInt(0, 256)}.${randomInt(1, 255)}`).send({ productName: uniq('Storefront '), brandName: 'Anua', contact: 'buyer@test.local', referenceUrl: 'https://example.com/p' }).expect(201);
    expect(await bell()).toBe(base + 3); expect(await bell()).toBe(await dbNew());

    await move(a.id, { status: 'IN_PROGRESS', note: 'Asked the supplier' }).expect(200);
    expect(await bell()).toBe(base + 2);
    await move(a.id, { status: 'NEW', note: 'Supplier has no stock, back to the queue' }).expect(200);
    expect(await bell()).toBe(base + 3);
    await move(b.id, { status: 'CLOSED', note: 'Duplicate' }).expect(200);
    expect(await bell()).toBe(base + 2); expect(await bell()).toBe(await dbNew());
  });

  it('needs a note for every status change, and changes nothing without one', async () => {
    const r = await newRequest();
    for (const body of [{ status: 'IN_PROGRESS' }, { status: 'IN_PROGRESS', note: '' }, { status: 'IN_PROGRESS', note: '   ' }, { status: 'IN_PROGRESS', note: 'x'.repeat(2001) }, { status: 'IN_PROGRESS', note: 7 }, { status: 'DONE', note: 'ok' }, { note: 'no status' }]) await move(r.id, body).expect(400);
    await move(r.id, { status: 'NEW', note: 'Already new' }).expect(400);
    await move('no-such-request', { status: 'CLOSED', note: 'ok' }).expect(404);
    expect((await t.db.productRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('NEW'); expect(await t.db.productRequestStatusChange.count({ where: { requestId: r.id } })).toBe(0);
  });

  it('records the Employee, the time and the note, and shows them on the request, newest first', async () => {
    const me = await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } }); const other = await staff('REQUEST_ONLY', ['request.manage']);
    const r = await newRequest(); const t0 = Date.now();
    await move(r.id, { status: 'IN_PROGRESS', note: '  Contacted the brand  ' }).expect(200);
    await move(r.id, { status: 'RESOLVED', note: 'Now stocked' }, other).expect(200);
    const t1 = Date.now();

    const row = ((await admin.get('/admin/requests/products').expect(200)).body as { id: string; status: string; statusChanges: { fromStatus: string; toStatus: string; note: string; createdAt: string; actor: { name: string } | null }[] }[]).find((x) => x.id === r.id)!;
    expect(row.status).toBe('RESOLVED');
    expect(row.statusChanges.map((c) => [c.fromStatus, c.toStatus, c.note, c.actor?.name])).toEqual([['IN_PROGRESS', 'RESOLVED', 'Now stocked', 'Request Person'], ['NEW', 'IN_PROGRESS', 'Contacted the brand', me.name]]);
    for (const c of row.statusChanges) { const at = new Date(c.createdAt).getTime(); expect(at).toBeGreaterThanOrEqual(t0 - 1000); expect(at).toBeLessThanOrEqual(t1 + 1000); }

    const rows = await t.db.productRequestStatusChange.findMany({ where: { requestId: r.id }, orderBy: { createdAt: 'asc' } });
    expect(rows[0].actorId).toBe(me.id); expect(rows[1].actorId).not.toBe(me.id); expect(rows[1].actorId).toBeTruthy();
    expect(await t.db.auditLog.count({ where: { action: 'request.status', entityId: r.id, actorId: me.id } })).toBe(1);
  });

  it('needs the request Permission for the bell, the list and status changes', async () => {
    const r = await newRequest();
    const nobody = await staff('ORDER_VIEWER_ONLY', ['dashboard.view', 'order.view']); const allowed = await staff('REQUEST_ONLY', ['request.manage']);
    for (const c of [t.client(), nobody]) {
      const code = c === nobody ? 403 : 401;
      await c.get('/admin/requests/products/new-count').expect(code); await c.get('/admin/requests/products').expect(code); await move(r.id, { status: 'CLOSED', note: 'ok' }, c).expect(code);
    }
    expect((await t.db.productRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('NEW');
    expect(await bell(allowed)).toBe(await dbNew()); await allowed.get('/admin/requests/products').expect(200); await move(r.id, { status: 'CLOSED', note: 'ok' }, allowed).expect(200);
    expect(await bell(allowed)).toBe(await dbNew());
  });
});
