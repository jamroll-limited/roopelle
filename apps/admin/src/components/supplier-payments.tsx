'use client';
import { PERMISSIONS as P, SUPPLIER_PAYMENT_METHODS } from '@roopelle/shared/enums';
import { Doc, DocColumns, docDay, DocInfo, docMoney, DocNotes, docTime, DocTotals } from '@roopelle/shared/document';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { MoneyPage, OpenPayableDTO, SupplierPaymentRowDTO } from '@roopelle/shared';
import { api, RequestError } from '@/lib/client';
import { ExportButton, Figures, FilterBar, METHOD_LABEL, MethodField, methodPick, useWallets, WalletField, walletPick } from './accounts';
import { docLogo, PrintButton, useDocStore } from './document';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Act, day, Dialog, Head, Pager, State, Table, useData, useListState } from './ui';

interface Receipt {
  id: string; amount: string; method: string; reference: string | null; note: string | null; paidAt: string; createdByName: string | null; balanceAfter: string; isAdvance: boolean; reversalOfId: string | null;
  supplier: { id: string; name: string; phone: string | null; address: string | null };
  purchase: { id: string; purchaseNumber: string } | null;
  reversedBy: { id: string; paidAt: string; note: string | null } | null; account: { id: string; name: string } | null;
}
interface Payable {
  rows: { id: string; name: string; phone: string | null; isActive: boolean; totalPurchased: string; totalPaid: string; totalReturned: string; balance: string; isAdvance: boolean; creditDays: number | null; oldestDays: number | null; overdue: string; open: OpenPayableDTO[] }[];
  totals: { overdue: string; overdueSuppliers: number; suppliers: number; toPay: string; advance: string; balance: string };
}

/** A balance below zero is money paid ahead of what was bought: shown as an advance to the Supplier, never as a negative amount. */
export const owed = (balance: string) => (balance.startsWith('-') ? `${formatBDT(balance.slice(1))} advance` : formatBDT(balance));
export const Denied = ({ title, what }: { title: string; what: string }) => <><Head title={title} /><p role="alert" className="panel">You do not have permission to {what}.</p></>;
const today = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);

/** Pays a Supplier. Paying more than the balance asks first, then records an advance. With `purchase` it pays that Purchase, never more than is left on it, and `onPaid` replaces the receipt. */
export function PayDialog({ supplier, balance, open, onClose, purchase, onPaid }: { supplier: { id: string; name: string }; balance: string; open: boolean; onClose: () => void; purchase?: { id: string; purchaseNumber: string }; onPaid?: () => Promise<void> }) {
  const { notify } = useAdmin(); const router = useRouter(); const [method, setMethod] = useState('CASH'); const [ask, setAsk] = useState<{ v: Record<string, string>; liveBalance: string } | null>(null);
  const send = async (v: Record<string, string>, confirmAdvance: boolean) => {
    try {
      const r = await api<Receipt>(`/admin/suppliers/${supplier.id}/payments`, 'POST', { amount: v.amount, method: v.method, accountId: v.accountId, reference: v.reference, note: v.note, paidAt: v.paidAt, confirmAdvance, purchaseId: purchase?.id });
      onClose(); notify('Payment recorded'); if (onPaid) await onPaid(); else router.push(`/supplier-payments/${r.id}/receipt`);
    } catch (e) {
      if (!confirmAdvance && e instanceof RequestError && e.status === 409 && e.body?.requiresConfirmation) {
        setAsk({ v, liveBalance: typeof e.body.balance === 'string' ? e.body.balance : balance });
        return;
      }
      throw e;
    }
  };
  const currentBalance = ask?.liveBalance ?? balance;
  const owing = toMinor(currentBalance); let extra = 0; if (ask) { try { extra = toMinor(ask.v.amount) - Math.max(owing, 0); } catch { /* the server explains a bad amount */ } }
  return <Dialog open={open} onClose={() => { onClose(); setAsk(null); setMethod('CASH'); }} title={purchase ? `Pay ${supplier.name} for ${purchase.purchaseNumber}` : `Pay ${supplier.name}`}>
    <div hidden={!!ask}><Form submit="Record payment" onSubmit={async (v) => {
      let minor = 0; try { minor = toMinor(v.amount ?? '0'); } catch { /* the server explains a bad amount */ }
      if (!purchase && minor > 0 && minor > toMinor(balance)) { setAsk({ v, liveBalance: balance }); return; }
      await send(v, false);
    }}>
      <p>{purchase ? 'Left to pay' : 'Balance to pay'}: <b className="text-ink">{owed(balance)}</b></p>
      <Field name="amount" label="Amount" inputMode="decimal" placeholder="0.00" defaultValue={toMinor(balance) > 0 ? balance : ''} />
      <MethodField value={method} onChange={setMethod} methods={SUPPLIER_PAYMENT_METHODS} />
      <WalletField method={method} label="Paid from" />
      <Field name="reference" label="Reference" optional={method === 'CASH'} maxLength={120} hint={method === 'CASH' ? undefined : 'The bank transfer or mobile banking transaction number.'} />
      <Field name="paidAt" label="Date paid" type="date" max={today()} defaultValue={today()} />
      <Field name="note" label="Note" optional maxLength={500} />
    </Form></div>
    {ask && <Form className="grid gap-4" onSubmit={() => send(ask.v, true)}>{({ busy, error }) => <>
      <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-ink">{owing > 0 ? <>You are paying {formatBDT(ask.v.amount)} but only {formatBDT(currentBalance)} is owed. </> : <>Nothing is owed to {supplier.name}. </>}The extra {formatBDT(fromMinor(Math.max(0, extra)))} is recorded as an advance to the Supplier.</p>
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
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<Receipt>(allowed ? `/admin/supplier-payments/${id}` : null); const x = r.data; const store = useDocStore();
  if (!allowed) return <Denied title="Payment receipt" what="see supplier payments" />;
  const title = x?.reversalOfId ? 'Payment reversal' : 'Payment receipt'; const method = x && (METHOD_LABEL[x.method] ?? x.method);
  return <State {...r}>{x && <>
    <div className="no-print"><Head title={title}><Link href={`/suppliers/${x.supplier.id}`} className="btn btn-outline btn-sm">Back</Link><PrintButton disabled={!store} /></Head></div>
    {store && <Doc logo={docLogo} store={store} label={title} title={x.reversalOfId ? 'Payment Reversal' : 'Payment Receipt'} badge={x.reversedBy ? { text: 'Reversed', tone: 'bad' } : x.reversalOfId ? { text: 'Reversal', tone: 'bad' } : { text: 'Paid', tone: 'ok' }}
      facts={[['Date', docDay(x.paidAt)], ['Payment Method', method], ['Reference', x.reference || '—'], ['Purchase', x.purchase?.purchaseNumber ?? '—']]}
      parties={[{ heading: 'Paid to', name: x.supplier.name, lines: [x.supplier.address, x.supplier.phone] }, { heading: 'Paid by', name: store.name, lines: [x.account && `Wallet: ${x.account.name}`, `Entered by: ${x.createdByName ?? '—'}`] }]} thanks={[`Thank you for working with ${store.name}`, 'Please keep this receipt for your records.']}>
      {x.reversedBy && <p role="status" className="doc-alert"><b>Reversed on {docTime(x.reversedBy.paidAt)}.</b> {x.reversedBy.note} <Link className="no-print" href={`/supplier-payments/${x.reversedBy.id}/receipt`}>See the reversal</Link></p>}
      {x.reversalOfId && <p className="doc-alert">This cancels an earlier payment. <Link className="no-print" href={`/supplier-payments/${x.reversalOfId}/receipt`}>See that payment</Link></p>}
      <DocColumns left={<><DocInfo title="Payment Information" rows={[['Payment Method', method], ...(x.reference ? [['Reference', x.reference] as [string, string]] : [])]} />{x.note && <DocNotes><p>{x.note}</p></DocNotes>}</>}
        right={<DocTotals rows={[]} bar={[x.reversalOfId ? 'Amount Reversed' : 'Amount Paid', docMoney(x.amount.replace('-', ''))]} after={[x.isAdvance ? 'Advance to the Supplier after this entry' : 'Balance to pay after this entry', docMoney(x.balanceAfter.replace('-', ''))]} />} />
    </Doc>}
  </>}</State>;
}

export async function download(url: string, name: string) {
  const x = await fetch(url);
  if (x.status === 401) window.dispatchEvent(new Event('admin:signed-out'));
  if (!x.ok) { const body: { message?: string } = await x.json().catch(() => ({})); throw new RequestError(x.status, body.message ?? 'The export failed'); }
  const u = URL.createObjectURL(await x.blob()); const a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000);
}

const due = (o: OpenPayableDTO) => (o.dueInDays === null ? null : o.dueInDays < 0 ? `${-o.dueInDays} ${o.dueInDays === -1 ? 'day' : 'days'} overdue` : o.dueInDays === 0 ? 'Due today' : `Due in ${o.dueInDays} ${o.dueInDays === 1 ? 'day' : 'days'}`);

/** What is owed to each Supplier, with the invoices still open (a payment made with a Purchase pays that Purchase; other payments and returns pay the oldest first). Pay takes the payment right here. */
export function PayableReport() {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<Payable>(allowed ? '/admin/reports/payable' : null); const [paying, setPaying] = useState<Payable['rows'][number] | null>(null); const [open, setOpen] = useState<string | null>(null); const d = r.data;
  if (!allowed) return <Denied title="Payable report" what="see what is owed to suppliers" />;
  return <><Head title="Payable report"><ExportButton url="/admin/reports/payable/export.csv" name="supplier-payable.csv" /><ExportButton url="/admin/reports/payable/invoices.csv" name="supplier-invoices-to-pay.csv" label="Export invoices" /><Link href="/supplier-payments" className="btn btn-outline btn-sm">Payments made</Link></Head>
    <State {...r}>{d && <>
      <Figures cols="sm:grid-cols-2 xl:grid-cols-4" items={[{ label: 'Owed to suppliers', value: formatBDT(d.totals.toPay) }, { label: 'Overdue', value: formatBDT(d.totals.overdue), tone: d.totals.overdueSuppliers ? 'bad' : undefined, hint: d.totals.overdueSuppliers ? `${d.totals.overdueSuppliers} ${d.totals.overdueSuppliers === 1 ? 'supplier' : 'suppliers'}` : 'Counted for suppliers with credit days set.' }, { label: 'Advances to suppliers', value: formatBDT(d.totals.advance) }, { label: 'Net balance', value: formatBDT(d.totals.balance) }]} />
      <Table heads={['Supplier', 'Purchased', 'Paid', 'Returned', 'Oldest unpaid', 'Balance', '']} empty="Nothing is owed to any supplier.">{d.rows.length ? [
        ...d.rows.flatMap((x) => [
          <tr key={x.id}><td><A href={`/suppliers/${x.id}`}>{x.name}</A>{!x.isActive && <span className="block text-sm">Deactivated</span>}{x.phone && <span className="block text-sm">{x.phone}</span>}</td><td className="whitespace-nowrap">{formatBDT(x.totalPurchased)}</td><td className="whitespace-nowrap">{formatBDT(x.totalPaid)}</td><td className="whitespace-nowrap">{formatBDT(x.totalReturned)}</td>
            <td className="whitespace-nowrap">{x.oldestDays === null ? '—' : `${x.oldestDays} ${x.oldestDays === 1 ? 'day' : 'days'}`}{x.overdue !== '0.00' && <span className="block text-sm font-semibold text-brand-dark">{formatBDT(x.overdue)} overdue</span>}</td><td className="font-semibold whitespace-nowrap text-ink">{owed(x.balance)}</td>
            <td><span className="acts">{can(P.LEDGER_PAY) && <Act aria-label={`Pay ${x.name}`} onClick={() => setPaying(x)}>Pay</Act>}{x.open.length > 0 && <Act aria-expanded={open === x.id} aria-label={`Unpaid invoices of ${x.name}`} onClick={() => setOpen(open === x.id ? null : x.id)}>Invoices ({x.open.length})</Act>}</span></td></tr>,
          ...(open === x.id ? x.open.map((o) => <tr key={`${x.id}-${o.purchaseId}`} className="bg-soft"><td colSpan={2}>{o.purchaseId && can(P.PURCHASE_VIEW) ? <A href={`/purchases/${o.purchaseId}`}>{o.label}</A> : o.label}{o.invoiceNo && <span className="block text-sm">Invoice {o.invoiceNo}</span>}</td><td colSpan={2} className="whitespace-nowrap">{day(o.date)}, {formatBDT(o.total)}</td><td className="whitespace-nowrap">{o.ageDays} {o.ageDays === 1 ? 'day' : 'days'}{due(o) && <span className={`block text-sm ${o.dueInDays! < 0 ? 'font-semibold text-brand-dark' : ''}`}>{due(o)}</span>}</td><td className="whitespace-nowrap">{formatBDT(o.remaining)}</td><td /></tr>) : []),
        ]),
        <tr key="total"><td className="font-semibold text-ink" colSpan={5}>Total · {d.totals.suppliers} {d.totals.suppliers === 1 ? 'supplier' : 'suppliers'}</td><td className="whitespace-nowrap font-semibold text-ink">{owed(d.totals.balance)}</td><td /></tr>,
      ] : []}</Table>
    </>}</State>
    {paying && <PayDialog supplier={paying} balance={paying.balance} open onClose={() => setPaying(null)} />}</>;
}

/** Every payment to a Supplier and every reversal. */
export function SupplierPayments() {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const s = useListState(); const wallets = useWallets(allowed); const suppliers = useData<{ id: string; name: string; isSystem: boolean }[]>(allowed && can(P.PRODUCT_VIEW) ? '/admin/suppliers' : null).data; const [reversing, setReversing] = useState<{ id: string; amount: string } | null>(null);
  const r = useData<MoneyPage<SupplierPaymentRowDTO>>(allowed ? `/admin/supplier-payments?${s.query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Supplier payments" what="see supplier payments" />;
  return <><Head title="Supplier payments"><ExportButton url={`/admin/supplier-payments/export.csv?${s.query}`} name="supplier-payments.csv" disabled={!d?.total} /><Link href="/payable-report" className="btn btn-outline btn-sm">What is owed</Link></Head>
    <FilterBar find="Supplier, reference or purchase" picks={[...(suppliers ? [['supplierId', 'Supplier', suppliers.filter((x) => !x.isSystem).map((x) => [x.id, x.name])] as [string, string, [string, string][]]] : []), methodPick, walletPick(wallets)]} />
    <State {...r}>{d && <><p className="mb-3">{d.total} {d.total === 1 ? 'entry' : 'entries'} · net <b className="text-ink">{formatBDT(d.totalAmount)}</b></p>
      <Table heads={['Paid', 'Supplier', 'Method', 'Wallet', 'Amount', '']} empty="No supplier payments match.">{d.items.map((x) => <tr key={x.id}>
        <td className="whitespace-nowrap">{day(x.paidAt)}<span className="block text-xs">{x.createdBy ?? '—'}</span></td>
        <td><A href={`/suppliers/${x.supplier.id}`}>{x.supplier.name}</A>{x.purchase && <span className="block text-xs">With {x.purchase.purchaseNumber}</span>}{x.note && <span className="block text-xs">{x.note}</span>}</td>
        <td>{METHOD_LABEL[x.method] ?? x.method}{x.reference && <span className="block text-xs break-all">{x.reference}</span>}</td><td>{x.account?.name ?? '—'}</td>
        <td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(x.amount)}{(x.reversed || x.reversalOfId) && <span className="block text-xs font-semibold text-brand-dark">{x.reversed ? 'Reversed' : 'Reversal'}</span>}</td>
        <td><span className="acts"><A href={`/supplier-payments/${x.id}/receipt`}>Receipt</A>{can(P.LEDGER_PAY) && !x.reversed && !x.reversalOfId && <Act danger aria-label={`Reverse the payment to ${x.supplier.name}`} onClick={() => setReversing(x)}>Reverse</Act>}</span></td></tr>)}</Table>
      <Pager page={d.page} totalPages={d.totalPages} total={d.total} sizes /></>}</State>
    <ReverseDialog payment={reversing} onClose={() => setReversing(null)} onDone={r.reload} /></>;
}
