'use client';
import type { SupplierReturnDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { useState } from 'react';
import { useAdmin } from './shell';
import { owed, PayDialog, ReverseDialog } from './supplier-payments';
import { A, Act, date, day, Head, State, Table, useData } from './ui';

interface Ledger {
  supplier: { id: string; name: string; ownerName: string | null; phone: string | null; address: string | null; isActive: boolean; isSystem: boolean };
  totalPurchased: string; totalPaid: string; totalReturned: string; balanceToPay: string; isAdvance: boolean;
  lines: { date: string; kind: string; note: string; amount: string; balance: string; purchaseId: string | null; paymentId: string | null; supplierReturnId: string | null; reversed: boolean }[];
}

export function SupplierLedger({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW); const r = useData<Ledger>(allowed ? `/admin/suppliers/${id}/ledger` : null); const [paying, setPaying] = useState(false); const [reversing, setReversing] = useState<{ id: string; amount: string } | null>(null);
  if (!allowed) return <><Head title="Supplier ledger" /><p role="alert" className="panel">You do not have permission to see supplier ledgers.</p></>;
  const l = r.data; const s = l?.supplier;
  const pay = can(P.LEDGER_PAY); const cards: [string, string | undefined][] = [['Total purchased', l?.totalPurchased], ['Total paid', l?.totalPaid], ['Returned to supplier', l?.totalReturned], [l?.isAdvance ? 'Advance to supplier' : 'Balance to pay', l?.isAdvance ? l.balanceToPay.slice(1) : l?.balanceToPay]];
  return <State {...r}>{l && s && <>
    <Head title={s.name}>{pay && !s.isSystem && <button type="button" className="btn btn-sm" onClick={() => setPaying(true)}>Pay supplier</button>}<A href="/suppliers">All suppliers</A></Head>
    <p className="mb-4">{[s.ownerName, s.phone, s.address].filter(Boolean).join(' · ') || 'No contact details yet.'}{!s.isActive && ' · Deactivated'}</p>
    <dl className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{cards.map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="mt-1 text-2xl font-semibold text-ink">{formatBDT(v ?? '0')}</dd></div>)}</dl>
    <Table heads={['Date', 'Entry', 'Amount', 'Balance to pay', '']} empty="No entries yet.">{l.lines.map((x, i) => {
      const href = x.supplierReturnId ? `/supplier-returns/${x.supplierReturnId}` : x.paymentId ? `/supplier-payments/${x.paymentId}/receipt` : x.purchaseId && can(P.PURCHASE_VIEW) ? `/purchases/${x.purchaseId}` : null;
      return <tr key={i} id={x.supplierReturnId ?? undefined}><td>{day(x.date)}</td><td>{href ? <A href={href}>{x.note}</A> : x.note}{x.reversed && <span className="block text-sm">Reversed</span>}</td><td>{x.kind === 'PAYMENT' || x.kind === 'RETURN' ? `− ${formatBDT(x.amount)}` : formatBDT(x.amount)}</td><td>{owed(x.balance)}</td><td>{pay && x.kind === 'PAYMENT' && !x.reversed && x.paymentId && <span className="acts"><Act danger onClick={() => setReversing({ id: x.paymentId!, amount: x.amount })}>Reverse</Act></span>}</td></tr>;
    })}</Table>
    <PayDialog supplier={s} balance={l.balanceToPay} open={paying} onClose={() => setPaying(false)} /><ReverseDialog payment={reversing} onClose={() => setReversing(null)} onDone={r.reload} />
  </>}</State>;
}

interface ReturnDetail extends SupplierReturnDTO {
  variantName: string | null; sku: string | null; expiresAt: string | null; createdByName: string | null;
  reason: string; orderId: string; purchaseId: string | null; purchaseNumber: string | null;
}

export function SupplierReturnDetail({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_VIEW);
  const r = useData<ReturnDetail>(allowed ? `/admin/supplier-returns/${id}` : null); const x = r.data;
  if (!allowed) return <><Head title="Supplier return" /><p role="alert" className="panel">You do not have permission to see supplier ledgers.</p></>;
  return <State {...r}>{x && <>
    <Head title="Supplier return"><A href={`/suppliers/${x.supplierId}#${x.id}`}>Back to supplier ledger</A></Head>
    <section className="panel grid gap-4">
      <div><h2 className="text-lg">{x.supplierName}</h2><p>{date(x.createdAt)}{x.createdByName && ` · recorded by ${x.createdByName}`}</p></div>
      <dl className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2"><dt className="label">Product</dt><dd>{[x.productName, x.variantName, x.sku].filter(Boolean).join(' · ')}</dd></div>
        <div><dt className="label">Batch</dt><dd>{can(P.PRODUCT_VIEW) ? <A href={`/stock/${x.variantId}`}>{x.batchCode}</A> : x.batchCode}{x.expiresAt && ` · expires ${day(x.expiresAt)}`}</dd></div>
        <div><dt className="label">Returned units</dt><dd>{x.quantity}</dd></div>
        {x.unitCost && <div><dt className="label">Unit cost</dt><dd>{formatBDT(x.unitCost)}</dd></div>}
        {x.amount && <div><dt className="label">Ledger credit</dt><dd className="text-xl font-semibold text-ink">{formatBDT(x.amount)}</dd></div>}
        <div className="sm:col-span-3"><dt className="label">Why it was unfit</dt><dd>{x.reason}</dd></div>
        {x.note && <div className="sm:col-span-3"><dt className="label">Return note</dt><dd className="whitespace-pre-wrap">{x.note}</dd></div>}
      </dl>
      <div className="flex flex-wrap gap-4">
        {x.purchaseId && can(P.PURCHASE_VIEW) && <A href={`/purchases/${x.purchaseId}`}>Purchase {x.purchaseNumber}</A>}
        {can(P.ORDER_VIEW) && <A href={`/orders/${x.orderId}`}>Source order</A>}
      </div>
    </section>
  </>}</State>;
}
