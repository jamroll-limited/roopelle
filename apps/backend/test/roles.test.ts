import { readFileSync } from 'node:fs';
import pg from 'pg';
import { ALL_PERMISSIONS, DEFAULT_ROLES, PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { boot, uniq } from './helpers.js';
const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const password = 'Password123';
const createRole = async (permissions: string[]) => (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
const employee = async (roles: string[]) => { const email = `${uniq('employee')}@test.local`; const u = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Test Employee', email, password, roles }).expect(201)).body; return { ...u, email }; };
const login = async (email: string) => { const c = t.client(); await c.post('/auth/login').set('User-Agent', 'Roles test browser').send({ email, password }).expect(200); return c; };

describe('Roles and Employees', () => {
  it('requires a contact phone and real calendar date, and keeps legacy values unknown until edited', async () => {
    const roles = ['STORE']; const email = `${uniq('record')}@test.local`;
    const input = { name: 'Store Employee', email, password, roles, phone: '+8801700000001', joiningDate: '2024-02-29' };
    for (const patch of [{ phone: undefined }, { phone: '12345' }, { joiningDate: undefined }, { joiningDate: '2023-02-29' }, { joiningDate: '2024-02-29T00:00:00Z' }]) {
      await admin.post('/admin/staff').send({ ...input, ...patch }).expect(400);
    }
    const { id } = (await admin.post('/admin/staff').send({ ...input, status: 'DISABLED' }).expect(201)).body;
    const record = { id, phone: '01700000001', joiningDate: input.joiningDate, status: 'DISABLED' };
    expect((await admin.get('/admin/staff').expect(200)).body).toContainEqual(expect.objectContaining(record));
    const detail = async (key: string) => (await admin.get(`/admin/staff/${key}`).expect(200)).body;
    expect(await detail(id)).toMatchObject(record);
    await t.client().post('/auth/login').send({ email, password }).expect(401);
    const legacy = await t.db.user.create({ data: { name: 'Earlier employee', isStaff: true, email: `${uniq('earlier')}@test.local` } });
    const url = `/admin/staff/${legacy.id}`;
    await admin.put(url).send({ roles }).expect(200);
    expect(await detail(legacy.id)).toMatchObject({ phone: null, joiningDate: null });
    await admin.put(url).send({ roles, joiningDate: '2024-04-31' }).expect(400);
    await admin.put(url).send({ roles, phone: '123' }).expect(400);
    const corrected = { phone: '01700000001', joiningDate: '2019-12-31' };
    await admin.put(url).send({ roles, ...corrected }).expect(200);
    expect(await detail(legacy.id)).toMatchObject(corrected);
    const actorId = (await admin.get('/auth/me').expect(200)).body.user.id;
    const audit = (await admin.get(`/admin/staff/${actorId}/audit`).expect(200)).body.items;
    expect(audit).toContainEqual(expect.objectContaining({ action: 'staff.update', actorId, entityId: legacy.id, after: expect.objectContaining(corrected) }));
  });
  it('edits only the signed-in Employee’s name and contact without moving Customer identity or privileges', async () => {
    const customer = t.client();
    const owner = (await t.register(customer, { name: 'Phone owner', email: `${uniq('owner')}@test.local`, password: 'Customer123' })).body;
    const { phone } = (await customer.get('/auth/me').expect(200)).body.user;
    const u = await employee(['STORE']); const c = await login(u.email);
    const profile = { name: 'Changed Name', phone: `+88${phone}` };
    await t.client().patch('/account/profile').send(profile).expect(401);
    for (const patch of [{ email: 'other@test.local' }, { joiningDate: '2020-01-01' }, { roles: ['ADMIN'] }, { status: 'DISABLED' }, { phoneKey: phone }, { phone: '123' }]) {
      await c.patch('/account/profile').send({ ...profile, ...patch }).expect(400);
    }
    await c.put(`/admin/staff/${u.id}`).send({ roles: ['ADMIN'] }).expect(403);
    expect((await c.get('/auth/me').expect(200)).body.user.name).toBe('Test Employee');
    const expected = { id: u.id, name: profile.name, phone, email: u.email };
    expect((await c.patch('/account/profile').send(profile).expect(200)).body).toEqual(expected);
    expect((await c.get('/auth/me').expect(200)).body.user).toMatchObject({ ...expected, roles: ['STORE'] });
    expect((await admin.get(`/admin/staff/${u.id}`).expect(200)).body).toMatchObject({ ...expected, joiningDate: '2024-01-01' });
    expect((await admin.get('/admin/orders/customer-lookup').query({ phone }).expect(200)).body.customer).toMatchObject({ id: owner.id, name: 'Phone owner', phone });
    await t.client().post('/auth/login').send({ phone, password }).expect(401);
    expect((await t.client().post('/auth/login').send({ phone, password: 'Customer123' }).expect(200)).body.id).toBe(owner.id);
    const audit = (await admin.get(`/admin/staff/${u.id}/audit`).expect(200)).body.items;
    expect(audit).toContainEqual(expect.objectContaining({ action: 'staff.profile', actorId: u.id, entityId: u.id, after: expect.objectContaining({ name: profile.name, phone }) }));
  });
  it('has exactly the PRD defaults, and Admin cannot lose any Permission', async () => {
    const roles = (await admin.get('/admin/roles').expect(200)).body;
    for (const [name, role] of Object.entries(DEFAULT_ROLES)) {
      const saved = roles.find((r: { name: string }) => r.name === name);
      expect(saved.permissions.map((p: { permission: { key: string } }) => p.permission.key).sort()).toEqual([...role.permissions].sort());
    }
    const root = roles.find((r: { name: string }) => r.name === 'ADMIN');
    await admin.put(`/admin/roles/${root.id}/permissions`).send({ permissions: [] }).expect(400);
    await admin.put(`/admin/roles/${root.id}/permissions`).send({ permissions: ALL_PERMISSIONS }).expect(200);
    await admin.post('/admin/roles').send({ name: 'INVALID', permissions: ['not.a.permission'] }).expect(400);
    await admin.post('/admin/roles').send({ name: 'ADMIN', permissions: [] }).expect(409);
  });
  it('creates Roles, saves a Permission set, and checks live grants on the next request', async () => {
    const role = await createRole([P.PRODUCT_VIEW]); const u = await employee([role.name]); const c = await login(u.email);
    await c.get('/admin/products').expect(200); await c.get('/admin/orders').expect(403);
    await c.post('/admin/roles').send({ name: 'UNAUTHORIZED', permissions: [] }).expect(403);
    await c.put(`/admin/roles/${role.id}/permissions`).send({ permissions: ALL_PERMISSIONS }).expect(403);
    await c.get('/admin/staff').expect(403); await c.get(`/admin/staff/${u.id}/login-history`).expect(403); await c.get(`/admin/staff/${u.id}/audit`).expect(403);
    await admin.put(`/admin/roles/${role.id}/permissions`).send({ permissions: [P.ORDER_VIEW] }).expect(200);
    await c.get('/admin/products').expect(403); await c.get('/admin/orders').expect(200);
    expect((await c.get('/auth/me')).body.user.permissions).toEqual([P.ORDER_VIEW]);
    await admin.put(`/admin/roles/${role.id}/permissions`).send({ permissions: [] }).expect(200);
    await c.get('/admin/orders').expect(403);
    await t.client().get('/admin/roles').expect(401);
  });
  it('records successful, failed, disabled and unknown-email sign-ins without creating accounts', async () => {
    const u = await employee(['STORE']); const c = await login(u.email);
    await c.post('/auth/login').set('User-Agent', 'Failed browser').send({ email: u.email, password: 'WrongPassword123' }).expect(401);
    const unknown = `${uniq('unknown')}@test.local`; const before = await t.db.user.count();
    await t.client().post('/auth/login').set('User-Agent', 'Unknown browser').send({ email: unknown, password }).expect(401);
    expect(await t.db.user.count()).toBe(before);
    expect(await t.db.loginHistory.findFirst({ where: { email: unknown } })).toMatchObject({ userId: null, success: false, reason: 'UNKNOWN_EMAIL', userAgent: 'Unknown browser', ip: expect.any(String), createdAt: expect.any(Date) });
    const history = (await admin.get(`/admin/staff/${u.id}/login-history`).expect(200)).body;
    expect(history.total).toBe(2);
    expect(history.items).toEqual(expect.arrayContaining([expect.objectContaining({ success: true, reason: null, userAgent: 'Roles test browser', ip: expect.any(String), createdAt: expect.any(String) }), expect.objectContaining({ success: false, reason: 'INVALID_PASSWORD', userAgent: 'Failed browser' })]));
    const customer = `${uniq('customer')}@test.local`;
    await t.register(t.client(), { name: 'Customer Example', email: customer, password });
    await login(customer); await t.client().post('/auth/login').send({ email: customer, password: 'WrongPassword123' }).expect(401);
    expect(await t.db.loginHistory.count({ where: { email: customer } })).toBe(2);
  });
  it('lists only the selected Employee’s audit actions, guarded separately from Employee management', async () => {
    const role = await createRole([P.EMPLOYEE_MANAGE]); const u = await employee([role.name]); const c = await login(u.email);
    const created = (await c.post('/admin/roles').send({ name: uniq('AUDITED_').toUpperCase(), permissions: [] }).expect(201)).body;
    const result = (await admin.get(`/admin/staff/${u.id}/audit`).expect(200)).body;
    expect(result.items).toHaveLength(1); expect(result.items[0]).toMatchObject({ actorId: u.id, action: 'role.create', entityId: created.id });
    await c.get(`/admin/staff/${u.id}/login-history`).expect(200); await c.get(`/admin/staff/${u.id}/audit`).expect(403);
    await admin.get('/admin/staff/does-not-exist').expect(404);
  });
  it('deactivation deletes every session immediately and reactivation cannot resurrect them', async () => {
    const u = await employee(['STORE']); const a = await login(u.email); const b = await login(u.email);
    expect(await t.db.session.count({ where: { userId: u.id } })).toBe(2);
    await admin.put(`/admin/staff/${u.id}`).send({ roles: ['STORE'], status: 'DISABLED' }).expect(200);
    expect(await t.db.session.count({ where: { userId: u.id } })).toBe(0);
    await a.get('/account/addresses').expect(401); await b.get('/admin/products').expect(401);
    await t.client().post('/auth/login').send({ email: u.email, password }).expect(401);
    expect(await t.db.loginHistory.findFirst({ where: { userId: u.id, reason: 'DISABLED' } })).not.toBeNull();
    await admin.put(`/admin/staff/${u.id}`).send({ roles: ['STORE'], status: 'ACTIVE' }).expect(200);
    await a.get('/admin/products').expect(401); await b.get('/admin/products').expect(401);
    await (await login(u.email)).get('/admin/products').expect(200);
  });
  it('blocks own access changes and protects the last active Admin even against delegated managers', async () => {
    const me = (await admin.get('/auth/me')).body.user;
    await admin.put(`/admin/staff/${me.id}`).send({ roles: ['ADMIN'], status: 'DISABLED' }).expect(400);
    await admin.put(`/admin/staff/${me.id}`).send({ roles: ['STORE'] }).expect(400);
    const role = await createRole([P.EMPLOYEE_MANAGE]); const delegate = await employee([role.name]); const c = await login(delegate.email);
    await c.put(`/admin/staff/${me.id}`).send({ roles: ['ADMIN'], status: 'DISABLED' }).expect(400);
    await c.put(`/admin/staff/${me.id}`).send({ roles: ['MANAGER'] }).expect(400);
    const second = await employee(['ADMIN']);
    const responses = await Promise.all([c.put(`/admin/staff/${me.id}`).send({ roles: ['STORE'] }), c.put(`/admin/staff/${second.id}`).send({ roles: ['STORE'] })]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await t.db.user.count({ where: { isStaff: true, status: 'ACTIVE', roles: { some: { role: { name: 'ADMIN' } } } } })).toBe(1);
    await c.put(`/admin/staff/${me.id}`).send({ roles: ['ADMIN'] }).expect(200);
    await c.put(`/admin/staff/${second.id}`).send({ roles: ['STORE'] }).expect(200);
  });
});

/** Keys later migrations add: this test runs only the catalogue migration, so they are not granted yet. */
const LATER: string[] = [P.ORDER_OUTCOME_CHANGE, P.ACCOUNT_VIEW, P.ACCOUNT_MANAGE, P.PURCHASE_APPROVE];

it('migrates all legacy keys, custom grants and old-role Employees without stranding accounts', async () => {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect(); await c.query('BEGIN');
  try {
    await c.query('DELETE FROM "UserRole"; DELETE FROM "RolePermission"; DELETE FROM "Role"; DELETE FROM "Permission";');
    const mapping: Record<string, string[]> = {
      'dashboard.view': [P.DASHBOARD_VIEW], 'product.read': [P.PRODUCT_VIEW], 'product.write': [P.PRODUCT_EDIT], 'product.delete': [P.PRODUCT_DELETE], 'product.cost.view': [P.PRODUCT_COST], 'catalog.write': [P.CATALOG_EDIT], 'inventory.write': [P.ADJUSTMENT_APPROVE], 'order.read': [P.ORDER_VIEW], 'order.write': [P.ORDER_EDIT, P.ORDER_CONFIRM, P.ORDER_CANCEL, P.ORDER_CREATE], 'order.refund': [P.ORDER_REFUND], 'customer.read': [P.CUSTOMER_VIEW], 'customer.write': [P.CUSTOMER_EDIT], 'promotion.write': [P.PROMOTION_EDIT], 'content.write': [P.CONTENT_EDIT, P.BANNER_MANAGE], 'import.run': [P.IMPORT_RUN], 'report.view': [P.REPORT_VIEW], 'settings.write': [P.SETTINGS_EDIT, P.LOCATION_MANAGE], 'staff.manage': [P.EMPLOYEE_MANAGE], 'audit.view': [P.AUDIT_VIEW], 'request.manage': [P.REQUEST_MANAGE],
    };
    for (const key of Object.keys(mapping)) {
      await c.query('INSERT INTO "Permission" (id,key) VALUES ($1,$1);', [key]);
      await c.query('INSERT INTO "Role" (id,name) VALUES ($1,$1)', [`CUSTOM:${key}`]);
      await c.query('INSERT INTO "RolePermission" ("roleId","permissionId") VALUES ($1,$2)', [`CUSTOM:${key}`, key]);
    }
    const transitions = { SUPER_ADMIN: 'ADMIN', ADMIN: 'STORE_ADMIN', MANAGER: 'MANAGER', PRODUCT_MANAGER: 'STORE', ORDER_MANAGER: 'ORDER_TEAM', CUSTOMER_SUPPORT: 'ORDER_TEAM' };
    for (const name of Object.keys(transitions)) {
      await c.query('INSERT INTO "Role" (id,name) VALUES ($1,$1)', [name]);
      await c.query('INSERT INTO "User" (id,email,name,"isStaff","updatedAt") VALUES ($1,$2,$1,true,now())', [`legacy:${name}`, `legacy-${name}@test.local`]);
      await c.query('INSERT INTO "UserRole" ("userId","roleId") VALUES ($1,$2)', [`legacy:${name}`, name]);
    }
    // The old ADMIN role held every old key except staff.manage.
    for (const key of Object.keys(mapping)) if (key !== 'staff.manage') await c.query('INSERT INTO "RolePermission" ("roleId","permissionId") VALUES (\'ADMIN\',$1)', [key]);
    await c.query(readFileSync(new URL('../prisma/migrations/20261213190000_permission_catalogue/migration.sql', import.meta.url), 'utf8'));
    expect((await c.query('SELECT key FROM "Permission"')).rows.map((p) => p.key).sort()).toEqual(ALL_PERMISSIONS.filter((k) => !LATER.includes(k)).sort());
    for (const [old, expected] of Object.entries(mapping)) {
      const grants = await c.query('SELECT p.key FROM "RolePermission" rp JOIN "Permission" p ON p.id=rp."permissionId" WHERE rp."roleId"=$1', [`CUSTOM:${old}`]);
      expect(grants.rows.map((p) => p.key).sort()).toEqual([...expected].sort());
    }
    for (const [old, next] of Object.entries(transitions)) {
      expect((await c.query('SELECT r.name FROM "UserRole" ur JOIN "Role" r ON r.id=ur."roleId" WHERE ur."userId"=$1', [`legacy:${old}`])).rows).toEqual([{ name: next }]);
    }
    const oldAdminKeys = (await c.query('SELECT p.key FROM "UserRole" ur JOIN "RolePermission" rp ON rp."roleId"=ur."roleId" JOIN "Permission" p ON p.id=rp."permissionId" WHERE ur."userId"=\'legacy:ADMIN\'')).rows.map((p) => p.key);
    const oldAdminExpected = Object.entries(mapping).filter(([old]) => old !== 'staff.manage').flatMap(([, next]) => next);
    expect([...oldAdminKeys].sort()).toEqual([...new Set(oldAdminExpected)].sort());
    expect(oldAdminKeys).toEqual(expect.arrayContaining([P.SETTINGS_EDIT, P.LOCATION_MANAGE, P.AUDIT_VIEW, P.ORDER_REFUND]));
    expect(oldAdminKeys).not.toContain(P.EMPLOYEE_MANAGE);
    expect((await c.query('SELECT name, description FROM "Role" WHERE name = \'STORE_ADMIN\'')).rows).toEqual([{ name: 'STORE_ADMIN', description: 'Full store access except Employee management (migrated from the old Admin role)' }]);
    expect(Object.keys(DEFAULT_ROLES)).not.toContain('STORE_ADMIN');
    for (const [name, role] of Object.entries(DEFAULT_ROLES)) {
      const grants = await c.query('SELECT p.key FROM "RolePermission" rp JOIN "Permission" p ON p.id=rp."permissionId" JOIN "Role" r ON r.id=rp."roleId" WHERE r.name=$1', [name]);
      expect(grants.rows.map((p) => p.key).sort()).toEqual(role.permissions.filter((k) => !LATER.includes(k)).sort());
    }
    expect((await c.query('SELECT name FROM "Role" WHERE name IN (\'SUPER_ADMIN\',\'PRODUCT_MANAGER\',\'ORDER_MANAGER\',\'CUSTOMER_SUPPORT\')')).rows).toEqual([]);
  } finally { await c.query('ROLLBACK'); await c.end(); }
});
