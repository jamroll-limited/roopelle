'use client';
import { AGING_BUCKETS, PERMISSIONS as P } from '@roopelle/shared/enums';
import type { CashReceiptDTO, CashReceiptPartnerDTO, CashReceiptRowDTO, MoneyPage, PartnerLedgerLineDTO, PartnerStatementDTO, ReceivableReportDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client';
import { ExportButton, Figures, FilterBar, METHOD_LABEL, MethodField, methodPick, todayIso, useWallets, WalletField, walletPick } from './accounts';
import { Field, Form } from './form';
import { Logo } from './logo';
import { useAdmin } from './shell';
import { Denied } from './supplier-payments';
import { A, Badge, date, day, Dialog, Empty, Head, Pager, State, Table, useData, useListState } from './ui';

/** Above zero the Delivery man holds that much of Roopelle's cash; below zero he has paid ahead and it is his credit. */
export const holds = (balance: string) => (balance.startsWith('-') ? `${formatBDT(balance.slice(1))} credit` : formatBDT(balance));
const signed = (amount: string) => (amount.startsWith('-') ? formatBDT(amount) : `+${formatBDT(amount)}`);

/**
 * The Partner ledger lines, oldest first, each with its running balance. `+` adds to what he holds (cash collected, Missing goods), `-` takes off (Cash receipt).
 * `links` adds the order and voucher links (office screens only: a Delivery man cannot open those pages); a reversed Cash receipt says so. `onReverse` adds the Reverse button staff with `ledger.receive` get.
 */
export function LedgerTable({ lines, links, onReverse }: { lines: PartnerLedgerLineDTO[]; links?: boolean; onReverse?: (l: PartnerLedgerLineDTO) => void }) {
  return <Table heads={['Date', 'Entry', 'Amount', 'Balance', ...(onReverse ? [''] : [])]} empty="No ledger entries yet.">{lines.map((x) => <tr key={x.id}>
    <td>{day(x.date)}</td>
    <td>{x.note}{x.reversed && <span className="block text-sm font-semibold text-brand-dark">Reversed</span>}
      <span className="mt-1 flex flex-wrap gap-x-4 text-sm">
        {links && x.orderId && x.orderNumber && <A href={`/orders/${x.orderId}`}>{x.orderNumber}</A>}
        {links && x.paymentId && x.voucherNumber && <A href={`/cash-receipts/${x.paymentId}/voucher`}>Voucher {x.voucherNumber}</A>}
      </span></td>
    <td className="whitespace-nowrap font-semibold text-ink">{signed(x.amount)}</td>
    <td className="whitespace-nowrap">{holds(x.balance)}</td>
    {onReverse && <td>{x.kind === 'PAYMENT' && !x.reversed && <button type="button" className="btn btn-outline btn-sm" onClick={() => onReverse(x)}>Reverse</button>}</td>}
  </tr>)}</Table>;
}

/** A wrong Cash receipt is cancelled by a second row with a reason; the first stays on the ledger and so does the second. */
function ReverseDialog({ receipt, onClose, onDone }: { receipt: { id: string; amount: string; voucherNumber: string | null } | null; onClose: () => void; onDone: (reversalId: string) => Promise<void> }) {
  const { notify } = useAdmin();
  return <Dialog open={!!receipt} onClose={onClose} title="Reverse cash receipt">{receipt && <Form submit="Reverse cash receipt" onSubmit={async (v) => { const r = await api<CashReceiptDTO>(`/admin/cash-receipts/${receipt.id}/reverse`, 'POST', { note: v.note }); onClose(); notify('Cash receipt reversed'); await onDone(r.id); }}>
    <p>This cancels cash receipt {receipt.voucherNumber} of {formatBDT(receipt.amount)} with a second entry. Both entries stay on the ledger, the orders it paid are unpaid again and the balance goes back up by {formatBDT(receipt.amount)}.</p>
    <Field name="note" label="Why is it reversed?" as="textarea" maxLength={500} />
  </Form>}</Dialog>;
}

/** Accounts takes the cash a Delivery man hands over. The oldest unpaid orders are paid first; anything left over stays as his credit. */
export function CashReceiptScreen() {
  const { can, notify } = useAdmin(); const router = useRouter(); const allowed = can(P.LEDGER_RECEIVE); const want = useSearchParams().get('partnerId') ?? ''; const [picked, setPicked] = useState(want); const [method, setMethod] = useState('CASH');
  const partners = useData<CashReceiptPartnerDTO[]>(allowed ? '/admin/cash-receipts/partners' : null);
  const report = useData<ReceivableReportDTO>(allowed && can(P.LEDGER_VIEW) ? '/admin/reports/receivable' : null);
  if (!allowed) return <Denied title="Cash receipt" what="take cash from a Delivery man" />;
  const p = partners.data?.find((x) => x.id === picked); const row = report.data?.rows.find((x) => x.id === picked);
  return <><Head title="Cash receipt">{p && can(P.LEDGER_VIEW) && <Link href={`/partner-ledger/${p.id}`} className="btn btn-outline btn-sm">His ledger</Link>}</Head>
    <p className="mb-4">Take the cash a Delivery man hands over. It pays his oldest unpaid orders first.</p>
    <State {...partners}>{partners.data && <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,26rem)_1fr]">
      <section className="panel grid gap-4" aria-label="Take cash">
        <div><label htmlFor="partner" className="label">Delivery partner</label>
          <select id="partner" className="field" value={picked} onChange={(e) => setPicked(e.target.value)}><option value="">Choose a Delivery partner</option>{partners.data.map((x) => <option key={x.id} value={x.id}>{x.name} · {holds(x.balance)}</option>)}</select></div>
        {p && <>
          <p>Holds <b className="text-ink">{holds(p.balance)}</b> · {p.unpaidOrders} unpaid {p.unpaidOrders === 1 ? 'order' : 'orders'}{p.phone ? ` · ${p.phone}` : ''}</p>
          <Form key={p.id} submit="Take cash" onSubmit={async (v) => { const r = await api<CashReceiptDTO>(`/admin/delivery-partners/${p.id}/cash-receipts`, 'POST', v); notify(`Cash receipt ${r.voucherNumber} recorded`); router.push(`/cash-receipts/${r.id}/voucher`); }}>
            <Field name="amount" label="Amount received"  inputMode="decimal" placeholder="0.00" />
            <MethodField value={method} onChange={setMethod} label="Received by" />
            <Field name="reference" label="Reference" optional={method === 'CASH'} maxLength={120} autoComplete="off" hint={method === 'CASH' ? undefined : 'The bank deposit or mobile banking transaction number.'} />
            <WalletField method={method} label="Put in" />
            <Field name="receivedAt" label="Date received" type="date" max={todayIso()} defaultValue={todayIso()} />
            <Field name="note" label="Note" optional maxLength={500} />
          </Form>
        </>}
      </section>
      <section aria-label="Unpaid orders">{!p ? <Empty>Choose a Delivery partner to see what he still holds.</Empty> : !can(P.LEDGER_VIEW) ? null : <State {...report}>{report.data && (row
        ? <Table heads={['Oldest first', 'Reported', 'Charged', 'Paid', 'Still to pay']} empty="">{row.orders.map((o) => <tr key={o.orderId}><td className="whitespace-nowrap"><A href={`/orders/${o.orderId}`}>{o.orderNumber}</A></td><td className="whitespace-nowrap">{day(o.outcomeAt)}<span className="block text-sm">{o.ageDays} {o.ageDays === 1 ? 'day' : 'days'}</span></td><td className="whitespace-nowrap">{formatBDT(o.charged)}</td><td className="whitespace-nowrap">{formatBDT(o.paid)}</td><td className="whitespace-nowrap font-semibold text-ink">{formatBDT(o.remaining)}</td></tr>)}</Table>
        : <Empty>{p.name} holds no unpaid orders.</Empty>)}</State>}</section>
    </div>}</State></>;
}

/** Printable voucher of one Cash receipt (or of its reversal): who paid, what it paid off, what stayed as credit, and his balance after it. */
export function CashVoucher({ id }: { id: string }) {
  const { can } = useAdmin(); const router = useRouter(); const allowed = can(P.LEDGER_VIEW); const r = useData<CashReceiptDTO>(allowed ? `/admin/cash-receipts/${id}` : null); const x = r.data; const [reversing, setReversing] = useState(false);
  if (!allowed) return <Denied title="Cash receipt voucher" what="see cash receipts" />;
  const title = x?.reversalOfId ? 'Cash receipt reversal' : 'Cash receipt voucher';
  return <State {...r}>{x && <>
    <div className="no-print"><Head title={title}>
      <Link href={`/partner-ledger/${x.partner.id}`} className="btn btn-outline btn-sm">His ledger</Link>
      {can(P.LEDGER_RECEIVE) && !x.reversalOfId && !x.reversedBy && <button type="button" className="btn btn-outline btn-sm" onClick={() => setReversing(true)}>Reverse</button>}
      <button type="button" className="btn btn-sm" onClick={() => window.print()}><Printer size={16} aria-hidden />Print</button>
    </Head></div>
    <article className="panel mx-auto max-w-3xl p-8">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5"><div><Logo className="h-10 w-auto text-brand" /><p className="mt-3"><b className="text-ink">{title}{x.voucherNumber ? ` ${x.voucherNumber}` : ''}</b><br />{day(x.receivedAt)}</p></div><p className="ml-auto text-right">Amount received<br /><b className="text-3xl text-ink">{formatBDT(x.amount)}</b></p></div>
      {x.reversedBy && <p role="status" className="mt-5 rounded-xl border border-brand bg-soft p-3 text-ink"><b>Reversed on {date(x.reversedBy.createdAt)}.</b> {x.reversedBy.note} <Link className="no-print font-semibold text-brand underline" href={`/cash-receipts/${x.reversedBy.id}/voucher`}>See the reversal</Link></p>}
      {x.reversalOfId && <p className="mt-5 text-ink">This cancels cash receipt {x.reversalOfVoucher}. <Link className="no-print font-semibold text-brand underline" href={`/cash-receipts/${x.reversalOfId}/voucher`}>See that voucher</Link></p>}
      <dl className="my-5 grid gap-3 sm:grid-cols-[10rem_1fr]">
        <div className="contents"><dt className="font-semibold text-ink">Received from</dt><dd>{x.partner.name}{x.partner.phone && <span className="block">{x.partner.phone}</span>}</dd></div>
        <div className="contents"><dt className="font-semibold text-ink">Received by</dt><dd>{METHOD_LABEL[x.method] ?? x.method}{x.reference && `, ${x.reference}`}{x.account && <span className="block">{x.account.name}</span>}</dd></div>
        <div className="contents"><dt className="font-semibold text-ink">Note</dt><dd>{x.note || '—'}</dd></div>
        <div className="contents"><dt className="font-semibold text-ink">Entered by</dt><dd>{x.createdByName ?? '—'}, {date(x.createdAt)}</dd></div>
      </dl>
      <h2 className="mb-2 text-lg">{x.reversalOfId ? 'Orders put back as unpaid' : 'Orders paid'}</h2>
      {x.orders.length ? <table className="tbl mb-5"><thead><tr><th scope="col">Order</th><th scope="col">Amount</th></tr></thead><tbody>{x.orders.map((o) => <tr key={o.orderId}><td>{o.orderNumber}</td><td className="whitespace-nowrap">{formatBDT(o.amount)}</td></tr>)}</tbody></table> : <p className="mb-5">No order.</p>}
      {x.unallocated !== '0.00' && <p className="mb-5">{x.reversalOfId ? 'Credit taken back' : 'Kept as credit for the next orders'}: <b className="text-ink">{formatBDT(x.unallocated.replace('-', ''))}</b></p>}
      <p className="border-t border-line pt-4 text-lg"><b className="text-ink">Balance he holds after this entry: {holds(x.balanceAfter)}</b></p>
    </article>
    <ReverseDialog receipt={reversing ? x : null} onClose={() => setReversing(false)} onDone={async (rid) => { router.push(`/cash-receipts/${rid}/voucher`); }} />
  </>}</State>;
}

const KINDS: [string, string][] = [['CASH_COLLECTED', 'Cash collected'], ['MISSING_GOODS', 'Missing goods'], ['PAYMENT', 'Cash receipt'], ['REVERSAL', 'Reversal'], ['DELIVERY_CHARGE', 'Delivery charge'], ['COD_FEE', 'COD fee'], ['PATHAO_PAYOUT', 'Pathao payout']];

/** One Delivery partner's ledger for the office: the days and entries asked for, the balance around them, the voucher of each Cash receipt, and Reverse for a wrong one. */
export function PartnerLedger({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const s = useListState(); const r = useData<PartnerStatementDTO>(allowed ? `/admin/partner-ledger/${id}?${s.query}` : null); const [reversing, setReversing] = useState<PartnerLedgerLineDTO | null>(null); const l = r.data;
  if (!allowed) return <Denied title="Partner ledger" what="see Delivery partner ledgers" />;
  return <><Head title={l ? `Ledger of ${l.partner.name}` : 'Partner ledger'}><ExportButton url={`/admin/partner-ledger/${id}/export.csv?${s.query}`} name="partner-ledger.csv" disabled={!l} />{can(P.LEDGER_RECEIVE) && <Link href={`/cash-receipt?partnerId=${id}`} className="btn btn-sm">Take cash</Link>}</Head>
    <FilterBar find="Order, voucher or note" picks={[['kind', 'Entry', KINDS]]} />
    <State {...r}>{l && <>
      <Figures cols="sm:grid-cols-2 xl:grid-cols-4" items={[{ label: 'Holds now', value: holds(l.balance), hint: 'Cash collected and Missing goods, less cash received.' }, { label: 'Before these days', value: holds(l.opening) }, { label: 'Added / taken off', value: `${formatBDT(l.added)} / ${formatBDT(l.taken)}`, hint: `${l.total} ${l.total === 1 ? 'entry' : 'entries'} shown` }, { label: 'After these days', value: holds(l.closing) }]} />
      <LedgerTable lines={l.lines} links onReverse={can(P.LEDGER_RECEIVE) ? setReversing : undefined} />
    </>}</State>
    <ReverseDialog receipt={reversing && reversing.paymentId ? { id: reversing.paymentId, amount: reversing.amount.replace('-', ''), voucherNumber: reversing.voucherNumber } : null} onClose={() => setReversing(null)} onDone={async () => { await r.reload(); }} /></>;
}

/** What each Delivery partner still holds: his unpaid orders oldest first, with his total and how old it is. The totals are the sum of the partners' ledger balances. */
export function ReceivableReport() {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<ReceivableReportDTO>(allowed ? '/admin/reports/receivable' : null); const d = r.data;
  if (!allowed) return <Denied title="Receivable report" what="see what Delivery partners hold" />;
  const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;
  return <><Head title="Receivable report"><ExportButton url="/admin/reports/receivable/export.csv" name="partner-receivable.csv" /></Head>
    <State {...r}>{d && <>
      <Figures items={[{ label: 'Held by Delivery partners', value: holds(d.totals.balance), hint: d.overduePartners ? <span className="font-semibold text-brand-dark">{d.overduePartners} overdue</span> : undefined }, { label: 'Unpaid on orders', value: holds(d.totals.owed) }, { label: 'Paid ahead (credit)', value: formatBDT(d.totals.credit) }]} />
      <h2 className="sec-h">Unpaid by age</h2>
      <Figures cols="grid-cols-2 xl:grid-cols-4" items={AGING_BUCKETS.map((b, i) => ({ label: `${b} days`, value: formatBDT(d.aging[i] ?? '0'), tone: i === 3 && d.aging[i] !== '0.00' ? 'bad' as const : undefined }))} />
      <p className="mb-3">A partner is overdue when his oldest unpaid order is more than {days(d.overdueAfterDays)} old. The limit is set under Store settings.</p>
      <Table heads={['Order', 'Outcome reported', 'Charged', 'Paid', 'Still to pay']} empty="No Delivery partner holds any cash.">{d.rows.length ? [
        ...d.rows.flatMap((x) => [
          <tr key={x.id} className="bg-soft"><td colSpan={4}><A href={`/partner-ledger/${x.id}`}>{x.name}</A>{x.phone && <span className="ml-3">{x.phone}</span>}{x.overdue && <span className="ml-3"><Badge value="Overdue" tone="bad" /></span>}<span className="block">Holds {holds(x.balance)} · oldest {days(x.oldestDays)}{x.credit !== '0.00' ? ` · paid ahead ${formatBDT(x.credit)}` : ''}</span></td><td>{can(P.LEDGER_RECEIVE) && <Link className="btn btn-outline btn-sm" href={`/cash-receipt?partnerId=${x.id}`}>Take cash</Link>}</td></tr>,
          ...x.orders.map((o) => <tr key={`${x.id}-${o.orderId}`}><td className="whitespace-nowrap"><A href={`/orders/${o.orderId}`}>{o.orderNumber}</A></td><td className="whitespace-nowrap">{day(o.outcomeAt)}<span className={`block text-sm ${o.ageDays > d.overdueAfterDays ? 'font-semibold text-brand-dark' : ''}`}>{days(o.ageDays)}</span></td><td className="whitespace-nowrap">{formatBDT(o.charged)}</td><td className="whitespace-nowrap">{formatBDT(o.paid)}</td><td className="whitespace-nowrap font-semibold text-ink">{formatBDT(o.remaining)}</td></tr>),
        ]),
        <tr key="total"><td className="font-semibold text-ink" colSpan={4}>Total · {d.totals.partners} {d.totals.partners === 1 ? 'partner' : 'partners'} · {d.totals.orders} unpaid {d.totals.orders === 1 ? 'order' : 'orders'}</td><td className="whitespace-nowrap font-semibold text-ink">{holds(d.totals.balance)}</td></tr>,
      ] : []}</Table>
    </>}</State></>;
}

/** Every Cash receipt and reversal. The total nets a receipt against its reversal. */
export function CashReceipts() {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const s = useListState(); const wallets = useWallets(allowed); const partners = useData<CashReceiptPartnerDTO[]>(allowed && can(P.LEDGER_RECEIVE) ? '/admin/cash-receipts/partners' : null).data;
  const r = useData<MoneyPage<CashReceiptRowDTO>>(allowed ? `/admin/cash-receipts?${s.query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Cash receipts" what="see cash receipts" />;
  return <><Head title="Cash receipts"><ExportButton url={`/admin/cash-receipts/export.csv?${s.query}`} name="cash-receipts.csv" disabled={!d?.total} />{can(P.LEDGER_RECEIVE) && <Link href="/cash-receipt" className="btn btn-sm">Take cash</Link>}</Head>
    <FilterBar find="Voucher, reference or partner" picks={[...(partners ? [['partnerId', 'Partner', partners.map((x) => [x.id, x.name])] as [string, string, [string, string][]]] : []), methodPick, walletPick(wallets)]} />
    <State {...r}>{d && <><p className="mb-3">{d.total} {d.total === 1 ? 'entry' : 'entries'} · net <b className="text-ink">{formatBDT(d.totalAmount)}</b></p>
      <Table heads={['Received', 'Voucher', 'Delivery partner', 'Method', 'Wallet', 'Amount']} empty="No cash receipts match.">{d.items.map((x) => <tr key={x.id}>
        <td className="whitespace-nowrap">{day(x.receivedAt)}<span className="block text-xs">{x.createdBy ?? '—'}</span></td>
        <td><A href={`/cash-receipts/${x.id}/voucher`}>{x.voucherNumber ?? `Reversal of ${x.reversalOfVoucher}`}</A>{x.reversed && <span className="block text-sm font-semibold text-brand-dark">Reversed</span>}{x.note && <span className="block text-xs">{x.note}</span>}</td>
        <td><A href={`/partner-ledger/${x.partner.id}`}>{x.partner.name}</A></td><td>{METHOD_LABEL[x.method] ?? x.method}{x.reference && <span className="block text-xs break-all">{x.reference}</span>}</td><td>{x.account?.name ?? '—'}</td>
        <td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(x.amount)}</td></tr>)}</Table>
      <Pager page={d.page} totalPages={d.totalPages} total={d.total} sizes /></>}</State></>;
}
