'use client';
import { PERMISSIONS as P, SUPPLIER_PAYMENT_METHODS } from '@roopelle/shared/enums';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import { Download, Printer } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { Field, Form } from './form';
import { Logo } from './logo';
import { useAdmin } from './shell';
import { A, date, Dialog, Head, label, State, Table, useData } from './ui';

interface Receipt {
  id: string; amount: string; method: string; reference: string | null; note: string | null; paidAt: string; createdByName: string | null; balanceAfter: string; isAdvance: boolean; reversalOfId: string | null;
  supplier: { id: string; name: string; phone: string | null; address: string | null };
  purchase: { id: string; purchaseNumber: string } | null;
  reversedBy: { id: string; paidAt: string; note: string | null } | null;
}
interface Payable {
  rows: { id: string; name: string; phone: string | null; isActive: boolean; totalPurchased: string; totalPaid: string; totalReturned: string; balance: string; isAdvance: boolean }[];
  totals: { suppliers: number; toPay: string; advance: string; balance: string };
}

/** A balance below zero is money paid ahead of what was bought: shown as an advance to the Supplier, never as a negative amount. */
export const owed = (balance: string) => (balance.startsWith('-') ? `${formatBDT(balance.slice(1))} advance` : formatBDT(balance));
export const Denied = ({ title, what }: { title: string; what: string }) => <><Head title={title} /><p role="alert" className="panel">You do not have permission to {what}.</p></>;
const today = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);

/** Pays a Supplier outside a Purchase. Paying more than the balance asks first, then records an advance. */
export function PayDialog({ supplier, balance, open, onClose }: { supplier: { id: string; name: string }; balance: string; open: boolean; onClose: () => void }) {
  const { notify } = useAdmin(); const router = useRouter(); const [method, setMethod] = useState('CASH'); const [ask, setAsk] = useState<Record<string, string> | null>(null);
  const send = async (v: Record<string, string>, confirmAdvance: boolean) => {
    const r = await api<Receipt>(`/admin/suppliers/${supplier.id}/payments`, 'POST', { amount: v.amount, method: v.method, reference: v.reference, note: v.note, paidAt: v.paidAt, confirmAdvance });
    onClose(); notify('Payment recorded'); router.push(`/supplier-payments/${r.id}/receipt`);
  };
  const owing = toMinor(balance); let extra = 0; if (ask) { try { extra = toMinor(ask.amount) - Math.max(owing, 0); } catch { /* the server explains a bad amount */ } }
  return <Dialog open={open} onClose={() => { onClose(); setAsk(null); setMethod('CASH'); }} title={`Pay ${supplier.name}`}>
    <div hidden={!!ask}><Form submit="Record payment" onSubmit={async (v) => {
      let minor = 0; try { minor = toMinor(v.amount ?? '0'); } catch { /* the server explains a bad amount */ }
      if (minor > owing) { setAsk(v); return; }
      await send(v, false);
    }}>
      <p>Balance to pay: <b className="text-ink">{owed(balance)}</b></p>
      <Field name="amount" label="Amount" inputMode="decimal" placeholder="0.00" defaultValue={owing > 0 ? balance : ''} />
      <Field name="method" label="Paid by" as="select" value={method} onChange={(e) => setMethod(e.target.value)}>{SUPPLIER_PAYMENT_METHODS.map((m) => <option key={m} value={m}>{label(m)}</option>)}</Field>
      <Field name="reference" label="Reference" optional={method === 'CASH'} maxLength={120} hint={method === 'CASH' ? undefined : 'The bank transfer or bKash transaction number.'} />
      <Field name="paidAt" label="Date paid" type="date" max={today()} defaultValue={today()} />
      <Field name="note" label="Note" optional maxLength={500} />
    </Form></div>
    {ask && <Form className="grid gap-4" onSubmit={() => send(ask, true)}>{({ busy, error }) => <>
      <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-ink">{owing > 0 ? <>You are paying {formatBDT(ask.amount)} but only {formatBDT(balance)} is owed. </> : <>Nothing is owed to {supplier.name}. </>}The extra {formatBDT(fromMinor(extra))} is recorded as an advance to the Supplier.</p>
      {error}
      <div className="flex flex-wrap gap-2"><button className="btn" disabled={busy}>Confirm advance payment</button><button type="button" className="btn btn-outline" disabled={busy} onClick={() => setAsk(null)}>Change amount</button></div>
    </>}</Form>}
  </Dialog>;
}

/** A wrong payment is cancelled by a second entry with a reason; the first is never edited or deleted. */
export function ReverseDialog({ payment, onClose, onDone }: { payment: { id: string; amount: string } | null; onClose: () => void; onDone: () => Promise<void> }) {
  const { notify } = useAdmin();
  return <Dialog open={!!payment} onClose={onClose} title="Reverse payment">{payment && <Form submit="Reverse payment" onSubmit={async (v) => { await api(`/admin/supplier-payments/${payment.id}/reverse`, 'POST', { note: v.note }); onClose(); notify('Payment reversed'); await onDone(); }}>
    <p>This cancels the {formatBDT(payment.amount)} payment with a second entry. Both entries stay on the ledger and the balance to pay goes back up by {formatBDT(payment.amount)}.</p>
    <Field name="note" label="Why is it reversed?" as="textarea" maxLength={500} />
  </Form>}</Dialog>;
}

/** Printable receipt of one payment (or of its reversal): Supplier, amount, method, reference and the balance after it. */
export function SupplierReceipt({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<Receipt>(allowed ? `/admin/supplier-payments/${id}` : null); const x = r.data;
  if (!allowed) return <Denied title="Payment receipt" what="see supplier payments" />;
  const rows: [string, React.ReactNode][] = x ? [['Supplier', <>{x.supplier.name}{[x.supplier.phone, x.supplier.address].filter(Boolean).map((v) => <span key={v} className="block">{v}</span>)}</>], ['Paid by', label(x.method)], ['Reference', x.reference || '—'], ...(x.purchase ? [['Purchase', x.purchase.purchaseNumber] as [string, string]] : []), ['Note', x.note || '—'], ['Entered by', x.createdByName ?? '—']] : [];
  return <State {...r}>{x && <>
    <div className="no-print"><Head title={x.reversalOfId ? 'Payment reversal' : 'Payment receipt'}><Link href={`/suppliers/${x.supplier.id}`} className="btn btn-outline btn-sm">Back</Link><button type="button" className="btn btn-sm" onClick={() => window.print()}><Printer size={16} aria-hidden />Print</button></Head></div>
    <article className="panel mx-auto max-w-3xl p-8">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5"><div><Logo className="h-10 w-auto text-brand" /><p className="mt-3"><b className="text-ink">{x.reversalOfId ? 'Payment reversal' : 'Payment receipt'}</b><br />{date(x.paidAt)}</p></div><p className="ml-auto text-right">Amount<br /><b className="text-3xl text-ink">{formatBDT(x.amount)}</b></p></div>
      {x.reversedBy && <p role="status" className="mt-5 rounded-xl border border-brand bg-soft p-3 text-ink"><b>Reversed on {date(x.reversedBy.paidAt)}.</b> {x.reversedBy.note} <Link className="no-print font-semibold text-brand underline" href={`/supplier-payments/${x.reversedBy.id}/receipt`}>See the reversal</Link></p>}
      {x.reversalOfId && <p className="mt-5 text-ink">This cancels an earlier payment. <Link className="no-print font-semibold text-brand underline" href={`/supplier-payments/${x.reversalOfId}/receipt`}>See that payment</Link></p>}
      <dl className="my-5 grid gap-3 sm:grid-cols-[10rem_1fr]">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="font-semibold text-ink">{k}</dt><dd>{v}</dd></div>)}</dl>
      <p className="border-t border-line pt-4 text-lg"><b className="text-ink">{x.isAdvance ? 'Advance to the Supplier after this entry' : 'Balance to pay after this entry'}: {owed(x.balanceAfter)}</b></p>
    </article>
  </>}</State>;
}

export async function download(url: string, name: string) {
  const x = await fetch(url);
  if (x.status === 401) window.dispatchEvent(new Event('admin:signed-out'));
  if (!x.ok) { const body: { message?: string } = await x.json().catch(() => ({})); throw new RequestError(x.status, body.message ?? 'The export failed'); }
  const u = URL.createObjectURL(await x.blob()); const a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000);
}

/** What is owed to each Supplier. Each balance opens the Supplier's ledger (Purchases and payments); Purchases opens its Purchase list. */
export function PayableReport() {
  const { can, notify } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<Payable>(allowed ? '/admin/reports/payable' : null); const [exporting, setExporting] = useState(false); const d = r.data;
  if (!allowed) return <Denied title="Payable report" what="see what is owed to suppliers" />;
  const cards: [string, string | undefined][] = [['Owed to suppliers', d?.totals.toPay], ['Advances to suppliers', d?.totals.advance], ['Net balance', d?.totals.balance]];
  return <><Head title="Payable report"><button type="button" className="btn btn-outline btn-sm" disabled={exporting} onClick={async () => { setExporting(true); try { await download('/api/v1/admin/reports/payable/export.csv', 'supplier-payable.csv'); } catch (e) { notify((e as Error).message); } finally { setExporting(false); } }}><Download size={16} aria-hidden />Export CSV</button></Head>
    <State {...r}>{d && <>
      <dl className="mb-6 grid gap-3 sm:grid-cols-3">{cards.map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="mt-1 text-2xl font-semibold text-ink">{formatBDT(v ?? '0')}</dd></div>)}</dl>
      <Table heads={['Supplier', 'Purchased', 'Paid', 'Returned', 'Balance', '']} empty="Nothing is owed to any supplier.">{d.rows.length ? [
        ...d.rows.map((x) => <tr key={x.id}><td><A href={`/suppliers/${x.id}`}>{x.name}</A>{!x.isActive && <span className="block text-sm">Deactivated</span>}{x.phone && <span className="block text-sm">{x.phone}</span>}</td><td className="whitespace-nowrap">{formatBDT(x.totalPurchased)}</td><td className="whitespace-nowrap">{formatBDT(x.totalPaid)}</td><td className="whitespace-nowrap">{formatBDT(x.totalReturned)}</td><td className="whitespace-nowrap"><A href={`/suppliers/${x.id}`}>{owed(x.balance)}</A></td><td><A href={`/purchases?supplierId=${x.id}`}>Purchases</A></td></tr>),
        <tr key="total"><td className="font-semibold text-ink">Total · {d.totals.suppliers} {d.totals.suppliers === 1 ? 'supplier' : 'suppliers'}</td><td /><td /><td /><td className="whitespace-nowrap font-semibold text-ink">{owed(d.totals.balance)}</td><td /></tr>,
      ] : []}</Table>
    </>}</State></>;
}
