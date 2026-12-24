import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type Paginated, type PathaoDepositInput, type PathaoInvoiceDTO, type PathaoInvoiceLineDTO, type PathaoPayoutIssueDTO, type PathaoPayoutResultDTO, type PathaoPayoutRowDTO, type PathaoPayoutRowStatus, type PathaoUnpaidDTO } from '@roopelle/shared';
import { parse } from 'csv-parse/sync';
import { Prisma, type PathaoPayoutLine, type PathaoPayoutSource } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { momentOf, postAccountTx, reverseAccountTx } from '../accounts/post.js';
import { postPathaoPayout } from '../delivery/partner-ledger.js';
import { ageDays } from '../delivery/partner-ledger.service.js';
import { orderNumber } from '../orders/orders.service.js';
import { dhakaDay, fieldError } from '../purchases/purchases.service.js';
import { dhakaBetween, orderNumberIn, paged, type ListFilter, type Paging } from '../reports/range.js';

/**
 * The column names of a Pathao paid-invoice CSV, matched case-insensitively. Pathao's real export is not public (research/pathao-api.md section 4): these are
 * our guess, and this is the ONE place to change when the merchant's first real sample file shows the real names.
 */
export const PAYOUT_FILE_HEADERS = {
  invoiceId: 'Invoice ID', consignmentId: 'Consignment ID', collected: 'Collected Amount', deliveryCharge: 'Delivery Charge', codFee: 'COD Fee', payout: 'Payout',
} as const;
type Column = keyof typeof PAYOUT_FILE_HEADERS;
const COLUMNS = Object.keys(PAYOUT_FILE_HEADERS) as Column[];
const MAX_ROWS = 5000;
/** A delivered consignment with no payout after this many Bangladesh calendar days is on the Unpaid report. */
export const UNPAID_AFTER_DAYS = 7;

/** One consignment's amounts in minor units. `deliveryCharge + codFee` is Pathao's whole fee. */
interface Parts { collected: number; deliveryCharge: number; codFee: number; payout: number }
interface Outcome { status: PathaoPayoutRowStatus; code?: string; reason?: string }
interface Target { id: string; consignmentId: string; orderId: string; orderNumber: string }

const minor = (d: Prisma.Decimal) => toMinor(d.toFixed(2));
const payoutInclude = { order: { select: { number: true, status: true, grandTotal: true, outcomeTotal: true } } } satisfies Prisma.ConsignmentInclude;
/** As in the shipment report, subtract refused value from the booked COD (already net of advances). */
function expectedCollection(c: Prisma.ConsignmentGetPayload<{ include: typeof payoutInclude }>) {
  if (c.order.status === 'RETURNED') return 0;
  const booked = minor(c.amountToCollect);
  if (c.order.status !== 'PARTIAL_DELIVERY') return booked;
  if (c.collectedAmount !== null) return minor(c.collectedAmount);
  if (c.order.outcomeTotal === null) return null;
  return Math.max(0, booked - (minor(c.order.grandTotal) - minor(c.order.outcomeTotal)));
}
const describe = (p: Parts) => `collected ${fromMinor(p.collected)}, fees ${fromMinor(p.deliveryCharge + p.codFee)}, payout ${fromMinor(p.payout)}`;
/** A money cell: digits with an optional 1-2 decimals, thousands commas allowed; only the payout may be negative. null when it is anything else. */
const cellMoney = (s: string, signed = false): number | null => {
  const t = s.replace(/[,\s]/g, '');
  return (signed ? /^-?\d+(\.\d{1,2})?$/ : /^\d+(\.\d{1,2})?$/).test(t) ? toMinor(t) : null;
};

/**
 * What a Pathao payout line already posted says about a new one for the same consignment: null when nothing was posted yet. A line under another invoice is
 * always a difference. Under the same invoice it is equal when collected, Pathao's whole fee and payout agree (how a webhook splits the fee between delivery
 * charge and COD fee is not a difference).
 */
function judge(prior: PathaoPayoutLine[], invoiceId: string, p: Parts): Outcome | null {
  const l = prior.find((x) => x.invoiceId === invoiceId) ?? prior[0];
  if (!l) return null;
  const q: Parts = { collected: minor(l.collected), deliveryCharge: minor(l.deliveryCharge), codFee: minor(l.codFee), payout: minor(l.payout) };
  if (l.invoiceId !== invoiceId) return { status: 'DIFFERENCE', code: 'DIFFERENCE', reason: `Already posted under invoice ${l.invoiceId} (${describe(q)}); this is invoice ${invoiceId} (${describe(p)})` };
  const same = q.collected === p.collected && q.deliveryCharge + q.codFee === p.deliveryCharge + p.codFee && q.payout === p.payout;
  return same ? { status: 'ALREADY_POSTED' } : { status: 'DIFFERENCE', code: 'DIFFERENCE', reason: `Already posted as ${describe(q)}; this says ${describe(p)}` };
}

/**
 * Pathao payouts (ticket 21): matches what Pathao paid to a consignment and posts it once to Pathao's Partner ledger, from the `order.paid` webhook / Resync
 * (`fromConsignment`) or from an uploaded paid-invoice CSV (`upload`). Both go through `settle`, which locks the consignment, checks what was posted and
 * inserts the (invoice, consignment) line, so the second source or a repeat is a no-op. Anything it cannot post is stored as an issue for a person.
 */
@Injectable()
export class PathaoPayoutService {
  private readonly log = new Logger('PathaoPayout');
  constructor(private readonly db: PrismaService) {}

  /**
   * The webhook / Resync path: posts the payout of a Consignment that has an invoice, from the collected amount and total fee Pathao reported. Nothing is
   * posted (and an issue is listed) while either is unknown; the next event or Resync that brings it posts it. Returns null when there is no invoice yet.
   */
  async fromConsignment(id: string): Promise<Outcome | null> {
    const c = await this.db.consignment.findUnique({ where: { id }, include: { order: { select: { number: true } } } });
    if (!c?.consignmentId || !c.invoiceId) return null;
    const t: Target = { id: c.id, consignmentId: c.consignmentId, orderId: c.orderId, orderNumber: orderNumber(c.order.number) };
    if (c.collectedAmount === null || c.totalFee === null) {
      if (await this.db.pathaoPayoutLine.count({ where: { consignmentId: t.consignmentId } })) return { status: 'ALREADY_POSTED' };
      const missing = [c.collectedAmount === null && 'collected amount', c.totalFee === null && 'total fee'].filter(Boolean).join(' and ');
      const o: Outcome = { status: 'UNMATCHED', code: 'MISSING_AMOUNT', reason: `Pathao paid invoice ${c.invoiceId} but has not reported the ${missing} of ${t.orderNumber}` };
      await this.raise('WEBHOOK', o, c.invoiceId, t.consignmentId);
      return o;
    }
    const total = minor(c.totalFee);
    const deliveryCharge = c.deliveryFee === null ? total : Math.min(minor(c.deliveryFee), total);
    const collected = minor(c.collectedAmount);
    const o = await this.settle('WEBHOOK', t, c.invoiceId, { collected, deliveryCharge, codFee: total - deliveryCharge, payout: collected - total }, null);
    if (o.status === 'DIFFERENCE' || o.status === 'UNMATCHED') await this.raise('WEBHOOK', o, c.invoiceId, t.consignmentId);
    return o;
  }

  /**
   * The upload path: one row per consignment, each posted (or listed) on its own, so a bad row never stops the others. With `into`, the payouts the file agrees
   * with also go into that wallet, one wallet row per invoice, unless they already did (the webhook often posts a payout before its file is uploaded).
   */
  async upload(buf: Buffer, actorId: string, into?: PathaoDepositInput): Promise<PathaoPayoutResultDTO> {
    if (into) await this.depositable(into);
    let table: { record: string[]; info: { lines: number } }[];
    try {
      table = parse(buf, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true, info: true }) as unknown as typeof table;
    } catch (e) {
      throw new BadRequestException(`This is not a readable CSV file: ${(e as Error).message}`);
    }
    const head = table[0]?.record.map((h) => h.trim().toLowerCase()) ?? [];
    const at = Object.fromEntries(COLUMNS.map((k) => [k, head.indexOf(PAYOUT_FILE_HEADERS[k].toLowerCase())])) as Record<Column, number>;
    const lacking = COLUMNS.filter((k) => at[k] < 0).map((k) => PAYOUT_FILE_HEADERS[k]);
    if (lacking.length) throw new BadRequestException(`The file has no ${lacking.map((h) => `"${h}"`).join(', ')} column. Expected columns: ${COLUMNS.map((k) => PAYOUT_FILE_HEADERS[k]).join(', ')}`);
    const body = table.slice(1);
    if (!body.length) throw new BadRequestException('The file has no rows');
    if (body.length > MAX_ROWS) throw new BadRequestException(`The file has more than ${MAX_ROWS} rows; split it`);

    const ids = body.map((r) => (r.record[at.consignmentId] ?? '').trim()).filter(Boolean);
    const found = await this.db.consignment.findMany({ where: { consignmentId: { in: ids } }, include: payoutInclude });
    const byId = new Map(found.map((c) => [c.consignmentId!, c]));
    const rows: PathaoPayoutRowDTO[] = [];
    for (const { record, info } of body) {
      const cell = (k: Column) => (record[at[k]] ?? '').trim();
      const raw = Object.fromEntries(COLUMNS.map((k) => [PAYOUT_FILE_HEADERS[k], cell(k)]));
      const invoiceId = cell('invoiceId'); const consignmentId = cell('consignmentId');
      const nums = { collected: cellMoney(cell('collected')), deliveryCharge: cellMoney(cell('deliveryCharge')), codFee: cellMoney(cell('codFee')), payout: cellMoney(cell('payout'), true) };
      const show = (n: number | null) => (n === null ? null : fromMinor(n));
      const c = byId.get(consignmentId);
      const bad = !invoiceId ? 'Invoice ID is blank' : !consignmentId ? 'Consignment ID is blank' : COLUMNS.filter((k) => k !== 'invoiceId' && k !== 'consignmentId' && nums[k as keyof typeof nums] === null).map((k) => `${PAYOUT_FILE_HEADERS[k]} "${cell(k)}" is not an amount`)[0];
      let o: Outcome;
      if (bad) o = { status: 'UNMATCHED', code: 'BAD_ROW', reason: bad };
      else if (!c) o = { status: 'UNMATCHED', code: 'NO_CONSIGNMENT', reason: 'No consignment with this ID' };
      else {
        const p = nums as Parts;
        const expected = expectedCollection(c);
        const number = orderNumber(c.order.number);
        if (expected === null) {
          o = { status: 'UNMATCHED', code: 'MISSING_AMOUNT', reason: `Partial delivery ${number} has no confirmed collection. Complete return intake or wait for Pathao to report the collected amount, then upload again.` };
        } else if (p.collected !== expected) {
          o = { status: 'UNMATCHED', code: 'AMOUNT_MISMATCH', reason: `Collected ${fromMinor(p.collected)} but the amount to collect on ${number} is ${fromMinor(expected)}` };
        } else {
          o = await this.settle('FILE', { id: c.id, consignmentId, orderId: c.orderId, orderNumber: number }, invoiceId, p, actorId);
        }
        if (o.status === 'DIFFERENCE' || o.status === 'UNMATCHED') await this.raise('FILE', o, invoiceId, consignmentId, raw);
      }
      if (bad || !c) await this.raise('FILE', o, invoiceId || null, consignmentId || null, raw);
      rows.push({ row: info.lines, status: o.status, invoiceId, consignmentId, orderNumber: c ? orderNumber(c.order.number) : null, collected: show(nums.collected), deliveryCharge: show(nums.deliveryCharge), codFee: show(nums.codFee), payout: show(nums.payout), reason: o.reason ?? null });
    }
    const n = (s: PathaoPayoutRowStatus) => rows.filter((r) => r.status === s).length;
    const deposits: { invoiceId: string; amount: string }[] = []; const depositProblems: string[] = [];
    if (into) {
      const agreed = rows.filter((r) => r.status === 'MATCHED' || r.status === 'ALREADY_POSTED');
      for (const invoiceId of new Set(agreed.map((r) => r.invoiceId))) {
        try {
          const d = await this.deposit(invoiceId, into, actorId, agreed.filter((r) => r.invoiceId === invoiceId).map((r) => r.consignmentId));
          if (d) deposits.push({ invoiceId, amount: d.amount });
        } catch (e) {
          if (!(e instanceof HttpException)) throw e;
          depositProblems.push(`${invoiceId}: ${e.message}`);
        }
      }
    }
    return { deposits, depositProblems, matched: n('MATCHED'), alreadyPosted: n('ALREADY_POSTED'), unmatched: n('UNMATCHED'), differences: n('DIFFERENCE'), rows };
  }

  private async depositable(b: PathaoDepositInput) {
    if (b.receivedAt && b.receivedAt > dhakaDay(new Date())) throw fieldError('receivedAt', 'The date cannot be in the future');
    if (!(await this.db.financialAccount.count({ where: { id: b.accountId, isActive: true } }))) throw fieldError('accountId', 'Choose an active wallet');
  }

  /** Puts the payouts of an invoice that are in no wallet yet into one, as a single row. Null when there was nothing left to put anywhere. */
  async deposit(invoiceId: string, b: PathaoDepositInput, actorId: string, consignmentIds?: string[]): Promise<{ id: string; amount: string; orders: number } | null> {
    await this.depositable(b);
    return this.db.$transaction(async (tx) => {
      const only = consignmentIds ? Prisma.sql`AND "consignmentId" IN (${Prisma.join(consignmentIds)})` : Prisma.empty;
      const lines = await tx.$queryRaw<{ id: string; payout: Prisma.Decimal }[]>(Prisma.sql`SELECT id, payout FROM "PathaoPayoutLine" WHERE "invoiceId" = ${invoiceId} AND "depositTransactionId" IS NULL ${only} ORDER BY id FOR UPDATE`);
      const total = lines.reduce((n, l) => n + toMinor(l.payout.toString()), 0);
      if (total === 0) return null;
      const posted = (await postAccountTx(tx, { accountId: b.accountId, direction: total > 0 ? 'IN' : 'OUT', category: 'PATHAO_PAYOUT', amount: Math.abs(total), referenceType: 'pathao-invoice', referenceId: invoiceId, referenceNumber: invoiceId, note: `Pathao payout, ${lines.length} ${lines.length === 1 ? 'order' : 'orders'}`, occurredAt: momentOf(b.receivedAt), actorId }))!;
      await tx.pathaoPayoutLine.updateMany({ where: { id: { in: lines.map((l) => l.id) } }, data: { depositTransactionId: posted.id } });
      return { id: posted.id, amount: fromMinor(total), orders: lines.length };
    });
  }

  /** Takes a deposit back (a wrong wallet or day) with a linked opposite row; its payouts can then be deposited again. */
  async reverseDeposit(id: string, note: string, actorId: string) {
    return this.db.$transaction(async (tx) => {
      const lines = await tx.$queryRaw<{ id: string; invoiceId: string }[]>(Prisma.sql`SELECT id, "invoiceId" FROM "PathaoPayoutLine" WHERE "depositTransactionId" = ${id} ORDER BY id FOR UPDATE`);
      if (!lines[0]) throw new ConflictException('This deposit was already reversed');
      await reverseAccountTx(tx, { referenceType: 'pathao-invoice', referenceId: lines[0].invoiceId, id, note: `Pathao deposit reversed: ${note}`, actorId });
      await tx.pathaoPayoutLine.updateMany({ where: { id: { in: lines.map((l) => l.id) } }, data: { depositTransactionId: null } });
      return { id, invoiceId: lines[0].invoiceId };
    });
  }

  /**
   * Posts one consignment's payout, once. The consignment row is locked, so a webhook and an upload (or two uploads) for it run one after the other and the
   * second sees the first's line; the unique (invoice, consignment) index is the backstop if that ever fails.
   */
  private async settle(source: PathaoPayoutSource, t: Target, invoiceId: string, p: Parts, actorId: string | null): Promise<Outcome> {
    const partner = await this.db.deliveryPartner.findUnique({ where: { courierCode: 'PATHAO' }, select: { id: true } });
    if (!partner) return { status: 'UNMATCHED', code: 'NO_PARTNER', reason: 'No Delivery partner with courier code PATHAO is set up' };
    let o: Outcome;
    try {
      o = await this.db.$transaction(async (tx) => {
        const [locked] = await tx.$queryRaw<{ invoiceId: string | null }[]>(Prisma.sql`SELECT "invoiceId" FROM "Consignment" WHERE id = ${t.id} FOR UPDATE`);
        const currentInvoiceId = locked?.invoiceId ?? null;
        const seen = judge(await tx.pathaoPayoutLine.findMany({ where: { consignmentId: t.consignmentId } }), invoiceId, p);
        if (seen) return seen;
        if (currentInvoiceId && currentInvoiceId !== invoiceId) {
          return { status: 'DIFFERENCE', code: 'DIFFERENCE', reason: `Already linked to invoice ${currentInvoiceId}; this is invoice ${invoiceId} (${describe(p)})` };
        }
        await tx.pathaoPayoutLine.create({ data: { invoiceId, consignmentId: t.consignmentId, orderId: t.orderId, source, collected: fromMinor(p.collected), deliveryCharge: fromMinor(p.deliveryCharge), codFee: fromMinor(p.codFee), payout: fromMinor(p.payout), createdById: actorId } });
        await postPathaoPayout(tx, { partnerId: partner.id, orderId: t.orderId, orderNumber: t.orderNumber, invoiceId, ...p, actorId });
        if (!currentInvoiceId) await tx.consignment.update({ where: { id: t.id }, data: { invoiceId } });
        return { status: 'MATCHED' };
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      o = judge(await this.db.pathaoPayoutLine.findMany({ where: { consignmentId: t.consignmentId } }), invoiceId, p) ?? { status: 'ALREADY_POSTED' };
    }
    if (o.status === 'MATCHED') await this.db.pathaoPayoutIssue.updateMany({ where: { consignmentId: t.consignmentId, resolvedAt: null }, data: { resolvedAt: new Date(), resolveNote: 'Posted' } });
    if (o.status !== 'MATCHED' && o.status !== 'ALREADY_POSTED') this.log.warn(`Pathao payout ${invoiceId} / ${t.consignmentId} not posted: ${o.reason}`);
    return o;
  }

  /** Lists something for a person. The same problem is one row however often it is seen; a closed one stays closed. */
  private raise(source: PathaoPayoutSource, o: Outcome, invoiceId: string | null, consignmentId: string | null, row?: Record<string, string>) {
    const key = [source, o.code, invoiceId ?? '', consignmentId ?? '', row ? createHash('sha1').update(JSON.stringify(row)).digest('hex').slice(0, 16) : ''].join(':');
    return this.db.pathaoPayoutIssue.upsert({ where: { key }, create: { key, code: o.code!, source, invoiceId, consignmentId, reason: o.reason!, row }, update: {} });
  }

  /* ---------- Reads ---------- */

  /** What still needs a person, oldest first. */
  async issues(): Promise<PathaoPayoutIssueDTO[]> {
    const rows = await this.db.pathaoPayoutIssue.findMany({ where: { resolvedAt: null }, orderBy: { createdAt: 'asc' }, take: 500 });
    const cs = await this.db.consignment.findMany({ where: { consignmentId: { in: rows.flatMap((r) => r.consignmentId ?? []) } }, select: { consignmentId: true, order: { select: { number: true } } } });
    const number = new Map(cs.map((c) => [c.consignmentId, orderNumber(c.order.number)]));
    return rows.map((r) => ({ id: r.id, code: r.code, source: r.source, invoiceId: r.invoiceId, consignmentId: r.consignmentId, orderNumber: (r.consignmentId && number.get(r.consignmentId)) || null, reason: r.reason, createdAt: r.createdAt.toISOString() }));
  }

  async resolve(id: string, note: string, actorId: string) {
    const r = await this.db.pathaoPayoutIssue.updateMany({ where: { id, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedById: actorId, resolveNote: note } });
    if (!r.count) throw new NotFoundException('No open issue with this id');
    return { id };
  }

  /** Posted payouts by Pathao invoice, last posted first. `from`/`to` are the days they were posted; `waiting` keeps invoices with money in no wallet yet. */
  async history(f: ListFilter & { waiting?: boolean }, p: Paging | null): Promise<Paginated<PathaoInvoiceDTO> & { totals: { payout: string; waiting: string } }> {
    const n = orderNumberIn(f.q); const at = dhakaBetween(f.from, f.to);
    const hits = f.q ? (await this.db.pathaoPayoutLine.findMany({ where: { OR: [{ invoiceId: { contains: f.q, mode: 'insensitive' } }, { consignmentId: { contains: f.q, mode: 'insensitive' } }, ...(n === null ? [] : [{ order: { number: n } }])] }, distinct: ['invoiceId'], select: { invoiceId: true } })).map((x) => x.invoiceId) : null;
    if (hits && !hits.length) return { ...paged([], 0, p), totals: { payout: '0.00', waiting: '0.00' } };
    interface Row { invoiceId: string; orders: number; collected: string; deliveryCharge: string; codFee: string; payout: string; postedAt: Date; waiting: string; waitingOrders: number }
    const grouped = Prisma.sql`SELECT l."invoiceId", count(*)::int AS orders, sum(l.collected)::text AS collected, sum(l."deliveryCharge")::text AS "deliveryCharge", sum(l."codFee")::text AS "codFee", sum(l.payout)::text AS payout, max(l."createdAt") AS "postedAt",
        COALESCE(sum(l.payout) FILTER (WHERE l."depositTransactionId" IS NULL), 0)::text AS waiting, (count(*) FILTER (WHERE l."depositTransactionId" IS NULL))::int AS "waitingOrders"
      FROM "PathaoPayoutLine" l ${hits ? Prisma.sql`WHERE l."invoiceId" IN (${Prisma.join(hits)})` : Prisma.empty} GROUP BY l."invoiceId"
      HAVING true ${at?.gte ? Prisma.sql`AND max(l."createdAt") >= ${at.gte}` : Prisma.empty} ${at?.lt ? Prisma.sql`AND max(l."createdAt") < ${at.lt}` : Prisma.empty} ${f.waiting ? Prisma.sql`AND COALESCE(sum(l.payout) FILTER (WHERE l."depositTransactionId" IS NULL), 0) <> 0` : Prisma.empty}`;
    const [[sum], rows] = await Promise.all([
      this.db.$queryRaw<{ total: number; payout: string; waiting: string }[]>(Prisma.sql`SELECT count(*)::int AS total, COALESCE(sum(payout::numeric), 0)::text AS payout, COALESCE(sum(waiting::numeric), 0)::text AS waiting FROM (${grouped}) g`),
      this.db.$queryRaw<Row[]>(Prisma.sql`${grouped} ORDER BY "postedAt" DESC, l."invoiceId" DESC ${p ? Prisma.sql`LIMIT ${p.perPage} OFFSET ${(p.page - 1) * p.perPage}` : Prisma.empty}`),
    ]);
    const deposits = await this.db.accountTransaction.findMany({ where: { payoutLines: { some: { invoiceId: { in: rows.map((r) => r.invoiceId) } } } }, orderBy: { seq: 'asc' }, select: { id: true, referenceId: true, direction: true, amount: true, occurredAt: true, account: { select: { id: true, name: true } } } });
    const cash = (v: string) => fromMinor(toMinor(v));
    const items = rows.map((r) => ({
      ...r, collected: cash(r.collected), deliveryCharge: cash(r.deliveryCharge), codFee: cash(r.codFee), payout: cash(r.payout), waiting: cash(r.waiting), postedAt: r.postedAt.toISOString(),
      deposits: deposits.filter((d) => d.referenceId === r.invoiceId).map((d) => ({ id: d.id, amount: `${d.direction === 'OUT' ? '-' : ''}${d.amount.toFixed(2)}`, at: d.occurredAt.toISOString(), account: d.account })),
    }));
    return { ...paged(items, sum!.total, p), totals: { payout: cash(sum!.payout), waiting: cash(sum!.waiting) } };
  }

  async invoiceLines(invoiceId: string): Promise<PathaoInvoiceLineDTO[]> {
    const rows = await this.db.pathaoPayoutLine.findMany({ where: { invoiceId }, orderBy: { createdAt: 'asc' }, include: { order: { select: { number: true } } } });
    if (!rows.length) throw new NotFoundException('No payout was posted for this invoice');
    return rows.map((l) => ({ orderId: l.orderId, orderNumber: orderNumber(l.order.number), consignmentId: l.consignmentId, source: l.source, collected: l.collected.toFixed(2), deliveryCharge: l.deliveryCharge.toFixed(2), codFee: l.codFee.toFixed(2), payout: l.payout.toFixed(2), postedAt: l.createdAt.toISOString(), deposited: !!l.depositTransactionId }));
  }

  /** Delivered or Partial delivery Pathao consignments with no payout line `days` or more Bangladesh calendar days after delivery (7 unless the Dashboard alert setting says otherwise), oldest first. */
  async unpaid(days = UNPAID_AFTER_DAYS): Promise<PathaoUnpaidDTO[]> {
    const rows = await this.db.consignment.findMany({
      where: { consignmentId: { not: null }, order: { status: { in: ['DELIVERED', 'PARTIAL_DELIVERY'] }, pathaoPayoutLines: { none: {} } } },
      include: payoutInclude,
    });
    return rows
      .map((c) => ({ c, at: c.deliveredAt ?? c.lastEventAt ?? c.bookedAt ?? c.createdAt }))
      .map((r) => ({ ...r, age: ageDays(r.at) }))
      .filter((r) => r.age >= days)
      .sort((a, b) => a.at.getTime() - b.at.getTime() || a.c.order.number - b.c.order.number)
      .map(({ c, at, age }) => {
        const collected = c.collectedAmount === null ? expectedCollection(c) : minor(c.collectedAmount);
        return {
          orderId: c.orderId, orderNumber: orderNumber(c.order.number), consignmentId: c.consignmentId!, invoiceId: c.invoiceId, deliveredAt: at.toISOString(), ageDays: age,
          collected: collected === null ? null : fromMinor(collected), fee: c.totalFee?.toFixed(2) ?? null,
          expected: collected !== null && c.totalFee !== null ? fromMinor(collected - minor(c.totalFee)) : null,
        };
      });
  }
}
