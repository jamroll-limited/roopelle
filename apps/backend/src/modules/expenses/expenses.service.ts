import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { BUDGET_WARN_PERCENT, COURIER_CATEGORY_DEFAULTS, fromMinor, toMinor, type BudgetMonthDTO, type BudgetRowDTO, type ExpenseMonthDTO, type ExpenseStatus, type MoneyMethod, type RecurringExpenseDTO, type RecurringExpenseInput } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { closedThrough, momentOf, postAccountTx, reverseAccountTx } from '../accounts/post.js';
import { dhakaDay, fieldError } from '../purchases/purchases.service.js';
import { paged, slice, type Paging } from '../reports/range.js';

export const CATEGORIES_KEY = 'expense.categories';
export const THRESHOLD_KEY = 'expenses.approvalThreshold';
export const COURIER_KEY = 'expense.courierCategories';
export const expenseCategoriesSchema = z.array(z.string().trim().min(1).max(60)).min(1, 'Keep at least one category').max(30).refine((l) => new Set(l.map((c) => c.toLowerCase())).size === l.length, 'A category is listed twice');
/** `paymentMethod` and `accountId`: undefined when the caller did not say (an edit keeps what was there), null for none. */
export type ExpenseInput = { category: string; amount: string; date: string; paidBy: string; note: string | null; paymentMethod?: MoneyMethod | null; accountId?: string | null };
export interface ExpenseFilter { q?: string; category?: string; from?: string; to?: string; status?: ExpenseStatus; method?: MoneyMethod; accountId?: string }
export interface ExpensePolicy { approvalThreshold: string | null; courierCategories: string[] }

const name = { select: { name: true } } as const;
const include = { createdBy: name, updatedBy: name, decidedBy: name, account: { select: { id: true, name: true } } } satisfies Prisma.ExpenseInclude;
const recurringInclude = { account: { select: { id: true, name: true } } } satisfies Prisma.RecurringExpenseInclude;
type Row = Prisma.ExpenseGetPayload<{ include: typeof include }>;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const minor = (d: Prisma.Decimal) => toMinor(d.toFixed(2));
/** The current Bangladesh calendar month, as YYYY-MM. */
const currentMonth = () => dhakaDay(new Date()).slice(0, 7);
const monthOf = (d: Date) => iso(d).slice(0, 7);
const lastDay = (m: string) => { const [y, n] = m.split('-').map(Number); return iso(new Date(Date.UTC(y!, n!, 0))); };

/** The current month so far as a pair of days: the default range of both reports. */
export function thisMonth() { const today = dhakaDay(new Date()); return { from: `${today.slice(0, 7)}-01`, to: today }; }

/** `receipt` is the file name the admin image route serves; the storage key never leaves the server. `editable` is false once the month has closed. */
const view = ({ receiptKey, createdBy, updatedBy, decidedBy, amount, date, recurringId, recurringMonth: _m, deletedById: _d, deletedAt: _a, deleteReason: _r, ...e }: Row, isOpen: (month: string) => boolean) => ({
  ...e, amount: amount.toFixed(2), date: iso(date), receipt: receiptKey ? receiptKey.split('/').pop()! : null, createdByName: createdBy?.name ?? null, updatedByName: updatedBy?.name ?? null, decidedByName: decidedBy?.name ?? null, recurring: !!recurringId, editable: isOpen(monthOf(date)),
});

/**
 * Expenses: money the shop spends that is not stock. Created, edited, approved and deleted only while the Expense's date is in an open month, so a closed month's
 * totals never move. One above the approval limit waits: it reaches a wallet and the reports only when it is approved. A deleted one keeps its row.
 */
@Injectable()
export class ExpensesService {
  constructor(private readonly db: PrismaService, private readonly storage: StorageService, private readonly audit: AuditService) {}

  /* ---------- Settings ---------- */

  private async setting(key: string) { return (await this.db.setting.findUnique({ where: { key } }))?.value; }

  /** The categories in App settings. Edited there, so a missing or malformed value is simply an empty list. */
  async categories(): Promise<string[]> {
    const v = await this.setting(CATEGORIES_KEY);
    return Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string') : [];
  }

  private async put(key: string, value: Prisma.InputJsonValue, actorId: string, ip?: string) {
    const before = await this.db.setting.findUnique({ where: { key } });
    const s = await this.db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    await this.audit.log(actorId, 'setting.update', 'Setting', key, before, s, ip);
  }

  /** Own route and audit row because Accounts holds `expense.manage` but not `settings.edit`. */
  async saveCategories(categories: string[], actorId: string, ip?: string) { await this.put(CATEGORIES_KEY, categories, actorId, ip); return categories; }

  async policy(): Promise<ExpensePolicy> {
    const [limit, couriers] = await Promise.all([this.setting(THRESHOLD_KEY), this.setting(COURIER_KEY)]);
    return {
      approvalThreshold: (typeof limit === 'string' || typeof limit === 'number') && /^\d{1,10}(\.\d{1,2})?$/.test(String(limit)) ? fromMinor(toMinor(String(limit))) : null,
      courierCategories: Array.isArray(couriers) ? couriers.filter((c): c is string => typeof c === 'string') : COURIER_CATEGORY_DEFAULTS,
    };
  }

  async savePolicy(p: ExpensePolicy, actorId: string, ip?: string) {
    await this.put(THRESHOLD_KEY, p.approvalThreshold ?? '', actorId, ip);
    await this.put(COURIER_KEY, p.courierCategories, actorId, ip);
    return this.policy();
  }

  /* ---------- Months ---------- */

  /** Whether a month takes changes: what somebody set by hand, else only the current month. A month that has not begun is never open. */
  private async openMonths(db: Tx | PrismaService = this.db) {
    const set = new Map((await db.expenseMonth.findMany({ select: { month: true, isOpen: true } })).map((m) => [m.month, m.isOpen]));
    const now = currentMonth();
    return (m: string) => m <= now && (set.get(m) ?? m === now);
  }

  /** Held to the end of the transaction. Everybody who changes an Expense shares it; closing a month takes it alone, so nothing slips in while it closes. */
  private async monthLock(tx: Tx, alone = false) {
    if (alone) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('expense-months'))`;
    else await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('expense-months'))`;
  }

  async months(): Promise<ExpenseMonthDTO[]> {
    const [open, rows, first] = await Promise.all([this.openMonths(), this.db.expenseMonth.findMany({ include: { changedBy: name } }), this.db.expense.aggregate({ _min: { date: true } })]);
    const by = new Map(rows.map((r) => [r.month, r])); const now = currentMonth(); const out: ExpenseMonthDTO[] = [];
    // From the current month back to the first Expense, two years at most; months somebody set are always listed.
    const from = [first._min.date ? monthOf(first._min.date) : now, now].sort()[0]!;
    for (let i = 0, m = now; i < 24 && m >= from; i++) { out.push(row(m)); m = iso(new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 2, 1))).slice(0, 7); }
    for (const r of rows) if (!out.some((o) => o.month === r.month)) out.push(row(r.month));
    return out.sort((a, b) => b.month.localeCompare(a.month));
    function row(m: string): ExpenseMonthDTO { const r = by.get(m); return { month: m, open: open(m), changedBy: r?.changedBy?.name ?? null, changedAt: r?.changedAt.toISOString() ?? null, reason: r?.reason ?? null }; }
  }

  async setMonth(month: string, open: boolean, note: string | null, actorId: string, ip?: string) {
    if (month > currentMonth()) throw fieldError('month', 'That month has not begun');
    await this.db.$transaction(async (tx) => {
      await this.monthLock(tx, true);
      if ((await this.openMonths(tx))(month) === open) throw new ConflictException(open ? 'This month is already open' : 'This month is already closed');
      if (!open) {
        const waiting = await tx.expense.count({ where: { status: 'PENDING_APPROVAL', deletedAt: null, date: { gte: utc(`${month}-01`), lte: utc(lastDay(month)) } } });
        if (waiting) throw new ConflictException(`${waiting} ${waiting === 1 ? 'expense of this month still waits' : 'expenses of this month still wait'} for approval. Approve or reject first`);
      }
      const data = { isOpen: open, reason: note, changedById: actorId, changedAt: new Date() };
      await tx.expenseMonth.upsert({ where: { month }, create: { month, ...data }, update: data });
    });
    await this.audit.log(actorId, open ? 'expense.month.reopen' : 'expense.month.close', 'ExpenseMonth', month, { open: !open }, { open, note }, ip);
    return this.months();
  }

  /* ---------- Writing ---------- */

  private async check(b: ExpenseInput, isOpen: (m: string) => boolean, kept?: string) {
    if (b.category !== kept && !(await this.categories()).includes(b.category)) throw fieldError('category', 'Choose a category from the list in App settings');
    if (b.category !== kept && (await this.policy()).courierCategories.some((c) => c.toLowerCase() === b.category.toLowerCase())) throw fieldError('category', 'Net profit already takes courier fees from the Pathao payouts, so they are not entered as an expense');
    if (b.date > dhakaDay(new Date())) throw fieldError('date', 'The expense date cannot be in the future');
    if (!isOpen(b.date.slice(0, 7))) throw fieldError('date', `${b.date.slice(0, 7)} is closed: choose a date in an open month`);
  }

  private async waits(amount: string) { const { approvalThreshold: t } = await this.policy(); return t !== null && toMinor(amount) > toMinor(t); }

  /** Takes an approved Expense out of the wallet somebody chose, or the default one of its method. Returns the wallet it reached. */
  private async post(tx: Tx, e: { id: string; amount: Prisma.Decimal; date: Date; category: string; paidBy: string; paymentMethod: MoneyMethod | null }, accountId: string | null | undefined, actorId: string) {
    const posted = await postAccountTx(tx, { accountId, method: e.paymentMethod, direction: 'OUT', category: 'EXPENSE', amount: minor(e.amount), referenceType: 'expense', referenceId: e.id, referenceNumber: e.category, note: `${e.category}, paid by ${e.paidBy}`, occurredAt: momentOf(iso(e.date)), actorId });
    return posted?.accountId ?? null;
  }

  /** Locks an Expense that can still be changed. */
  private async lock(tx: Tx, id: string) {
    await this.monthLock(tx);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Expense" WHERE id = ${id} FOR UPDATE`);
    const e = await tx.expense.findFirst({ where: { id, deletedAt: null }, include });
    if (!e) throw new NotFoundException('Expense not found');
    const isOpen = await this.openMonths(tx);
    if (!isOpen(monthOf(e.date))) throw new ConflictException('This Expense is in a closed month and can no longer be changed');
    return { e, isOpen };
  }

  async create(b: ExpenseInput, receipt: Buffer | undefined, actorId: string, ip?: string, recurring?: { recurringId: string; recurringMonth: string }) {
    await this.check(b, await this.openMonths());
    const waits = await this.waits(b.amount);
    const receiptKey = receipt ? (await this.storage.putImage(receipt, 'expenses')).storageKey : null;
    try {
      const e = await this.db.$transaction(async (tx) => {
        await this.monthLock(tx);
        const isOpen = await this.openMonths(tx);
        if (!isOpen(b.date.slice(0, 7))) throw fieldError('date', 'This month was just closed');
        if (b.accountId && !(await tx.financialAccount.count({ where: { id: b.accountId, isActive: true } }))) throw fieldError('accountId', 'Choose an active wallet');
        const made = await tx.expense.create({ data: { ...b, ...recurring, date: utc(b.date), receiptKey, status: waits ? 'PENDING_APPROVAL' : 'APPROVED', createdById: actorId, updatedById: actorId } });
        const accountId = waits ? made.accountId : await this.post(tx, made, b.accountId, actorId);
        return view(await tx.expense.update({ where: { id: made.id }, data: { accountId }, include }), isOpen);
      });
      await this.audit.log(actorId, 'expense.create', 'Expense', e.id, undefined, e, ip);
      return e;
    } catch (err) {
      if (receiptKey) await this.storage.remove(receiptKey).catch(() => undefined);
      throw err;
    }
  }

  /**
   * A new photo replaces the old one; without one the receipt stays. A change of amount, day, method or wallet puts the wallet money back with an opposite row and
   * takes it out again. Raising the amount above the limit, or correcting a rejected Expense, asks for approval like a new one.
   */
  async update(id: string, b: ExpenseInput, receipt: Buffer | undefined, actorId: string, ip?: string) {
    const seen = await this.db.expense.findFirst({ where: { id, deletedAt: null }, select: { category: true, date: true } });
    if (!seen) throw new NotFoundException('Expense not found');
    const open = await this.openMonths();
    if (!open(monthOf(seen.date))) throw new ConflictException('This Expense is in a closed month and can no longer be changed');
    await this.check(b, open, seen.category);
    const over = await this.waits(b.amount);
    const newKey = receipt ? (await this.storage.putImage(receipt, 'expenses')).storageKey : null;
    try {
      const { before, after, oldKey } = await this.db.$transaction(async (tx) => {
        const { e: old, isOpen } = await this.lock(tx, id);
        if (!isOpen(b.date.slice(0, 7))) throw fieldError('date', 'This month was just closed');
        const method = b.paymentMethod === undefined ? old.paymentMethod : b.paymentMethod;
        // Without a wallet in the request, a changed method goes to that method's default wallet; otherwise the wallet stays.
        const wanted = b.accountId === undefined ? (method === old.paymentMethod ? old.accountId : null) : b.accountId;
        if (wanted && wanted !== old.accountId && !(await tx.financialAccount.count({ where: { id: wanted, isActive: true } }))) throw fieldError('accountId', 'Choose an active wallet');
        const defaultWallet = !wanted && method ? await tx.financialAccount.findFirst({ where: { defaultForMethod: method, isActive: true }, select: { id: true } }) : null;
        const effectiveAccountId = wanted ?? defaultWallet?.id ?? null;
        const raised = toMinor(b.amount) > minor(old.amount);
        const status: ExpenseStatus = old.status === 'APPROVED' && !(over && raised) ? 'APPROVED' : over ? 'PENDING_APPROVAL' : 'APPROVED';
        const moved = toMinor(b.amount) !== minor(old.amount) || b.date !== iso(old.date) || method !== old.paymentMethod || effectiveAccountId !== old.accountId || status !== old.status;
        if (moved && old.status === 'APPROVED') {
          // Match the original posting day when still open so historical daily balances & closings never double-deduct.
          const orig = await tx.accountTransaction.findFirst({ where: { referenceType: 'expense', referenceId: id, reversalOfId: null, reversedBy: null }, select: { accountId: true, occurredAt: true } });
          const origDay = orig ? dhakaDay(orig.occurredAt) : null;
          const closed = orig ? await closedThrough(tx, orig.accountId) : null;
          const occurredAt = orig && (!closed || origDay! > closed) ? orig.occurredAt : undefined;
          await reverseAccountTx(tx, { referenceType: 'expense', referenceId: id, note: 'Expense changed', actorId, occurredAt });
        }
        const row = await tx.expense.update({ where: { id }, data: {
          category: b.category, amount: b.amount, date: utc(b.date), paidBy: b.paidBy, note: b.note, paymentMethod: method, accountId: moved ? wanted : old.accountId, status, ...(newKey ? { receiptKey: newKey } : {}), updatedById: actorId,
          ...(status !== old.status ? { decidedById: null, decidedAt: null, rejectReason: null } : {}),
        } });
        const accountId = moved && status === 'APPROVED' ? await this.post(tx, row, wanted, actorId) : row.accountId;
        return { before: view(old, isOpen), oldKey: old.receiptKey, after: view(await tx.expense.update({ where: { id }, data: { accountId }, include }), isOpen) };
      });
      await this.audit.log(actorId, 'expense.update', 'Expense', id, before, after, ip);
      if (newKey && oldKey) await this.storage.remove(oldKey).catch(() => undefined);
      return after;
    } catch (err) {
      if (newKey) await this.storage.remove(newKey).catch(() => undefined);
      throw err;
    }
  }

  /** Approves or rejects a waiting Expense. Whoever holds `expense.manage` may approve one they entered; the audit log shows both names. */
  async decide(id: string, d: { approve: true; accountId?: string } | { approve: false; reason: string }, actorId: string, ip?: string) {
    const e = await this.db.$transaction(async (tx) => {
      const { e: old, isOpen } = await this.lock(tx, id);
      if (old.status !== 'PENDING_APPROVAL') throw new ConflictException(`This expense is already ${old.status.toLowerCase()}`);
      const accountId = d.approve ? await this.post(tx, old, d.accountId ?? old.accountId, actorId) : old.accountId;
      return view(await tx.expense.update({ where: { id }, include, data: { status: d.approve ? 'APPROVED' : 'REJECTED', accountId, decidedById: actorId, decidedAt: new Date(), rejectReason: d.approve ? null : d.reason } }), isOpen);
    });
    await this.audit.log(actorId, d.approve ? 'expense.approve' : 'expense.reject', 'Expense', id, { status: 'PENDING_APPROVAL' }, { status: e.status, amount: e.amount, accountId: e.account?.id, ownEntry: e.createdById === actorId, reason: e.rejectReason }, ip);
    return e;
  }

  async remove(id: string, reason: string | null, actorId: string, ip?: string) {
    const { old, key } = await this.db.$transaction(async (tx) => {
      const { e, isOpen } = await this.lock(tx, id);
      await reverseAccountTx(tx, { referenceType: 'expense', referenceId: id, note: `Expense deleted${reason ? `: ${reason}` : ''}`, actorId });
      await tx.expense.update({ where: { id }, data: { deletedAt: new Date(), deletedById: actorId, deleteReason: reason, receiptKey: null } });
      return { old: view(e, isOpen), key: e.receiptKey };
    });
    await this.audit.log(actorId, 'expense.delete', 'Expense', id, old, reason ? { reason } : undefined, ip);
    if (key) await this.storage.remove(key).catch(() => undefined);
  }

  /* ---------- Reading ---------- */

  async list(f: ExpenseFilter, p: Paging | null) {
    const where: Prisma.ExpenseWhereInput = {
      deletedAt: null, category: f.category, status: f.status, paymentMethod: f.method, accountId: f.accountId,
      date: f.from || f.to ? { gte: f.from ? utc(f.from) : undefined, lte: f.to ? utc(f.to) : undefined } : undefined,
      OR: f.q ? [{ paidBy: { contains: f.q, mode: 'insensitive' } }, { note: { contains: f.q, mode: 'insensitive' } }] : undefined,
    };
    const sumWhere = f.status ? where : { ...where, status: { not: 'REJECTED' as const } };
    const [isOpen, count, sum, waiting, rows] = await Promise.all([
      this.openMonths(),
      this.db.expense.count({ where }),
      this.db.expense.aggregate({ where: sumWhere, _sum: { amount: true } }),
      this.db.expense.aggregate({ where: { ...where, status: 'PENDING_APPROVAL' }, _count: true, _sum: { amount: true } }),
      this.db.expense.findMany({ where, include, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], ...slice(p) }),
    ]);
    const list = paged(rows.map((r) => view(r, isOpen)), count, p);
    return { ...list, totalPages: p ? list.totalPages : 1, totalAmount: (sum._sum.amount ?? new Prisma.Decimal(0)).toFixed(2), waiting: { count: waiting._count, amount: (waiting._sum.amount ?? new Prisma.Decimal(0)).toFixed(2) } };
  }

  /** Approved Expenses by category between two Bangladesh days inclusive (the Expense date). Net profit and the budgets read their figures from here too. */
  async report(from: string, to: string) {
    const groups = await this.db.expense.groupBy({ by: ['category'], where: { status: 'APPROVED', deletedAt: null, date: { gte: utc(from), lte: utc(to) } }, _sum: { amount: true }, _count: { _all: true } });
    const rows = groups.map((g) => ({ category: g.category, count: g._count._all, total: (g._sum.amount ?? new Prisma.Decimal(0)).toFixed(2) })).sort((a, b) => toMinor(b.total) - toMinor(a.total) || a.category.localeCompare(b.category));
    return { from, to, rows, totals: { count: rows.reduce((n, r) => n + r.count, 0), total: fromMinor(rows.reduce((n, r) => n + toMinor(r.total), 0)) } };
  }

  /** Receipts are private to staff; /media does not serve this folder. */
  async receipt(file: string) {
    return this.storage.read(`public/expenses/${file}`).catch(() => { throw new NotFoundException(); });
  }

  /* ---------- Budgets ---------- */

  async budgets(month = currentMonth()): Promise<BudgetMonthDTO> {
    const [from, to] = [`${month}-01`, lastDay(month)];
    const [categories, limits, spent, waiting] = await Promise.all([
      this.categories(), this.db.expenseBudget.findMany({ where: { month } }), this.report(from, to),
      this.db.expense.groupBy({ by: ['category'], where: { status: 'PENDING_APPROVAL', deletedAt: null, date: { gte: utc(from), lte: utc(to) } }, _sum: { amount: true } }),
    ]);
    const rows = [...new Set([...categories, ...limits.map((l) => l.category), ...spent.rows.map((r) => r.category)])].map((category): BudgetRowDTO => {
      const limit = limits.find((l) => l.category === category)?.limitAmount ?? null; const used = toMinor(spent.rows.find((r) => r.category === category)?.total ?? '0');
      // Rounded down, so 100% is only shown once the limit is really reached.
      const percent = limit ? Math.floor((used * 100) / minor(limit)) : null;
      return {
        category, limit: limit?.toFixed(2) ?? null, spent: fromMinor(used), waiting: waiting.find((w) => w.category === category)?._sum.amount?.toFixed(2) ?? '0.00', percent,
        level: !limit ? 'none' : used > minor(limit) ? 'over' : used * 100 >= minor(limit) * BUDGET_WARN_PERCENT ? 'warn' : 'ok',
      };
    });
    return { month, rows, totals: { limit: fromMinor(limits.reduce((n, l) => n + minor(l.limitAmount), 0)), spent: spent.totals.total } };
  }

  async saveBudgets(month: string, items: { category: string; limitAmount: string }[], actorId: string, ip?: string) {
    const before = await this.db.$transaction(async (tx) => {
      const old = await tx.expenseBudget.findMany({ where: { month } });
      await tx.expenseBudget.deleteMany({ where: { month, category: { notIn: items.map((i) => i.category) } } });
      for (const i of items) await tx.expenseBudget.upsert({ where: { month_category: { month, category: i.category } }, create: { month, ...i }, update: { limitAmount: i.limitAmount } });
      return old.map((o) => ({ category: o.category, limitAmount: o.limitAmount.toFixed(2) }));
    });
    await this.audit.log(actorId, 'expense.budget', 'ExpenseBudget', month, { items: before }, { items }, ip);
    return this.budgets(month);
  }

  /* ---------- Recurring ---------- */

  private dueOn(dayOfMonth: number, month = currentMonth()) { const last = lastDay(month); return `${month}-${String(Math.min(dayOfMonth, Number(last.slice(8)))).padStart(2, '0')}`; }

  async recurring(): Promise<RecurringExpenseDTO[]> {
    const month = currentMonth(); const today = dhakaDay(new Date());
    const rows = await this.db.recurringExpense.findMany({ include: { ...recurringInclude, expenses: { where: { recurringMonth: month }, select: { id: true } } }, orderBy: [{ isActive: 'desc' }, { dayOfMonth: 'asc' }, { category: 'asc' }] });
    return rows.map((r) => {
      const dueOn = this.dueOn(r.dayOfMonth); const made = r.expenses.length > 0;
      return { id: r.id, category: r.category, defaultAmount: r.defaultAmount.toFixed(2), paymentMethod: r.paymentMethod, account: r.account, dayOfMonth: r.dayOfMonth, paidBy: r.paidBy, note: r.note, isActive: r.isActive, dueOn, made, due: r.isActive && !made && dueOn <= today };
    });
  }

  async saveRecurring(id: string | null, { accountId, ...b }: RecurringExpenseInput, actorId: string, ip?: string) {
    const before = id ? await this.db.recurringExpense.findUnique({ where: { id } }) : null;
    if (id && !before) throw new NotFoundException('Recurring expense not found');
    if (b.category !== before?.category && !(await this.categories()).includes(b.category)) throw fieldError('category', 'Choose a category from the list in App settings');
    if (b.category !== before?.category && (await this.policy()).courierCategories.some((c) => c.toLowerCase() === b.category.toLowerCase())) throw fieldError('category', 'Net profit already takes courier fees from the Pathao payouts, so they are not entered as an expense');
    if (accountId && accountId !== before?.accountId && !(await this.db.financialAccount.count({ where: { id: accountId, isActive: true } }))) throw fieldError('accountId', 'Choose an active wallet');
    const data = { ...b, accountId: accountId ?? null };
    const r = id ? await this.db.recurringExpense.update({ where: { id }, data }) : await this.db.recurringExpense.create({ data });
    await this.audit.log(actorId, id ? 'expense.recurring.update' : 'expense.recurring.create', 'RecurringExpense', r.id, before ?? undefined, r, ip);
    return (await this.recurring()).find((x) => x.id === r.id)!;
  }

  async removeRecurring(id: string, actorId: string, ip?: string) {
    const before = await this.db.recurringExpense.findUnique({ where: { id }, include: { _count: { select: { expenses: true } } } });
    if (!before) throw new NotFoundException('Recurring expense not found');
    if (before._count.expenses) throw new ConflictException('Expenses were made from this template. Switch it off instead');
    await this.db.recurringExpense.delete({ where: { id } });
    await this.audit.log(actorId, 'expense.recurring.delete', 'RecurringExpense', id, before, undefined, ip);
  }

  /** Makes this month's Expense of every active template whose day has come and that has none yet. Each on its own: one that fails says why and stops nothing. */
  async generate(actorId: string, ip?: string) {
    const month = currentMonth(); const made: Awaited<ReturnType<ExpensesService['create']>>[] = []; const failed: { id: string; category: string; message: string }[] = [];
    for (const r of (await this.recurring()).filter((x) => x.due)) {
      try {
        made.push(await this.create({ category: r.category, amount: r.defaultAmount, date: r.dueOn, paidBy: r.paidBy, note: r.note, paymentMethod: r.paymentMethod as MoneyMethod | null, accountId: r.account?.id ?? null }, undefined, actorId, ip, { recurringId: r.id, recurringMonth: month }));
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue; // somebody else pressed the button at the same moment
        if (!(e instanceof HttpException)) throw e;
        const errors = e instanceof BadRequestException ? (e.getResponse() as { errors?: { message: string }[] }).errors : undefined;
        failed.push({ id: r.id, category: r.category, message: errors?.[0]?.message ?? e.message });
      }
    }
    return { made, failed };
  }
}
