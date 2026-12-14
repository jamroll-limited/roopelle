'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { PathaoPayoutIssueDTO, PathaoPayoutResultDTO, PathaoPayoutRowStatus, PathaoUnpaidDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Denied } from './supplier-payments';
import { A, date, day, Dialog, Head, label, State, Table, TONE, useData, type Tone } from './ui';

const ROW_TONE: Record<PathaoPayoutRowStatus, Tone> = { MATCHED: 'ok', ALREADY_POSTED: 'info', UNMATCHED: 'bad', DIFFERENCE: 'warn' };
const money = (v: string | null) => (v === null ? '—' : formatBDT(v));
const ISSUES = '/admin/pathao/payouts/issues';

/** Accounts uploads Pathao's paid-invoice file. Each row is posted to the Pathao ledger or listed under "Needs a person"; nothing in the file stops the other rows. */
export function PathaoPayouts() {
  const { can, notify } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const receive = can(P.LEDGER_RECEIVE);
  const issues = useData<PathaoPayoutIssueDTO[]>(allowed ? ISSUES : null);
  const [result, setResult] = useState<PathaoPayoutResultDTO | null>(null); const [open, setOpen] = useState<PathaoPayoutIssueDTO | null>(null);
  if (!allowed) return <Denied title="Pathao payouts" what="see Pathao payouts" />;
  const counts: [string, number][] = result ? [['Posted', result.matched], ['Already posted', result.alreadyPosted], ['Unmatched', result.unmatched], ['Differences', result.differences]] : [];
  return <><Head title="Pathao payouts" />
    {receive && <section className="panel mb-6" aria-label="Upload paid-invoice file">
      <h2 className="mb-1 text-lg">Upload paid-invoice file</h2>
      <p className="mb-3">Pathao's paid-invoice CSV. Each row posts the delivery charge and COD fee on its order and the money Pathao paid. A row already posted is skipped, so the same file can be uploaded twice.</p>
      <Form submit="Upload and post" className="flex flex-wrap items-end gap-3 [&>.btn]:justify-self-auto" onSubmit={async (_v, f) => { const r = await api<PathaoPayoutResultDTO>('/admin/pathao/payouts/upload', 'POST', new FormData(f)); setResult(r); f.reset(); notify(`${r.matched} ${r.matched === 1 ? 'payout' : 'payouts'} posted`); await issues.reload(); }}>
        <Field name="file" label="Paid-invoice file" type="file" accept=".csv,text/csv" />
      </Form>
    </section>}
    {result && <section className="mb-6" aria-label="Upload result">
      <h2 className="mb-3 text-lg">Result</h2>
      <dl className="mb-4 grid gap-3 sm:grid-cols-4">{counts.map(([k, n]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="mt-1 text-2xl font-semibold text-ink">{n}</dd></div>)}</dl>
      <Table heads={['Row', 'Invoice', 'Consignment', 'Order', 'Collected', 'Delivery charge', 'COD fee', 'Paid', 'Result']} empty="The file had no rows.">{result.rows.map((r) => <tr key={r.row}>
        <td>{r.row}</td><td className="whitespace-nowrap">{r.invoiceId}</td><td className="whitespace-nowrap">{r.consignmentId}</td><td className="whitespace-nowrap">{r.orderNumber ?? '—'}</td>
        <td className="whitespace-nowrap">{money(r.collected)}</td><td className="whitespace-nowrap">{money(r.deliveryCharge)}</td><td className="whitespace-nowrap">{money(r.codFee)}</td><td className="whitespace-nowrap font-semibold text-ink">{money(r.payout)}</td>
        <td><span className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold whitespace-nowrap ${TONE[ROW_TONE[r.status]]}`}>{label(r.status)}</span>{r.reason && <span className="mt-1 block text-sm">{r.reason}</span>}</td>
      </tr>)}</Table>
    </section>}
    <section aria-label="Needs a person">
      <h2 className="mb-1 text-lg">Needs a person</h2>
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

/** Delivered Pathao orders whose money Pathao has not paid 7 days after delivery. Expected is what was collected minus Pathao's fee, once the fee is known. */
export function PathaoUnpaid() {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<PathaoUnpaidDTO[]>(allowed ? '/admin/pathao/payouts/unpaid' : null);
  if (!allowed) return <Denied title="Unpaid by Pathao" what="see what Pathao has not paid" />;
  return <><Head title="Unpaid by Pathao" />
    <p className="mb-4">Delivered orders with no payout from Pathao 7 days after delivery, oldest first.</p>
    <State {...r}>{r.data && <Table heads={['Order', 'Consignment', 'Invoice', 'Delivered', 'Waiting', 'Collected', 'Pathao fee', 'Expected from Pathao']} empty="Pathao has paid every order delivered more than 7 days ago.">{r.data.map((x) => <tr key={x.orderId}>
      <td className="whitespace-nowrap"><A href={`/orders/${x.orderId}`}>{x.orderNumber}</A></td><td className="whitespace-nowrap">{x.consignmentId}</td><td className="whitespace-nowrap">{x.invoiceId ?? '—'}</td><td className="whitespace-nowrap">{day(x.deliveredAt)}</td><td className="whitespace-nowrap">{x.ageDays} {x.ageDays === 1 ? 'day' : 'days'}</td>
      <td className="whitespace-nowrap">{formatBDT(x.collected)}</td><td className="whitespace-nowrap">{x.fee === null ? 'Not reported yet' : formatBDT(x.fee)}</td><td className="whitespace-nowrap font-semibold text-ink">{money(x.expected)}</td>
    </tr>)}</Table>}</State></>;
}
