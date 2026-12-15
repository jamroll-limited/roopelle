import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { dhakaDay, fieldError } from '../purchases/purchases.service.js';

export const CATEGORIES_KEY = 'expense.categories';
export const expenseCategoriesSchema = z.array(z.string().trim().min(1).max(60)).min(1, 'Keep at least one category').max(30).refine((l) => new Set(l.map((c) => c.toLowerCase())).size === l.length, 'A category is listed twice');
export type ExpenseInput = { category: string; amount: string; date: string; paidBy: string; note: string | null };
export interface ExpenseFilter { q?: string; category?: string; from?: string; to?: string }

const include = { createdBy: { select: { name: true } }, updatedBy: { select: { name: true } } } satisfies Prisma.ExpenseInclude;
type Row = Prisma.ExpenseGetPayload<{ include: typeof include }>;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
/** The open month: the current Bangladesh calendar month, as YYYY-MM. */
const openMonth = () => dhakaDay(new Date()).slice(0, 7);

/** The open month as a pair of days: the default range of both reports. */
export function thisMonth() {
  const m = openMonth();
  const [y, n] = m.split('-').map(Number);
  return { from: `${m}-01`, to: iso(new Date(Date.UTC(y, n, 0))) };
}

/** `receipt` is the file name the admin image route serves; the storage key never leaves the server. `editable` is false once the month has closed. */
const view = ({ receiptKey, createdBy, updatedBy, amount, date, ...e }: Row) => ({ ...e, amount: amount.toFixed(2), date: iso(date), receipt: receiptKey ? receiptKey.split('/').pop()! : null, createdByName: createdBy?.name ?? null, updatedByName: updatedBy?.name ?? null, editable: iso(date).slice(0, 7) === openMonth() });

/**
 * Expenses: money the shop spends that is not stock. Created, edited and deleted only while the Expense's date is in the open month (the current
 * Bangladesh month), so a closed month's totals never move. The categories are the `expense.categories` setting.
 */
@Injectable()
export class ExpensesService {
  constructor(private readonly db: PrismaService, private readonly storage: StorageService, private readonly audit: AuditService) {}

  /** The categories in App settings. Edited there, so a missing or malformed value is simply an empty list. */
  async categories(): Promise<string[]> {
    const s = await this.db.setting.findUnique({ where: { key: CATEGORIES_KEY } });
    return Array.isArray(s?.value) ? s.value.filter((c): c is string => typeof c === 'string') : [];
  }

  /** Own route and audit row because Accounts holds `expense.manage` but not `settings.edit`. */
  async saveCategories(categories: string[], actorId: string, ip?: string) {
    const before = await this.db.setting.findUnique({ where: { key: CATEGORIES_KEY } });
    const s = await this.db.setting.upsert({ where: { key: CATEGORIES_KEY }, create: { key: CATEGORIES_KEY, value: categories }, update: { value: categories } });
    await this.audit.log(actorId, 'setting.update', 'Setting', CATEGORIES_KEY, before, s, ip);
    return categories;
  }

  private async check(b: ExpenseInput) {
    if (!(await this.categories()).includes(b.category)) throw fieldError('category', 'Choose a category from the list in App settings');
    if (b.date.slice(0, 7) !== openMonth()) throw fieldError('date', `Only ${openMonth()} is open: choose a date in this month`);
  }

  private async open(id: string) {
    const e = await this.db.expense.findUnique({ where: { id }, include });
    if (!e) throw new NotFoundException('Expense not found');
    if (iso(e.date).slice(0, 7) !== openMonth()) throw new ConflictException('This Expense is in a closed month and can no longer be changed');
    return e;
  }

  async create(b: ExpenseInput, receipt: Buffer | undefined, actorId: string, ip?: string) {
    await this.check(b);
    const receiptKey = receipt ? (await this.storage.putImage(receipt, 'expenses')).storageKey : null;
    try {
      const e = view(await this.db.expense.create({ data: { ...b, date: utc(b.date), receiptKey, createdById: actorId, updatedById: actorId }, include }));
      await this.audit.log(actorId, 'expense.create', 'Expense', e.id, undefined, e, ip);
      return e;
    } catch (err) {
      if (receiptKey) await this.storage.remove(receiptKey).catch(() => undefined);
      throw err;
    }
  }

  /** A new photo replaces the old one; without one the receipt stays. */
  async update(id: string, b: ExpenseInput, receipt: Buffer | undefined, actorId: string, ip?: string) {
    const old = await this.open(id);
    await this.check(b);
    const receiptKey = receipt ? (await this.storage.putImage(receipt, 'expenses')).storageKey : old.receiptKey;
    try {
      const e = view(await this.db.expense.update({ where: { id }, data: { ...b, date: utc(b.date), receiptKey, updatedById: actorId }, include }));
      await this.audit.log(actorId, 'expense.update', 'Expense', id, view(old), e, ip);
      if (receipt && old.receiptKey) await this.storage.remove(old.receiptKey).catch(() => undefined);
      return e;
    } catch (err) {
      if (receipt && receiptKey) await this.storage.remove(receiptKey).catch(() => undefined);
      throw err;
    }
  }

  async remove(id: string, actorId: string, ip?: string) {
    const old = await this.open(id);
    await this.db.expense.delete({ where: { id } });
    await this.audit.log(actorId, 'expense.delete', 'Expense', id, view(old), undefined, ip);
    if (old.receiptKey) await this.storage.remove(old.receiptKey).catch(() => undefined);
  }

  async list(f: ExpenseFilter, page: number, perPage: number) {
    const where: Prisma.ExpenseWhereInput = {
      category: f.category,
      date: f.from || f.to ? { gte: f.from ? utc(f.from) : undefined, lte: f.to ? utc(f.to) : undefined } : undefined,
      OR: f.q ? [{ paidBy: { contains: f.q, mode: 'insensitive' } }, { note: { contains: f.q, mode: 'insensitive' } }] : undefined,
    };
    const [total, sum, rows] = await Promise.all([
      this.db.expense.count({ where }),
      this.db.expense.aggregate({ where, _sum: { amount: true } }),
      this.db.expense.findMany({ where, include, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], skip: (page - 1) * perPage, take: perPage }),
    ]);
    return { items: rows.map(view), total, totalAmount: (sum._sum.amount ?? new Prisma.Decimal(0)).toFixed(2), page, perPage, totalPages: Math.ceil(total / perPage) };
  }

  /** Expenses by category between two Bangladesh days inclusive (the Expense date). Net profit reads its Expenses figure from here too. */
  async report(from: string, to: string) {
    const groups = await this.db.expense.groupBy({ by: ['category'], where: { date: { gte: utc(from), lte: utc(to) } }, _sum: { amount: true }, _count: { _all: true } });
    const rows = groups.map((g) => ({ category: g.category, count: g._count._all, total: (g._sum.amount ?? new Prisma.Decimal(0)).toFixed(2) })).sort((a, b) => toMinor(b.total) - toMinor(a.total) || a.category.localeCompare(b.category));
    return { from, to, rows, totals: { count: rows.reduce((n, r) => n + r.count, 0), total: fromMinor(rows.reduce((n, r) => n + toMinor(r.total), 0)) } };
  }

  /** Receipts are private to staff; /media does not serve this folder. */
  async receipt(file: string) {
    return this.storage.read(`public/expenses/${file}`).catch(() => { throw new NotFoundException(); });
  }
}
