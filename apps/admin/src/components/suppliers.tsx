'use client';
import { formatBDT } from '@roopelle/shared/money';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { useState } from 'react';
import { useAdmin } from './shell';
import { owed, PayDialog, ReverseDialog } from './supplier-payments';
import { A, day, Head, State, Table, useData } from './ui';

interface Ledger {
  supplier: { id: string; name: string; ownerName: string | null; phone: string | null; address: string | null; isActive: boolean; isSystem: boolean };
  totalPurchased: string; totalPaid: string; totalReturned: string; balanceToPay: string; isAdvance: boolean;
  lines: { date: string; kind: string; note: string; amount: string; balance: string; purchaseId: string | null; paymentId: string | null; reversed: boolean }[];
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
    <Table heads={['Date', 'Entry', 'Amount', 'Balance to pay', '']} empty="No entries yet.">{l.lines.map((x, i) => <tr key={i}><td>{day(x.date)}</td><td>{x.kind === 'PURCHASE' && x.purchaseId ? <A href={`/purchases/${x.purchaseId}`}>{x.note}</A> : x.paymentId ? <A href={`/supplier-payments/${x.paymentId}/receipt`}>{x.note}</A> : x.note}{x.reversed && <span className="block text-sm">Reversed</span>}</td><td>{x.kind === 'PAYMENT' || x.kind === 'RETURN' ? `− ${formatBDT(x.amount)}` : formatBDT(x.amount)}</td><td>{owed(x.balance)}</td><td>{pay && x.kind === 'PAYMENT' && !x.reversed && x.paymentId && <button type="button" className="btn btn-outline btn-sm" onClick={() => setReversing({ id: x.paymentId!, amount: x.amount })}>Reverse</button>}</td></tr>)}</Table>
    <PayDialog supplier={s} balance={l.balanceToPay} open={paying} onClose={() => setPaying(false)} /><ReverseDialog payment={reversing} onClose={() => setReversing(null)} onDone={r.reload} />
  </>}</State>;
}
