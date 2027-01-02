import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const dayAt = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const today = dayAt(0);
interface Wallet { id: string; name: string; balance: string; locked: boolean; closedThrough: string | null; defaultForMethod: string | null }
const input = (o: Record<string, unknown> = {}) => ({ name: uniq('AC Wallet '), type: 'CASH', openingBalance: '1000', openingDate: dayAt(-30), ...o });
const wallet = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/accounts/wallets').send(input(o)).expect(201)).body as Wallet;
const read = async (id: string) => (await admin.get(`/admin/accounts/wallets/${id}`).expect(200)).body as Wallet;
const move = (from: Wallet, to: Wallet, o: Record<string, unknown> = {}) => admin.post('/admin/accounts/transfers').send({ fromAccountId: from.id, toAccountId: to.id, amount: '100', ...o });
const staff = async (roles: string[]): Promise<TestClient> => {
  const email = `${uniq('ac')}@test.local`;
  await admin.post('/admin/staff').send({ name: 'AC Staff', phone: '01700000000', joiningDate: '2024-01-01', email, password, roles }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
let accounts: TestClient; let manager: TestClient; let store: TestClient;
beforeAll(async () => { [accounts, manager, store] = [await staff(['ACCOUNTS']), await staff(['MANAGER']), await staff(['STORE'])]; });
afterAll(async () => { await t.app.close(); });

describe('Wallets', () => {
  it('starts at the opening balance, keeps names unique, and hands a default method over', async () => {
    const a = await wallet({ openingBalance: '-250.75', defaultForMethod: 'NAGAD' });
    expect(a).toMatchObject({ balance: '-250.75', locked: false, defaultForMethod: 'NAGAD' });
    expect((await admin.post('/admin/accounts/wallets').send(input({ name: a.name })).expect(400)).body.errors[0].path).toBe('name');
    const b = await wallet({ defaultForMethod: 'NAGAD' });
    expect(b.defaultForMethod).toBe('NAGAD'); expect((await read(a.id)).defaultForMethod).toBeNull();
    expect((await admin.post('/admin/accounts/wallets').send(input({ openingDate: dayAt(1) })).expect(400)).body.errors[0].path).toBe('openingDate');
    await admin.delete(`/admin/accounts/wallets/${a.id}`).expect(204); await admin.get(`/admin/accounts/wallets/${a.id}`).expect(404);
    await admin.put(`/admin/accounts/wallets/${b.id}`).send(input({ name: b.name })).expect(200);
  });

  it('locks the opening balance once money moved; an adjustment is its own row, and only an empty wallet is deactivated', async () => {
    const [a, b] = [await wallet(), await wallet({ openingBalance: '0' })];
    await move(a, b).expect(201);
    expect((await admin.put(`/admin/accounts/wallets/${a.id}`).send(input({ name: a.name, openingBalance: '5' })).expect(400)).body.errors[0].path).toBe('openingBalance');
    await admin.delete(`/admin/accounts/wallets/${a.id}`).expect(409);
    expect((await admin.post(`/admin/accounts/wallets/${a.id}/opening-adjustment`).send({ amount: '-0.10', note: 'Miscounted' }).expect(201)).body.balance).toBe('899.90');
    await admin.post(`/admin/accounts/wallets/${a.id}/opening-adjustment`).send({ amount: '5' }).expect(400);
    expect((await admin.put(`/admin/accounts/wallets/${a.id}`).send(input({ name: a.name, isActive: false })).expect(400)).body.errors[0].path).toBe('isActive');
    await move(a, b, { amount: '899.90' }).expect(201);
    await admin.put(`/admin/accounts/wallets/${a.id}`).send(input({ name: a.name, isActive: false })).expect(200);
    await move(b, a).expect(400);
  });
});

describe('Transfers', () => {
  it('writes both sides and the fee at once, and a reversal puts everything back once', async () => {
    const [a, b] = [await wallet(), await wallet({ openingBalance: '0', type: 'MFS' })];
    const x = (await move(a, b, { amount: '333.33', fee: '6.17', reference: 'TRX1' }).expect(201)).body;
    expect([(await read(a.id)).balance, (await read(b.id)).balance]).toEqual(['660.50', '333.33']);
    await admin.post(`/admin/accounts/transfers/${x.id}/reverse`).send({}).expect(400);
    const both = await Promise.all([1, 2].map(() => admin.post(`/admin/accounts/transfers/${x.id}/reverse`).send({ note: 'Wrong wallet' })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect([(await read(a.id)).balance, (await read(b.id)).balance]).toEqual(['1000.00', '0.00']);
    const reversal = both.find((r) => r.status === 201)!.body;
    expect(reversal).toMatchObject({ reversalOfId: x.id, from: { id: b.id }, to: { id: a.id } });
    await admin.post(`/admin/accounts/transfers/${reversal.id}/reverse`).send({ note: 'Again' }).expect(409);
    expect(await t.db.accountTransaction.count({ where: { referenceType: 'transfer', referenceId: x.id } })).toBe(6); // nothing is deleted
    expect((await t.db.auditLog.findMany({ where: { entityType: 'AccountTransfer', entityId: x.id }, orderBy: { createdAt: 'asc' } })).map((l) => l.action)).toEqual(['account.transfer', 'account.transfer.reverse']);
  });

  it('refuses the same wallet, a future day, a day before the opening date and a zero amount', async () => {
    const [a, b] = [await wallet({ openingDate: today }), await wallet()];
    await move(a, a).expect(400); await move(a, b, { transferredAt: dayAt(1) }).expect(400); await move(a, b, { transferredAt: dayAt(-1) }).expect(400); await move(a, b, { amount: '0' }).expect(400);
    expect((await read(a.id)).locked).toBe(false);
  });

  it('survives opposite transfers at the same moment', async () => {
    const [a, b] = [await wallet(), await wallet()];
    const r = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? move(a, b, { amount: '10' }) : move(b, a, { amount: '7.5' }))));
    expect(r.every((x) => x.status === 201)).toBe(true);
    expect([(await read(a.id)).balance, (await read(b.id)).balance]).toEqual(['987.50', '1012.50']);
  });
});

describe('Cashbook', () => {
  it('opening + in - out = closing for the days asked, and a filter never changes the running balance', async () => {
    const [a, b] = [await wallet(), await wallet({ openingBalance: '0' })];
    await move(a, b, { amount: '200', transferredAt: dayAt(-5), reference: 'OLD' }).expect(201);
    await move(a, b, { amount: '50.05', transferredAt: dayAt(-2), fee: '1', reference: 'MID' }).expect(201);
    await move(b, a, { amount: '20' }).expect(201);
    const at = (q: object) => admin.get(`/admin/accounts/wallets/${a.id}/statement`).query(q).expect(200).then((r) => r.body);
    const s = await at({ from: dayAt(-3), to: today });
    expect(s).toMatchObject({ opening: '800.00', opened: '0.00', moneyIn: '20.00', moneyOut: '51.05', closing: '768.95', total: 3, wallet: { balance: '768.95' } });
    expect(s.items.map((x: { balance: string }) => x.balance)).toEqual(['749.95', '748.95', '768.95']);
    const only = await at({ from: dayAt(-3), to: today, category: 'TRANSFER_FEE' });
    expect(only).toMatchObject({ closing: '768.95', filtered: { moneyIn: '0.00', moneyOut: '1.00' }, total: 1 }); expect(only.items[0].balance).toBe('748.95');
    expect((await at({ from: dayAt(-3), to: today, q: 'mid' })).total).toBe(2);
    expect((await at({ from: dayAt(-40), to: today }))).toMatchObject({ opening: '0.00', opened: '1000.00', closing: '768.95', total: 5 });
    expect((await at({ from: dayAt(-3), to: today, perPage: 1, page: 3 })).items).toHaveLength(1);
    const csv = (await admin.get('/admin/accounts/cashbook/export.csv').query({ accountId: a.id, from: dayAt(-3), to: today }).expect(200)).text.replace(/^\ufeff/, '').trim().split('\r\n');
    expect(csv).toHaveLength(6); expect(csv[1]).toContain('800.00'); expect(csv[5]).toContain('768.95');
    const all = (await admin.get('/admin/accounts/cashbook').query({ from: dayAt(-3), to: today }).expect(200)).body;
    const total = (await t.db.financialAccount.findMany()).length && (await admin.get('/admin/accounts/overview').expect(200)).body;
    expect(all.closing).toBe(total.walletTotal);
    expect(total).toMatchObject({ closings: { month: expect.any(Number) }, receivables: { aging: expect.any(Array), credit: expect.any(String) }, payables: { top: expect.any(Array), totalPaid: expect.any(String) }, expenses: { byCategory: expect.any(Array) }, profit: { fees: expect.any(String), stockLoss: expect.any(String) } });
  });
  it('the month\'s cash flow agrees with the cashbook, for all wallets and for one', async () => {
    const a = await wallet(); const today = dayAt(0); const from = `${today.slice(0, 8)}01`;
    for (const accountId of [undefined, a.id]) {
      const book = (await admin.get('/admin/accounts/cashbook').query({ from, to: today, accountId }).expect(200)).body; const f = (await admin.get('/admin/accounts/cash-flow').query({ accountId }).expect(200)).body;
      expect(f).toMatchObject({ from, to: today, opening: book.opening, opened: book.opened, moneyIn: book.moneyIn, moneyOut: book.moneyOut, closing: book.closing });
      expect(f.days).toHaveLength(Number(today.slice(8))); expect(f.days.at(-1).balance).toBe(book.closing);
      const sum = (k: string) => f.days.reduce((n: number, d: Record<string, string>) => n + Number(d[k]), 0); expect(sum('moneyIn')).toBeCloseTo(Number(book.moneyIn)); expect(sum('moneyOut')).toBeCloseTo(Number(book.moneyOut));
    }
  });
});

describe('Daily closing', () => {
  it('records the count, locks the day, posts the difference only when asked, and reopens the last day only', async () => {
    const [a, b] = [await wallet(), await wallet()];
    const close = (o: object) => admin.post('/admin/accounts/closings').send({ accountId: a.id, day: dayAt(-1), countedBalance: '1000', ...o });
    expect((await admin.get('/admin/accounts/closings/expected').query({ accountId: a.id, day: dayAt(-1) }).expect(200)).body.expectedBalance).toBe('1000.00');
    await close({ day: dayAt(1) }).expect(400);
    const first = (await close({ day: dayAt(-3) }).expect(201)).body; expect(first).toMatchObject({ difference: '0.00', posted: false });
    expect((await close({ countedBalance: '990' }).expect(400)).body.errors[0].path).toBe('note');
    const c = (await close({ countedBalance: '990', note: 'Short', postDifference: true }).expect(201)).body;
    expect(c).toMatchObject({ expectedBalance: '1000.00', difference: '-10.00', posted: true }); expect(await read(a.id)).toMatchObject({ balance: '990.00', closedThrough: dayAt(-1) });
    await close({}).expect(400);
    await move(a, b, { transferredAt: dayAt(-1) }).expect(409); await move(b, a, { transferredAt: dayAt(-2) }).expect(409);
    expect((await read(b.id)).balance).toBe('1000.00'); // the other side rolled back
    await move(a, b).expect(201);
    await admin.post(`/admin/accounts/closings/${first.id}/reopen`).send({ note: 'x' }).expect(409);
    await admin.post(`/admin/accounts/closings/${c.id}/reopen`).send({}).expect(400);
    await admin.post(`/admin/accounts/closings/${c.id}/reopen`).send({ note: 'Recount' }).expect(201);
    expect(await read(a.id)).toMatchObject({ balance: '900.00', closedThrough: dayAt(-3) });
    await admin.post(`/admin/accounts/closings/${c.id}/reopen`).send({ note: 'x' }).expect(409);
    expect((await close({}).expect(201)).body.expectedBalance).toBe('1000.00');
    expect((await admin.get('/admin/accounts/closings').query({ accountId: a.id }).expect(200)).body.total).toBe(3); // the reopened one stays as history
  });

  it('lets only one of two closings of the same day in', async () => {
    const a = await wallet();
    const r = await Promise.all([1, 2].map(() => admin.post('/admin/accounts/closings').send({ accountId: a.id, day: today, countedBalance: '1000' })));
    expect(r.map((x) => x.status).sort()).toEqual([201, 400]);
  });
});

describe('Permissions', () => {
  it('Accounts manages, Managers read, others see names only, nobody anonymous', async () => {
    const [a, b] = [await wallet(), await wallet()];
    await accounts.post('/admin/accounts/transfers').send({ fromAccountId: a.id, toAccountId: b.id, amount: '1' }).expect(201);
    await manager.get('/admin/accounts/wallets').expect(200); await manager.post('/admin/accounts/wallets').send(input()).expect(403);
    await manager.post('/admin/accounts/closings').send({ accountId: a.id, day: today, countedBalance: '1' }).expect(403);
    await store.get('/admin/accounts/wallets').expect(403); await store.get('/admin/accounts/overview').expect(403);
    const o = (await store.get('/admin/accounts/options').expect(200)).body; expect(Object.keys(o[0]).sort()).toEqual(['defaultForMethod', 'id', 'name', 'type']);
    await t.client().get('/admin/accounts/options').expect(401);
    expect((await manager.get('/admin/accounts/overview').expect(200)).body).toMatchObject({ receivables: expect.any(Object), payables: expect.any(Object), expenses: expect.any(Object), profit: expect.any(Object) });
  });
});
