'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { Paginated, PathaoInvoiceDTO, PathaoInvoiceLineDTO, PathaoPayoutIssueDTO, PathaoPayoutResultDTO, PathaoPayoutRowStatus, PathaoUnpaidDTO } from '@roopelle/shared';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import { useState } from 'react';
import { api } from '@/lib/client';
import { ExportButton, Figures, FilterBar, ReasonDialog, todayIso, useWallets, WalletField } from './accounts';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Denied } from './supplier-payments';
import { A, Act, date, day, Dialog, Head, label, Pager, State, Table, TONE, useData, useListState, type Tone } from './ui';

const ROW_TONE: Record<PathaoPayoutRowStatus, Tone> = { MATCHED: 'ok', ALREADY_POSTED: 'info', UNMATCHED: 'bad', DIFFERENCE: 'warn' };
const money = (v: string | null) => (v === null ? '—' : formatBDT(v));
const ISSUES = '/admin/pathao/payouts/issues';

/** Accounts uploads Pathao's paid-invoice file. Each row is posted to the Pathao ledger or listed under "Needs a person"; nothing in the file stops the other rows. */
export function PathaoPayouts() {
  const { can } = useAdmin(); const s = useListState(); const history = s.get('tab') === 'history';
  if (!can(P.LEDGER_VIEW)) return <Denied title="Pathao payouts" what="see Pathao payouts" />;
  return <><Head title="Pathao payouts" />
    <div role="group" aria-label="Show" className="mb-4 flex flex-wrap gap-2">{([['', 'Upload and problems'], ['history', 'Posted payouts']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={history === !!v} className={`btn btn-sm ${history === !!v ? '' : 'btn-outline'}`} onClick={() => s.set({ tab: v })}>{l}</button>)}</div>
    {history ? <PayoutHistory /> : <PayoutUpload />}</>;
}

/** Every posted invoice: what Pathao collected, kept and paid, and which wallet it went to. */
function PayoutHistory() {
  const { can, notify } = useAdmin(); const receive = can(P.LEDGER_RECEIVE); const s = useListState(); const r = useData<Paginated<PathaoInvoiceDTO> & { totals: { payout: string; waiting: string } }>(`/admin/pathao/payouts/history?${s.query}`); const d = r.data; const wallets = useWallets(receive);
  const [open, setOpen] = useState<string | null>(null); const [putting, setPutting] = useState<PathaoInvoiceDTO | null>(null); const [taking, setTaking] = useState<{ id: string; invoiceId: string; amount: string; wallet: string } | null>(null); const linesRes = useData<PathaoInvoiceLineDTO[]>(open ? `/admin/pathao/payouts/history/${encodeURIComponent(open)}` : null); const lines = linesRes.data;
  return <>
    <div className="flex flex-wrap items-start justify-between gap-3"><FilterBar find="Invoice, consignment or order" picks={[['waiting', 'Wallet', [['1', 'Not in a wallet yet']]]]} /><ExportButton url={`/admin/pathao/payouts/history/export.csv?${s.query}`} name="pathao-payouts.csv" disabled={!d?.total} /></div>
    <State {...r}>{d && <>
      <Figures items={[{ label: 'Invoices', value: String(d.total) }, { label: 'Net payout', value: formatBDT(d.totals.payout) }, { label: 'Not in a wallet', value: formatBDT(d.totals.waiting), hint: 'Payouts nobody has placed in a wallet. Older ones may be part of an opening balance already.' }]} />
      <Table heads={['Invoice', 'Orders', 'Collected', 'Delivery fee', 'COD fee', 'Net payout', 'Wallet', '']} empty="No posted payouts match.">{d.items.flatMap((x) => [
        <tr key={x.invoiceId}><td><b className="break-all text-ink">{x.invoiceId}</b><span className="block text-xs">Posted {day(x.postedAt)}</span></td><td>{x.orders}</td><td className="whitespace-nowrap">{formatBDT(x.collected)}</td><td className="whitespace-nowrap">{formatBDT(x.deliveryCharge)}</td><td className="whitespace-nowrap">{formatBDT(x.codFee)}</td><td className="font-semibold whitespace-nowrap text-ink">{formatBDT(x.payout)}</td>
          <td>{x.deposits.map((p) => <span key={p.id} className="block">{p.account.name}, {formatBDT(p.amount)}, {day(p.at)}{receive && <> <Act danger aria-label={`Take back the deposit of ${x.invoiceId}`} onClick={() => setTaking({ id: p.id, invoiceId: x.invoiceId, amount: p.amount, wallet: p.account.name })}>Take back</Act></>}</span>)}{x.waiting !== '0.00' && <span className="block text-sm">{formatBDT(x.waiting)} not placed</span>}</td>
          <td><span className="acts">{receive && x.waiting !== '0.00' && !!wallets?.length && <Act aria-label={`Put ${x.invoiceId} in a wallet`} onClick={() => setPutting(x)}>Put in wallet</Act>}<Act aria-expanded={open === x.invoiceId} aria-label={`Orders of ${x.invoiceId}`} onClick={() => setOpen(open === x.invoiceId ? null : x.invoiceId)}>Orders</Act></span></td></tr>,
        ...(open === x.invoiceId ? (lines ?? []).map((l) => <tr key={`${x.invoiceId}-${l.consignmentId}`} className="bg-soft"><td><A href={`/orders/${l.orderId}`}>{l.orderNumber}</A><span className="block text-xs">{l.consignmentId}</span></td><td /><td className="whitespace-nowrap">{formatBDT(l.collected)}</td><td className="whitespace-nowrap">{formatBDT(l.deliveryCharge)}</td><td className="whitespace-nowrap">{formatBDT(l.codFee)}</td><td className="whitespace-nowrap">{formatBDT(l.payout)}</td><td>{l.deposited ? 'In a wallet' : 'Not placed'}</td><td /></tr>) : []),
      ])}</Table>
      <Pager page={d.page} totalPages={d.totalPages} total={d.total} sizes /></>}</State>
    <Dialog open={!!putting} onClose={() => setPutting(null)} title={putting ? `Payout of invoice ${putting.invoiceId}` : ''}>{putting && <Form submit="Put in wallet" onSubmit={async (v) => { await api(`/admin/pathao/payouts/history/${encodeURIComponent(putting.invoiceId)}/deposit`, 'POST', v); setPutting(null); notify('Payout placed in the wallet'); await Promise.all([r.reload(), linesRes.reload()]); }}>
      <p>{putting.waiting.startsWith('-') ? <>Pathao charged <b className="text-ink">{formatBDT(putting.waiting.slice(1))}</b> more than it collected. Which wallet did it leave?</> : <>Which wallet did Pathao pay <b className="text-ink">{formatBDT(putting.waiting)}</b> into?</>}</p>
      <WalletField method="BANK" /><Field name="receivedAt" label="Date on the statement" type="date" max={todayIso()} defaultValue={todayIso()} />
    </Form>}</Dialog>
    <ReasonDialog open={!!taking} title="Take back deposit" submit="Take back" onClose={() => setTaking(null)} onSubmit={async (note) => { await api(`/admin/pathao/payouts/deposits/${taking!.id}/reverse`, 'POST', { note }); notify('Deposit taken back'); await Promise.all([r.reload(), linesRes.reload()]); }}><p>{taking && (taking.amount.startsWith('-') ? `${formatBDT(taking.amount.slice(1))} is put back into ${taking.wallet} with a second entry. The payout can then be put in the right wallet.` : `${formatBDT(taking.amount)} is taken out of ${taking.wallet} with a second entry. The payout can then be put in the right wallet.`)}</p></ReasonDialog>
  </>;
}

function PayoutUpload() {
  const { can, notify } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const receive = can(P.LEDGER_RECEIVE);
  const issues = useData<PathaoPayoutIssueDTO[]>(allowed ? ISSUES : null);
  const [result, setResult] = useState<PathaoPayoutResultDTO | null>(null); const [open, setOpen] = useState<PathaoPayoutIssueDTO | null>(null);
  const counts: [string, number][] = result ? [['Posted', result.matched], ['Already posted', result.alreadyPosted], ['Unmatched', result.unmatched], ['Differences', result.differences]] : [];
  return <>
    {receive && <section className="panel mb-6" aria-label="Upload paid-invoice file">
      <h2 className="mb-1 text-lg">Upload paid-invoice file</h2>
      <p className="mb-3">Pathao's paid-invoice CSV. Each row posts the delivery charge and COD fee on its order and the money Pathao paid. A row already posted is skipped, so the same file can be uploaded twice.</p>
      <Form submit="Upload and post" className="grid max-w-3xl items-start gap-4 sm:grid-cols-3 [&>.btn]:justify-self-start sm:[&>.btn]:col-span-3" onSubmit={async (_v, f) => { const r = await api<PathaoPayoutResultDTO>('/admin/pathao/payouts/upload', 'POST', new FormData(f)); setResult(r); f.reset(); notify(`${r.matched} ${r.matched === 1 ? 'payout' : 'payouts'} posted${r.deposits.length ? `, ${formatBDT(fromMinor(r.deposits.reduce((n, x) => n + toMinor(x.amount), 0)))} put in the wallet` : ''}`); await issues.reload(); }}>
        <Field name="file" label="Paid-invoice file" type="file" accept=".csv,text/csv" />
        <PayoutWallet />
      </Form>
    </section>}
    {result && <section className="mb-6" aria-label="Upload result">
      <h2 className="sec-h">Result</h2>
      {result.depositProblems.length > 0 && <div role="alert" className="panel mb-4"><p className="font-semibold text-ink">Posted, but not put in the wallet:</p>{result.depositProblems.map((x) => <p key={x}>{x}</p>)}<p>Place these from Posted payouts.</p></div>}
      <dl className="mb-4 grid gap-3 sm:grid-cols-4">{counts.map(([k, n]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="mt-1 text-2xl font-semibold text-ink">{n}</dd></div>)}</dl>
      <Table heads={['Row', 'Invoice', 'Consignment', 'Order', 'Collected', 'Delivery charge', 'COD fee', 'Paid', 'Result']} empty="The file had no rows.">{result.rows.map((r) => <tr key={r.row}>
        <td>{r.row}</td><td className="whitespace-nowrap">{r.invoiceId}</td><td className="whitespace-nowrap">{r.consignmentId}</td><td className="whitespace-nowrap">{r.orderNumber ?? '—'}</td>
        <td className="whitespace-nowrap">{money(r.collected)}</td><td className="whitespace-nowrap">{money(r.deliveryCharge)}</td><td className="whitespace-nowrap">{money(r.codFee)}</td><td className="whitespace-nowrap font-semibold text-ink">{money(r.payout)}</td>
        <td><span className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold whitespace-nowrap ${TONE[ROW_TONE[r.status]]}`}>{label(r.status)}</span>{r.reason && <span className="mt-1 block text-sm">{r.reason}</span>}</td>
      </tr>)}</Table>
    </section>}
    <section aria-label="Needs a person">
      <h2 className="sec-h">Needs a person</h2>
      <p className="mb-3">Payouts that were not posted: an invoice with no matching consignment, a payout that differs from what was collected, or a webhook that arrived without its amounts. Fix the cause (or settle it by hand), then mark it resolved.</p>
      <State {...issues}>{issues.data && <Table heads={['Since', 'From', 'Order', 'Consignment', 'Invoice', 'What happened', ...(receive ? [''] : [])]} empty="Nothing needs a person.">{issues.data.map((x) => <tr key={x.id}>
        <td className="whitespace-nowrap">{date(x.createdAt)}</td><td>{label(x.source)}</td><td className="whitespace-nowrap">{x.orderNumber ?? '—'}</td><td className="whitespace-nowrap">{x.consignmentId ?? '—'}</td><td className="whitespace-nowrap">{x.invoiceId ?? '—'}</td><td className="min-w-64 text-ink">{x.reason}</td>
        {receive && <td><button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(x)}>Resolve</button></td>}
      </tr>)}</Table>}</State>
    </section>
    <Dialog open={!!open} onClose={() => setOpen(null)} title="Resolve payout issue">{open && <Form submit="Mark resolved" onSubmit={async (v) => { await api(`${ISSUES}/${open.id}/resolve`, 'POST', { note: v.note }); setOpen(null); notify('Marked resolved'); await issues.reload(); }}>
      <p>{open.reason}</p>
      <Field name="note" label="What was done about it" as="textarea" maxLength={500} />
    </Form>}</Dialog></>;
}

/** Which wallet the file's money arrived in. Optional: it can also be said later, under Posted payouts. */
function PayoutWallet() {
  const wallets = useWallets(); if (!wallets?.length) return null;
  return <><Field name="accountId" label="Paid into" as="select" optional defaultValue={wallets.find((w) => w.defaultForMethod === 'BANK')?.id ?? ''} hint="Payouts already in a wallet are not added again."><option value="">Decide later</option>{wallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Field>
    <Field name="receivedAt" label="Date on the statement" optional type="date" max={todayIso()} defaultValue={todayIso()} /></>;
}

/** Delivered Pathao orders still unpaid. Expected is collection minus Pathao's fee when both are known. */
export function PathaoUnpaid() {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const s = useListState(); const days = /^(0|3|7|14)$/.test(s.get('days')) ? s.get('days') : '7'; const r = useData<PathaoUnpaidDTO[]>(allowed ? `/admin/pathao/payouts/unpaid?days=${days}` : null); const d = r.data;
  if (!allowed) return <Denied title="Unpaid by Pathao" what="see what Pathao has not paid" />;
  const sum = (k: 'collected' | 'fee' | 'expected') => { const known = (d ?? []).filter((x) => x[k] !== null); const gap = (d ?? []).length - known.length; return { value: formatBDT(fromMinor(known.reduce((n, x) => n + toMinor(x[k]!), 0))), hint: gap ? `${gap} not known yet` : undefined }; };
  return <><Head title="Unpaid by Pathao"><ExportButton url={`/admin/pathao/payouts/unpaid/export.csv?days=${days}`} name="pathao-unpaid.csv" disabled={!d?.length} /></Head>
    <div role="group" aria-label="Days waiting" className="no-print mb-4 flex flex-wrap gap-2">{([['0', 'All'], ['3', '3+ days'], ['7', '7+ days'], ['14', '14+ days']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={days === v} className={`btn btn-sm ${days === v ? '' : 'btn-outline'}`} onClick={() => s.set({ days: v })}>{l}</button>)}</div>
    <State {...r}>{d && <>
      <Figures cols="sm:grid-cols-2 xl:grid-cols-4" items={[{ label: 'Orders waiting', value: String(d.length) }, { label: 'Collected', ...sum('collected') }, { label: 'Pathao fees', ...sum('fee') }, { label: 'Expected from Pathao', ...sum('expected') }]} />
      <Table heads={['Order', 'Consignment', 'Invoice', 'Delivered', 'Waiting', 'Collected', 'Pathao fee', 'Expected from Pathao']} empty={days === '0' ? 'Pathao has paid every delivered order.' : `Pathao has paid every order delivered ${days} or more days ago.`}>{d.map((x) => <tr key={x.orderId}>
        <td className="whitespace-nowrap"><A href={`/orders/${x.orderId}`}>{x.orderNumber}</A></td><td className="whitespace-nowrap">{x.consignmentId}</td><td className="whitespace-nowrap">{x.invoiceId ?? '—'}</td><td className="whitespace-nowrap">{day(x.deliveredAt)}</td><td className="whitespace-nowrap">{x.ageDays} {x.ageDays === 1 ? 'day' : 'days'}</td>
        <td className="whitespace-nowrap">{x.collected === null ? 'Unknown' : formatBDT(x.collected)}</td><td className="whitespace-nowrap">{x.fee === null ? 'Not reported yet' : formatBDT(x.fee)}</td><td className="whitespace-nowrap font-semibold text-ink">{money(x.expected)}</td>
      </tr>)}</Table></>}</State></>;
}
