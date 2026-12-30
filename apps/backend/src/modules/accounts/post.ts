import { BadRequestException, ConflictException } from '@nestjs/common';
import { fromMinor, toMinor, type AccountCategory, type MoneyMethod } from '@roopelle/shared';
import { Prisma, type FinancialAccount } from '../../generated/prisma/client.js';
import type { Tx } from '../../infra/prisma.service.js';

/**
 * THE way money moves in or out of a wallet (prisma/accounts.prisma). Plain functions that take the caller's transaction, so an Advance, a Cash receipt or an
 * Expense commits together with its wallet row. Rows are only ever added: a correction is `reverseAccountTx`, one opposite row that points back.
 */
const refuse = (message: string) => new BadRequestException({ message, errors: [{ path: 'accountId', message }] });
const dhaka = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const minorOf = (d: { toString(): string } | null | undefined) => (d ? toMinor(d.toString()) : 0);
/** The instant a Bangladesh day stands for: now for today, noon for an earlier day (so it shows on that day wherever it is read), and never later than now. */
export function momentOf(day: string | null | undefined, now = new Date()): Date {
  if (!day || day >= dhaka(now)) return now;
  return new Date(`${day}T12:00:00+06:00`);
}

/** The last closed Bangladesh day of a wallet, or null. */
export async function closedThrough(tx: Tx, accountId: string): Promise<string | null> {
  const c = await tx.dailyCashClosing.findFirst({ where: { accountId, reopenedAt: null }, orderBy: { day: 'desc' }, select: { day: true } });
  return c ? iso(c.day) : null;
}

/** Shares the wallet row with other postings but not with a daily closing, which locks it FOR UPDATE: a day cannot be closed while a row for it is being written. */
async function wallet(tx: Tx, id: string): Promise<FinancialAccount | null> {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "FinancialAccount" WHERE id = ${id} FOR SHARE`);
  return tx.financialAccount.findUnique({ where: { id } });
}

async function assertOpen(tx: Tx, a: FinancialAccount, at: Date) {
  const closed = await closedThrough(tx, a.id);
  if (closed && dhaka(at) <= closed) throw new ConflictException(`"${a.name}" is closed up to ${closed}. Reopen that day first, or use another wallet`);
}

export interface AccountPost {
  /** The wallet somebody picked. Without one, the default wallet of `method` is used. */
  accountId?: string | null;
  method?: MoneyMethod | null;
  direction: 'IN' | 'OUT';
  category: AccountCategory;
  /** Minor units, above zero. */
  amount: number;
  referenceType: string;
  referenceId: string;
  referenceNumber?: string | null;
  note?: string | null;
  occurredAt?: Date;
  actorId: string | null;
}

/**
 * Writes one wallet row and returns the wallet it went to, for the caller to keep on its own record. Null when nobody picked a wallet and either the method has
 * no default one or the money moved before that wallet's opening date (its opening balance already holds it): the record is saved and listed as "not in any wallet".
 */
export async function postAccountTx(tx: Tx, p: AccountPost): Promise<{ accountId: string; id: string } | null> {
  const at = p.occurredAt ?? new Date();
  let a: FinancialAccount | null;
  if (p.accountId) {
    a = await wallet(tx, p.accountId);
    if (!a || !a.isActive) throw refuse('Choose an active wallet');
    if (dhaka(at) < iso(a.openingDate)) throw refuse(`"${a.name}" starts on ${iso(a.openingDate)}: its opening balance already covers earlier days`);
  } else {
    const d = p.method ? await tx.financialAccount.findFirst({ where: { defaultForMethod: p.method, isActive: true }, select: { id: true } }) : null;
    a = d && (await wallet(tx, d.id));
    if (!a || dhaka(at) < iso(a.openingDate)) return null;
  }
  await assertOpen(tx, a, at);
  const row = await tx.accountTransaction.create({ data: {
    accountId: a.id, direction: p.direction, category: p.category, amount: fromMinor(p.amount), referenceType: p.referenceType, referenceId: p.referenceId,
    referenceNumber: p.referenceNumber ?? null, note: p.note || null, occurredAt: at, createdById: p.actorId,
  } });
  return { accountId: a.id, id: row.id };
}

/**
 * Cancels the rows of one record (or one row, with `id`) that are still in force: one opposite row each, dated now unless `occurredAt` says otherwise.
 * Returns how many it cancelled; none for a record that never reached a wallet.
 */
export async function reverseAccountTx(tx: Tx, r: { referenceType: string; referenceId: string; id?: string; note: string; actorId: string | null; occurredAt?: Date }): Promise<number> {
  const rows = await tx.accountTransaction.findMany({ where: { id: r.id, referenceType: r.referenceType, referenceId: r.referenceId, reversalOfId: null, reversedBy: null }, orderBy: { seq: 'asc' } });
  const at = r.occurredAt ?? new Date();
  for (const x of rows) {
    const a = (await wallet(tx, x.accountId))!;
    if (!a.isActive) throw new ConflictException(`"${a.name}" is inactive. Reactivate it first to reverse this entry`);
    await assertOpen(tx, a, at);
    await tx.accountTransaction.create({ data: {
      accountId: x.accountId, direction: x.direction === 'IN' ? 'OUT' : 'IN', category: x.category, amount: x.amount, referenceType: x.referenceType, referenceId: x.referenceId,
      referenceNumber: x.referenceNumber, note: r.note, occurredAt: at, reversalOfId: x.id, createdById: r.actorId,
    } });
  }
  return rows.length;
}

/** What each wallet holds in minor units: opening balance plus IN minus OUT. `through` stops at the end of that Bangladesh day. */
export async function accountBalances(tx: Tx, o: { accountId?: string; through?: string } = {}): Promise<Map<string, number>> {
  const accounts = await tx.financialAccount.findMany({ where: { id: o.accountId }, select: { id: true, openingBalance: true, openingDate: true } });
  const sums = await tx.accountTransaction.groupBy({ by: ['accountId', 'direction'], where: { accountId: o.accountId, occurredAt: o.through ? { lt: new Date(Date.parse(`${o.through}T00:00:00+06:00`) + 86_400_000) } : undefined }, _sum: { amount: true } });
  const out = new Map(accounts.map((a) => [a.id, o.through && iso(a.openingDate) > o.through ? 0 : minorOf(a.openingBalance)]));
  for (const s of sums) out.set(s.accountId, out.get(s.accountId)! + (s.direction === 'IN' ? 1 : -1) * minorOf(s._sum.amount));
  return out;
}

/** `part` as a percent of `whole` with one decimal, worked out in whole numbers; null when there is nothing to divide by. */
export function marginOf(part: number, whole: number): string | null {
  if (whole <= 0) return null;
  return (Math.round((part * 1000) / whole) / 10).toFixed(1);
}

/**
 * A confirmed online payment arrives in the payment gateway wallet (the oldest active one): the amount in, the gateway's fee out. It runs while a Customer pays, so
 * it never refuses: with no such wallet, before its opening date or on a day already closed nothing is written and the payment is listed as in no wallet.
 */
export async function postOnlinePayment(tx: Tx, p: { paymentId: string; orderNumber: string; amount: number; storeAmount: unknown; note?: string }): Promise<void> {
  const g = await tx.financialAccount.findFirst({ where: { type: 'GATEWAY', isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  const a = g && (await wallet(tx, g.id)); const now = new Date(); const closed = a && (await closedThrough(tx, a.id));
  if (!a || !a.isActive || dhaka(now) < iso(a.openingDate) || (closed && dhaka(now) <= closed)) return;
  await postPayment(tx, a.id, p, now, null);
}
export async function postPayment(tx: Tx, accountId: string, p: { paymentId: string; orderNumber: string; amount: number; storeAmount: unknown; note?: string }, occurredAt: Date, actorId: string | null) {
  const base = { accountId, referenceType: 'payment', referenceId: p.paymentId, referenceNumber: p.orderNumber, occurredAt, actorId };
  await postAccountTx(tx, { ...base, direction: 'IN', category: 'ONLINE_PAYMENT', amount: p.amount, note: p.note || 'Online payment' });
  const kept = /^\d{1,10}(\.\d{1,2})?$/.test(String(p.storeAmount ?? '')) ? p.amount - toMinor(String(p.storeAmount)) : 0;
  if (kept > 0) await postAccountTx(tx, { ...base, direction: 'OUT', category: 'GATEWAY_FEE', amount: kept, note: 'Payment gateway fee' });
}
