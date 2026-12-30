import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type AccountCategory, type AccountLineDTO, type AccountOptionDTO, type AccountTransferDTO, type AccountTransferInput, type CashbookDTO, type CashClosingDTO, type CashClosingInput, type FinancialAccountDTO, type FinancialAccountInput, type OpeningAdjustmentInput } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { dhakaDay, fieldError } from '../purchases/purchases.service.js';
import { accountBalances, closedThrough, minorOf, momentOf, postAccountTx, reverseAccountTx } from './post.js';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const today = () => dhakaDay(new Date());
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const named = { select: { id: true, name: true } } as const;
const transferInclude = { fromAccount: named, toAccount: named, createdBy: { select: { name: true } }, reversedBy: { select: { id: true } } } satisfies Prisma.AccountTransferInclude;
const closingInclude = { account: { select: { name: true } }, closedBy: { select: { name: true } }, reopenedBy: { select: { name: true } } } satisfies Prisma.DailyCashClosingInclude;
const transferDto = (t: Prisma.AccountTransferGetPayload<{ include: typeof transferInclude }>): AccountTransferDTO => ({
  id: t.id, from: t.fromAccount, to: t.toAccount, amount: t.amount.toFixed(2), fee: t.fee.toFixed(2), reference: t.reference, note: t.note, transferredAt: t.transferredAt.toISOString(),
  createdBy: t.createdBy?.name ?? null, reversalOfId: t.reversalOfId, reversedById: t.reversedBy?.id ?? null,
});
const page = <T>(items: T[], total: number, n: number, perPage: number) => ({ items, total, page: n, perPage, totalPages: Math.ceil(total / perPage) });

export interface LedgerFilter { accountId?: string; category?: AccountCategory; direction?: 'IN' | 'OUT'; q?: string; from: string; to: string }
interface Line { id: string; kind: 'OPENING' | 'ENTRY'; accountId: string; accountName: string; occurredAt: Date; direction: 'IN' | 'OUT'; amount: string; balance: string; category: AccountCategory | null; referenceType: string | null; referenceId: string | null; referenceNumber: string | null; note: string | null; isReversal: boolean; reversed: boolean; createdBy: string | null }

/** Wallets, the cashbook, transfers between wallets and the daily closing. Every figure is summed from the same rows (post.ts), so no two screens can disagree. */
@Injectable()
export class AccountsService {
  constructor(private readonly db: PrismaService) {}

  /** Names only, for the pickers. */
  async options(): Promise<AccountOptionDTO[]> {
    return this.db.financialAccount.findMany({ where: { isActive: true }, orderBy: [{ type: 'asc' }, { name: 'asc' }], select: { id: true, name: true, type: true, defaultForMethod: true } });
  }

  async wallets(): Promise<FinancialAccountDTO[]> {
    const [rows, balance, closed] = await Promise.all([
      this.db.financialAccount.findMany({ orderBy: [{ isActive: 'desc' }, { type: 'asc' }, { name: 'asc' }], include: { _count: { select: { transactions: true, closings: true } } } }),
      accountBalances(this.db),
      this.db.dailyCashClosing.groupBy({ by: ['accountId'], where: { reopenedAt: null }, _max: { day: true } }),
    ]);
    const through = new Map(closed.map((c) => [c.accountId, c._max.day ? iso(c._max.day) : null]));
    return rows.map((a) => ({
      id: a.id, name: a.name, type: a.type, provider: a.provider, accountNumber: a.accountNumber, openingBalance: a.openingBalance.toFixed(2), openingDate: iso(a.openingDate), defaultForMethod: a.defaultForMethod,
      isActive: a.isActive, balance: fromMinor(balance.get(a.id) ?? 0), locked: a._count.transactions + a._count.closings > 0, closedThrough: through.get(a.id) ?? null,
    }));
  }

  async wallet(id: string): Promise<FinancialAccountDTO> {
    const w = (await this.wallets()).find((x) => x.id === id);
    if (!w) throw new NotFoundException('Wallet not found');
    return w;
  }

  /** Creates or edits a wallet. Making it the default of a method takes that method from the wallet that had it. */
  async save(id: string | null, b: FinancialAccountInput): Promise<FinancialAccountDTO> {
    if (b.openingDate > today()) throw fieldError('openingDate', 'The opening date cannot be in the future');
    const data = { ...b, openingDate: utc(b.openingDate), defaultForMethod: b.isActive ? b.defaultForMethod : null };
    try {
      const saved = await this.db.$transaction(async (tx) => {
        if (id) {
          const old = await this.lock(tx, id);
          const moved = await tx.accountTransaction.count({ where: { accountId: id } }) + await tx.dailyCashClosing.count({ where: { accountId: id } });
          if (moved && (minorOf(old.openingBalance) !== toMinor(b.openingBalance) || iso(old.openingDate) !== b.openingDate)) throw fieldError('openingBalance', 'Money has moved through this wallet, so its opening balance is locked. Post an opening adjustment instead');
          if (!b.isActive && (await accountBalances(tx, { accountId: id })).get(id) !== 0) throw fieldError('isActive', 'Move the money out first: only an empty wallet can be deactivated');
        }
        if (data.defaultForMethod) await tx.financialAccount.updateMany({ where: { defaultForMethod: data.defaultForMethod, id: id ? { not: id } : undefined }, data: { defaultForMethod: null } });
        return id ? tx.financialAccount.update({ where: { id }, data }) : tx.financialAccount.create({ data });
      });
      return await this.wallet(saved.id);
    } catch (e) {
      if (isUnique(e)) throw fieldError('name', 'A wallet with this name already exists');
      throw e;
    }
  }

  /** Only a wallet nothing ever went through can be deleted; any other is deactivated. */
  async remove(id: string) {
    const w = await this.wallet(id);
    if (w.locked) throw new ConflictException('Money has moved through this wallet, so it cannot be deleted. Deactivate it instead');
    await this.db.financialAccount.delete({ where: { id } }).catch((e: unknown) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') throw new ConflictException('This wallet is in use, so it cannot be deleted. Deactivate it instead');
      throw e;
    });
    return w;
  }

  private async lock(tx: Tx, id: string) {
    const found = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "FinancialAccount" WHERE id = ${id} FOR UPDATE`);
    if (!found.length) throw new NotFoundException('Wallet not found');
    return tx.financialAccount.findUniqueOrThrow({ where: { id } });
  }

  /** The opening balance itself never changes once money has moved; the correction is a row of its own. */
  async adjustOpening(id: string, b: OpeningAdjustmentInput, actorId: string) {
    const amount = toMinor(b.amount);
    await this.db.$transaction((tx) => postAccountTx(tx, { accountId: id, direction: amount > 0 ? 'IN' : 'OUT', category: 'OPENING_ADJUSTMENT', amount: Math.abs(amount), referenceType: 'wallet', referenceId: id, note: b.note, actorId }));
    return this.wallet(id);
  }

  /* ---------- Cashbook and statements ---------- */

  /**
   * The cashbook of all wallets, or the statement of one: every line oldest first with the running balance over all lines of the wallets asked for. Opening
   * balances are lines too, at the start of the opening date. `paging` null returns every line (the CSV).
   */
  async cashbook(f: LedgerFilter, paging: { page: number; perPage: number } | null): Promise<CashbookDTO> {
    if (f.from > f.to) throw fieldError('from', 'The first day cannot be after the last day');
    const mine = f.accountId ? Prisma.sql`AND a.id = ${f.accountId}` : Prisma.empty;
    const like = f.q ? `%${f.q.replace(/[\\%_]/g, '\\$&')}%` : null;
    const lines = Prisma.sql`
      WITH l AS (
        SELECT 'opening:' || a.id AS id, 'OPENING' AS kind, a.id AS "accountId", a.name AS "accountName", (a."openingDate"::timestamp AT TIME ZONE 'Asia/Dhaka') AS "occurredAt", 0 AS seq,
          a."openingBalance" AS signed, NULL::text AS category, NULL::text AS "referenceType", NULL::text AS "referenceId", NULL::text AS "referenceNumber", 'Opening balance' AS note, NULL::text AS "reversalOfId", NULL::text AS "createdById"
        FROM "FinancialAccount" a WHERE a."openingBalance" <> 0 ${mine}
        UNION ALL
        SELECT t.id, 'ENTRY', a.id, a.name, t."occurredAt", t.seq, CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END, t.category::text, t."referenceType", t."referenceId", t."referenceNumber", t.note, t."reversalOfId", t."createdById"
        FROM "AccountTransaction" t JOIN "FinancialAccount" a ON a.id = t."accountId" WHERE TRUE ${mine}
      ), r AS (SELECT l.*, (l."occurredAt" AT TIME ZONE 'Asia/Dhaka')::date AS day, SUM(l.signed) OVER (ORDER BY l."occurredAt", l.seq, l.id ROWS UNBOUNDED PRECEDING) AS balance FROM l)`;
    const inDays = Prisma.sql`r.day BETWEEN ${f.from}::date AND ${f.to}::date`;
    const kept = Prisma.sql`${inDays}
      ${f.category ? Prisma.sql`AND r.category = ${f.category}` : Prisma.empty}
      ${f.direction ? Prisma.sql`AND r.kind = 'ENTRY' AND ${f.direction === 'IN' ? Prisma.sql`r.signed > 0` : Prisma.sql`r.signed < 0`}` : Prisma.empty}
      ${like ? Prisma.sql`AND (r."referenceNumber" ILIKE ${like} OR r.note ILIKE ${like} OR r."accountName" ILIKE ${like})` : Prisma.empty}`;
    const [[sum], rows] = await Promise.all([
      this.db.$queryRaw<Record<'opening' | 'opened' | 'moneyIn' | 'moneyOut' | 'keptIn' | 'keptOut' | 'total', string>[]>(Prisma.sql`${lines}
        SELECT COALESCE(SUM(r.signed) FILTER (WHERE r.day < ${f.from}::date), 0)::text AS opening,
          COALESCE(SUM(r.signed) FILTER (WHERE ${inDays} AND r.kind = 'OPENING'), 0)::text AS opened,
          COALESCE(SUM(r.signed) FILTER (WHERE ${inDays} AND r.kind = 'ENTRY' AND r.signed > 0), 0)::text AS "moneyIn",
          COALESCE(-SUM(r.signed) FILTER (WHERE ${inDays} AND r.kind = 'ENTRY' AND r.signed < 0), 0)::text AS "moneyOut",
          COALESCE(SUM(r.signed) FILTER (WHERE ${kept} AND r.kind = 'ENTRY' AND r.signed > 0), 0)::text AS "keptIn",
          COALESCE(-SUM(r.signed) FILTER (WHERE ${kept} AND r.kind = 'ENTRY' AND r.signed < 0), 0)::text AS "keptOut",
          COUNT(*) FILTER (WHERE ${kept})::text AS total
        FROM r`),
      this.db.$queryRaw<Line[]>(Prisma.sql`${lines}
        SELECT r.id, r.kind, r."accountId", r."accountName", r."occurredAt", CASE WHEN r.signed > 0 THEN 'IN' ELSE 'OUT' END AS direction, abs(r.signed)::text AS amount, r.balance::text AS balance, r.category,
          r."referenceType", r."referenceId", r."referenceNumber", r.note, r."reversalOfId" IS NOT NULL AS "isReversal", EXISTS (SELECT 1 FROM "AccountTransaction" x WHERE x."reversalOfId" = r.id) AS reversed, u.name AS "createdBy"
        FROM r LEFT JOIN "User" u ON u.id = r."createdById" WHERE ${kept} ORDER BY r."occurredAt", r.seq, r.id
        ${paging ? Prisma.sql`LIMIT ${paging.perPage} OFFSET ${(paging.page - 1) * paging.perPage}` : Prisma.empty}`),
    ]);
    const m = (k: keyof typeof sum) => toMinor(sum[k]);
    const items = rows.map((r): AccountLineDTO => ({ ...r, occurredAt: r.occurredAt.toISOString(), amount: fromMinor(toMinor(r.amount)), balance: fromMinor(toMinor(r.balance)) }));
    const total = Number(sum.total);
    return {
      ...page(items, total, paging?.page ?? 1, paging?.perPage ?? Math.max(total, 1)), from: f.from, to: f.to,
      opening: fromMinor(m('opening')), opened: fromMinor(m('opened')), moneyIn: fromMinor(m('moneyIn')), moneyOut: fromMinor(m('moneyOut')), closing: fromMinor(m('opening') + m('opened') + m('moneyIn') - m('moneyOut')),
      filtered: { moneyIn: fromMinor(m('keptIn')), moneyOut: fromMinor(m('keptOut')) },
    };
  }

  /* ---------- Transfers ---------- */

  async transfers(n: number, perPage: number) {
    const [total, rows] = await Promise.all([this.db.accountTransfer.count(), this.db.accountTransfer.findMany({ include: transferInclude, orderBy: [{ transferredAt: 'desc' }, { createdAt: 'desc' }], skip: (n - 1) * perPage, take: perPage })]);
    return page(rows.map(transferDto), total, n, perPage);
  }

  /** One transfer: amount and fee out of the sender, amount into the receiver, all or nothing. Both wallets are locked in id order, so two opposite transfers cannot deadlock. */
  async transfer(b: AccountTransferInput, actorId: string): Promise<AccountTransferDTO> {
    if (b.transferredAt && b.transferredAt > today()) throw fieldError('transferredAt', 'The transfer date cannot be in the future');
    const at = momentOf(b.transferredAt); const amount = toMinor(b.amount); const fee = toMinor(b.fee);
    return this.db.$transaction(async (tx) => {
      const [from, to] = await this.lockPair(tx, b.fromAccountId, b.toAccountId);
      const t = await tx.accountTransfer.create({ data: { fromAccountId: from.id, toAccountId: to.id, amount: fromMinor(amount), fee: fromMinor(fee), reference: b.reference || null, note: b.note || null, transferredAt: at, createdById: actorId }, include: transferInclude });
      const base = { referenceType: 'transfer', referenceId: t.id, referenceNumber: t.reference, occurredAt: at, actorId };
      await postAccountTx(tx, { ...base, accountId: from.id, direction: 'OUT', category: 'TRANSFER_OUT', amount, note: `To ${to.name}${t.note ? `: ${t.note}` : ''}` });
      if (fee) await postAccountTx(tx, { ...base, accountId: from.id, direction: 'OUT', category: 'TRANSFER_FEE', amount: fee, note: `Fee for the transfer to ${to.name}` });
      await postAccountTx(tx, { ...base, accountId: to.id, direction: 'IN', category: 'TRANSFER_IN', amount, note: `From ${from.name}${t.note ? `: ${t.note}` : ''}` });
      return transferDto(t);
    });
  }

  private async lockPair(tx: Tx, a: string, b: string) {
    const rows = new Map<string, Awaited<ReturnType<AccountsService['lock']>>>();
    for (const id of [a, b].sort()) rows.set(id, await this.lock(tx, id));
    return [rows.get(a)!, rows.get(b)!];
  }

  /** A second transfer the other way that points back; every row of the first is cancelled, the fee too. A transfer is reversed once. */
  async reverseTransfer(id: string, note: string, actorId: string): Promise<AccountTransferDTO> {
    return this.db.$transaction(async (tx) => {
      const found = await tx.accountTransfer.findUnique({ where: { id } });
      if (!found) throw new NotFoundException('Transfer not found');
      await this.lockPair(tx, found.fromAccountId, found.toAccountId);
      const x = await tx.accountTransfer.findUniqueOrThrow({ where: { id }, include: { reversedBy: { select: { id: true } } } });
      if (x.reversalOfId) throw new ConflictException('This is a reversal already, so it cannot be reversed');
      if (x.reversedBy) throw new ConflictException('This transfer has already been reversed');
      const now = new Date();
      const r = await tx.accountTransfer.create({ data: { fromAccountId: x.toAccountId, toAccountId: x.fromAccountId, amount: x.amount, fee: x.fee, reference: x.reference, note, transferredAt: now, reversalOfId: x.id, createdById: actorId }, include: transferInclude });
      await reverseAccountTx(tx, { referenceType: 'transfer', referenceId: x.id, note: `Transfer reversed: ${note}`, actorId, occurredAt: now });
      return transferDto(r);
    });
  }

  /* ---------- Daily closing ---------- */

  async closings(f: { accountId?: string }, n: number, perPage: number) {
    const where = { accountId: f.accountId };
    const [total, rows] = await Promise.all([this.db.dailyCashClosing.count({ where }), this.db.dailyCashClosing.findMany({ where, include: closingInclude, orderBy: [{ day: 'desc' }, { closedAt: 'desc' }], skip: (n - 1) * perPage, take: perPage })]);
    return page(await this.closingDtos(this.db, rows), total, n, perPage);
  }

  private async closingDtos(tx: Tx, rows: Prisma.DailyCashClosingGetPayload<{ include: typeof closingInclude }>[]): Promise<CashClosingDTO[]> {
    const posted = new Set((await tx.accountTransaction.findMany({ where: { referenceType: 'closing', referenceId: { in: rows.map((r) => r.id) }, reversalOfId: null }, select: { referenceId: true } })).map((x) => x.referenceId));
    return rows.map((c) => ({
      id: c.id, accountId: c.accountId, accountName: c.account.name, day: iso(c.day), expectedBalance: c.expectedBalance.toFixed(2), countedBalance: c.countedBalance.toFixed(2), difference: c.difference.toFixed(2), posted: posted.has(c.id),
      note: c.note, closedBy: c.closedBy?.name ?? null, closedAt: c.closedAt.toISOString(), reopenedBy: c.reopenedBy?.name ?? null, reopenedAt: c.reopenedAt?.toISOString() ?? null, reopenReason: c.reopenReason,
    }));
  }

  /** What the ledger says a wallet held at the end of a Bangladesh day. */
  async expected(accountId: string, day: string) {
    const held = (await accountBalances(this.db, { accountId, through: day })).get(accountId);
    if (held === undefined) throw new NotFoundException('Wallet not found');
    return { accountId, day, expectedBalance: fromMinor(held), closedThrough: await closedThrough(this.db, accountId) };
  }

  /** Closes a day after the count. Days close in order; a difference needs a note, and is posted to the wallet only when asked. */
  async close(b: CashClosingInput, actorId: string): Promise<CashClosingDTO> {
    if (b.day > today()) throw fieldError('day', 'This day has not come yet');
    return this.db.$transaction(async (tx) => {
      const a = await this.lock(tx, b.accountId);
      if (!a.isActive) throw fieldError('accountId', `"${a.name}" is inactive. Reactivate it first to close a day`);
      if (b.day < iso(a.openingDate)) throw fieldError('day', `This wallet starts on ${iso(a.openingDate)}`);
      const through = await closedThrough(tx, a.id);
      if (through && b.day <= through) throw fieldError('day', `This wallet is already closed up to ${through}`);
      const expected = (await accountBalances(tx, { accountId: a.id, through: b.day })).get(a.id)!; const counted = toMinor(b.countedBalance); const diff = counted - expected;
      if (diff && !b.note) throw fieldError('note', 'The count differs from the ledger. Write why');
      const c = await tx.dailyCashClosing.create({ data: { accountId: a.id, day: utc(b.day), expectedBalance: fromMinor(expected), countedBalance: fromMinor(counted), difference: fromMinor(diff), note: b.note || null, closedById: actorId }, include: closingInclude });
      // The row belongs to the day being closed, at its last moment (now, for today); written here because postAccountTx refuses a closed day.
      if (diff && b.postDifference) {
        const occurredAt = b.day === today() ? new Date() : new Date(`${b.day}T23:59:59+06:00`);
        await tx.accountTransaction.create({ data: { accountId: a.id, direction: diff > 0 ? 'IN' : 'OUT', category: 'CASH_DIFFERENCE', amount: fromMinor(Math.abs(diff)), referenceType: 'closing', referenceId: c.id, note: `Counted ${fromMinor(counted)} on ${b.day}: ${b.note}`, occurredAt, createdById: actorId } });
      }
      return (await this.closingDtos(tx, [c]))[0];
    });
  }

  /** Only the last closed day can be reopened. The closing stays as history and a posted difference is cancelled on the day it was posted. */
  async reopen(id: string, note: string, actorId: string): Promise<CashClosingDTO> {
    return this.db.$transaction(async (tx) => {
      const found = await tx.dailyCashClosing.findUnique({ where: { id } });
      if (!found) throw new NotFoundException('Closing not found');
      await this.lock(tx, found.accountId);
      const c = await tx.dailyCashClosing.findUniqueOrThrow({ where: { id } });
      if (c.reopenedAt) throw new ConflictException('This day has already been reopened');
      if (await closedThrough(tx, c.accountId) !== iso(c.day)) throw new ConflictException('Reopen the later closed days first');
      const r = await tx.dailyCashClosing.update({ where: { id }, data: { reopenedAt: new Date(), reopenedById: actorId, reopenReason: note }, include: closingInclude });
      const posted = await tx.accountTransaction.findFirst({ where: { referenceType: 'closing', referenceId: id, reversalOfId: null }, select: { occurredAt: true } });
      if (posted) await reverseAccountTx(tx, { referenceType: 'closing', referenceId: id, note: `Day reopened: ${note}`, actorId, occurredAt: posted.occurredAt });
      return (await this.closingDtos(tx, [r]))[0];
    });
  }
}
