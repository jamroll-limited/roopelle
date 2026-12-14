'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { CashReceiptDTO, CashReceiptPartnerDTO, DeliveryManLedgerDTO, PartnerLedgerLineDTO, ReceivableReportDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { Download, Printer } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { Logo } from './logo';
import { useAdmin } from './shell';
import { Denied, download } from './supplier-payments';
import { A, date, day, Dialog, Head, State, Table, useData } from './ui';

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
  const { can, notify } = useAdmin(); const router = useRouter(); const allowed = can(P.LEDGER_RECEIVE); const want = useSearchParams().get('partnerId') ?? ''; const [picked, setPicked] = useState(want);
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
          <Form key={p.id} submit="Take cash" onSubmit={async (v) => { const r = await api<CashReceiptDTO>(`/admin/delivery-partners/${p.id}/cash-receipts`, 'POST', { amount: v.amount, note: v.note }); notify(`Cash receipt ${r.voucherNumber} recorded`); router.push(`/cash-receipts/${r.id}/voucher`); }}>
            <Field name="amount" label="Amount received" inputMode="decimal" placeholder="0.00" />
            <Field name="note" label="Note" optional maxLength={500} />
          </Form>
        </>}
      </section>
      <section aria-label="Unpaid orders">{!p ? <p className="panel py-10 text-center">Choose a Delivery partner to see what he still holds.</p> : !can(P.LEDGER_VIEW) ? null : <State {...report}>{report.data && (row
        ? <Table heads={['Oldest first', 'Reported', 'Charged', 'Paid', 'Still to pay']} empty="">{row.orders.map((o) => <tr key={o.orderId}><td className="whitespace-nowrap"><A href={`/orders/${o.orderId}`}>{o.orderNumber}</A></td><td className="whitespace-nowrap">{day(o.outcomeAt)}<span className="block text-sm">{o.ageDays} {o.ageDays === 1 ? 'day' : 'days'}</span></td><td className="whitespace-nowrap">{formatBDT(o.charged)}</td><td className="whitespace-nowrap">{formatBDT(o.paid)}</td><td className="whitespace-nowrap font-semibold text-ink">{formatBDT(o.remaining)}</td></tr>)}</Table>
        : <p className="panel py-10 text-center">{p.name} holds no unpaid orders.</p>)}</State>}</section>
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
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5"><div><Logo className="h-10 w-auto text-brand" /><p className="mt-3"><b className="text-ink">{title}{x.voucherNumber ? ` ${x.voucherNumber}` : ''}</b><br />{date(x.createdAt)}</p></div><p className="ml-auto text-right">Amount received<br /><b className="text-3xl text-ink">{formatBDT(x.amount)}</b></p></div>
      {x.reversedBy && <p role="status" className="mt-5 rounded-xl border border-brand bg-soft p-3 text-ink"><b>Reversed on {date(x.reversedBy.createdAt)}.</b> {x.reversedBy.note} <Link className="no-print font-semibold text-brand underline" href={`/cash-receipts/${x.reversedBy.id}/voucher`}>See the reversal</Link></p>}
      {x.reversalOfId && <p className="mt-5 text-ink">This cancels cash receipt {x.reversalOfVoucher}. <Link className="no-print font-semibold text-brand underline" href={`/cash-receipts/${x.reversalOfId}/voucher`}>See that voucher</Link></p>}
      <dl className="my-5 grid gap-3 sm:grid-cols-[10rem_1fr]">
        <div className="contents"><dt className="font-semibold text-ink">Received from</dt><dd>{x.partner.name}{x.partner.phone && <span className="block">{x.partner.phone}</span>}</dd></div>
        <div className="contents"><dt className="font-semibold text-ink">Note</dt><dd>{x.note || '—'}</dd></div>
        <div className="contents"><dt className="font-semibold text-ink">Entered by</dt><dd>{x.createdByName ?? '—'}</dd></div>
      </dl>
      <h2 className="mb-2 text-lg">{x.reversalOfId ? 'Orders put back as unpaid' : 'Orders paid'}</h2>
      {x.orders.length ? <table className="tbl mb-5"><thead><tr><th scope="col">Order</th><th scope="col">Amount</th></tr></thead><tbody>{x.orders.map((o) => <tr key={o.orderId}><td>{o.orderNumber}</td><td className="whitespace-nowrap">{formatBDT(o.amount)}</td></tr>)}</tbody></table> : <p className="mb-5">No order.</p>}
      {x.unallocated !== '0.00' && <p className="mb-5">{x.reversalOfId ? 'Credit taken back' : 'Kept as credit for the next orders'}: <b className="text-ink">{formatBDT(x.unallocated.replace('-', ''))}</b></p>}
      <p className="border-t border-line pt-4 text-lg"><b className="text-ink">Balance he holds after this entry: {holds(x.balanceAfter)}</b></p>
    </article>
    <ReverseDialog receipt={reversing ? x : null} onClose={() => setReversing(false)} onDone={async (rid) => { router.push(`/cash-receipts/${rid}/voucher`); }} />
  </>}</State>;
}

/** One Delivery partner's whole ledger for the office: every line, the balance, the voucher of each Cash receipt, and Reverse for a wrong one. */
export function PartnerLedger({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<DeliveryManLedgerDTO>(allowed ? `/admin/delivery-men/${id}/ledger` : null); const [reversing, setReversing] = useState<PartnerLedgerLineDTO | null>(null); const l = r.data;
  if (!allowed) return <Denied title="Partner ledger" what="see Delivery partner ledgers" />;
  return <><Head title={l?.partner ? `Ledger of ${l.partner.name}` : 'Partner ledger'}>{can(P.LEDGER_RECEIVE) && <Link href={`/cash-receipt?partnerId=${id}`} className="btn btn-sm">Cash receipt</Link>}</Head>
    <State {...r}>{l && <>
      <dl className="panel mb-4"><dt className="text-sm">Holds (cash collected and Missing goods, less cash received)</dt><dd className="mt-1 text-2xl font-semibold text-ink">{holds(l.balance)}</dd></dl>
      <LedgerTable lines={l.lines} links onReverse={can(P.LEDGER_RECEIVE) ? setReversing : undefined} />
    </>}</State>
    <ReverseDialog receipt={reversing && reversing.paymentId ? { id: reversing.paymentId, amount: reversing.amount.replace('-', ''), voucherNumber: reversing.voucherNumber } : null} onClose={() => setReversing(null)} onDone={async () => { await r.reload(); }} /></>;
}

/** What each Delivery partner still holds: his unpaid orders oldest first, with his total. The totals are the sum of the partners' ledger balances. */
export function ReceivableReport() {
  const { can, notify } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<ReceivableReportDTO>(allowed ? '/admin/reports/receivable' : null); const [exporting, setExporting] = useState(false); const d = r.data;
  if (!allowed) return <Denied title="Receivable report" what="see what Delivery partners hold" />;
  const cards: [string, string | undefined][] = [['Held by Delivery partners', d?.totals.balance], ['Unpaid on orders', d?.totals.owed], ['Paid ahead (credit)', d?.totals.credit]];
  return <><Head title="Receivable report"><button type="button" className="btn btn-outline btn-sm" disabled={exporting} onClick={async () => { setExporting(true); try { await download('/api/v1/admin/reports/receivable/export.csv', 'partner-receivable.csv'); } catch (e) { notify((e as Error).message); } finally { setExporting(false); } }}><Download size={16} aria-hidden />Export CSV</button></Head>
    <State {...r}>{d && <>
      <dl className="mb-6 grid gap-3 sm:grid-cols-3">{cards.map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="mt-1 text-2xl font-semibold text-ink">{holds(v ?? '0')}</dd></div>)}</dl>
      <Table heads={['Order', 'Outcome reported', 'Charged', 'Paid', 'Still to pay']} empty="No Delivery partner holds any cash.">{d.rows.length ? [
        ...d.rows.flatMap((x) => [
          <tr key={x.id} className="bg-soft"><td colSpan={4}><A href={`/partner-ledger/${x.id}`}>{x.name}</A>{x.phone && <span className="ml-3">{x.phone}</span>}<span className="block">Holds {holds(x.balance)} · oldest {x.oldestDays} {x.oldestDays === 1 ? 'day' : 'days'}{x.credit !== '0.00' ? ` · paid ahead ${formatBDT(x.credit)}` : ''}</span></td><td>{can(P.LEDGER_RECEIVE) && <Link className="btn btn-outline btn-sm" href={`/cash-receipt?partnerId=${x.id}`}>Take cash</Link>}</td></tr>,
          ...x.orders.map((o) => <tr key={`${x.id}-${o.orderId}`}><td className="whitespace-nowrap"><A href={`/orders/${o.orderId}`}>{o.orderNumber}</A></td><td className="whitespace-nowrap">{day(o.outcomeAt)}<span className="block text-sm">{o.ageDays} {o.ageDays === 1 ? 'day' : 'days'}</span></td><td className="whitespace-nowrap">{formatBDT(o.charged)}</td><td className="whitespace-nowrap">{formatBDT(o.paid)}</td><td className="whitespace-nowrap font-semibold text-ink">{formatBDT(o.remaining)}</td></tr>),
        ]),
        <tr key="total"><td className="font-semibold text-ink" colSpan={4}>Total · {d.totals.partners} {d.totals.partners === 1 ? 'partner' : 'partners'} · {d.totals.orders} unpaid {d.totals.orders === 1 ? 'order' : 'orders'}</td><td className="whitespace-nowrap font-semibold text-ink">{holds(d.totals.balance)}</td></tr>,
      ] : []}</Table>
    </>}</State></>;
}
