'use client';
import { MONEY_METHODS, PERMISSIONS as P } from '@roopelle/shared/enums';
import type { AdvanceDTO, OrderMoneyDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Badge, date, Dialog, Head, State, Table, useData } from './ui';

const METHOD: Record<string, string> = { BKASH: 'bKash', NAGAD: 'Nagad', BANK: 'Bank', CASH: 'Cash' };
const methods = MONEY_METHODS.map((m) => <option key={m} value={m}>{METHOD[m]}</option>);

function RejectAdvance({ advance: a, onClose, onDone }: { advance: AdvanceDTO | null; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { notify } = useAdmin();
  return <Dialog open={!!a} onClose={onClose} title={a ? `Reject Advance ${a.transactionId}` : ''}>{a && <Form submit="Reject Advance" onSubmit={async (v) => { await api(`/admin/advances/${a.id}/reject`, 'POST', { reason: v.reason }); onClose(); notify('Advance rejected'); await onDone(); }}>
    <Field name="reason" label="Why is it rejected?" as="textarea" maxLength={500} />
    <p>The reason and your name are saved in the Order log.{a.status === 'VERIFIED' && ` The cash to collect goes back up by ${formatBDT(a.amount)}.`}</p>
  </Form>}</Dialog>;
}

/** Advances as rows, with Verify and Reject for Accounts. Used on the order page and in the "to verify" list. */
function AdvanceTable({ rows, onDone, showOrder, empty }: { rows: AdvanceDTO[]; onDone: () => Promise<unknown>; showOrder?: boolean; empty: string }) {
  const { can, notify } = useAdmin(); const decide = can(P.ADVANCE_VERIFY); const [rejecting, setRejecting] = useState<AdvanceDTO | null>(null);
  const verify = async (a: AdvanceDTO) => { try { await api(`/admin/advances/${a.id}/verify`, 'POST'); notify(`Advance ${a.transactionId} verified`); } catch (e) { notify((e as Error).message); } await onDone(); };
  return <><Table heads={[...(showOrder ? ['Order'] : []), 'Recorded', 'Method', 'Transaction ID', 'Amount', 'Status']} empty={empty}>{rows.map((a) => <tr key={a.id}>
    {showOrder && <td><A href={`/orders/${a.orderId}`}>{a.orderNumber}</A></td>}
    <td className="whitespace-nowrap">{date(a.createdAt)}<span className="block text-xs">{a.createdBy ?? '—'}</span></td><td>{METHOD[a.method] ?? a.method}</td><td className="break-all">{a.transactionId}</td><td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(a.amount)}</td>
    <td><Badge value={a.status} />{a.status === 'VERIFIED' && <span className="block text-xs">{a.verifiedBy} · {date(a.verifiedAt)}</span>}{a.status === 'REJECTED' && <span className="block max-w-[28ch] text-xs">{a.rejectedBy} · {date(a.rejectedAt)}: {a.rejectReason}</span>}
      {decide && <span className="mt-1 block whitespace-nowrap text-xs">{a.status === 'PENDING' && <button type="button" className="mr-4 underline" aria-label={`Verify Advance ${a.transactionId}`} onClick={() => void verify(a)}>Verify</button>}{a.status !== 'REJECTED' && <button type="button" className="underline" aria-label={`Reject Advance ${a.transactionId}`} onClick={() => setRejecting(a)}>Reject</button>}</span>}</td></tr>)}</Table>
  <RejectAdvance advance={rejecting} onClose={() => setRejecting(null)} onDone={onDone} /></>;
}

/** The order page's Advances and Refunds sections. Only a verified Advance lowers the cash to collect; a Refund lowers the net sale and never calls a gateway. */
export function OrderMoney({ id, money: m, status, onDone }: { id: string; money: OrderMoneyDTO; status: string; onDone: () => Promise<unknown> }) {
  const { can, notify } = useAdmin(); const open = !['CANCELLED', 'REJECTED'].includes(status); const record = open && can(P.ADVANCE_CREATE); const refund = can(P.ORDER_REFUND) && Number(m.refundable) > 0;
  return <>
    {(m.advances.length > 0 || record) && <section className="panel"><h2 className="mb-3 text-lg">Advances</h2>
      <p className="mb-3 text-sm">Money the customer sent before delivery. It lowers the cash to collect only after Accounts verifies it.</p>
      {m.advances.length > 0 && <div className="mb-4"><AdvanceTable rows={m.advances} onDone={onDone} empty="" /></div>}
      {record && <Form submit="Record Advance" onSubmit={async (v, f) => { await api(`/admin/orders/${id}/advances`, 'POST', v); f.reset(); notify('Advance recorded, waiting for Accounts to verify'); await onDone(); }}>
        <div className="grid gap-4 sm:grid-cols-3"><Field name="method" label="Paid by" as="select" defaultValue="BKASH">{methods}</Field><Field name="transactionId" label="Transaction ID" maxLength={120} autoComplete="off" /><Field name="amount" label="Amount, ৳" inputMode="decimal" placeholder="0.00" /></div>
      </Form>}</section>}
    {(m.refunds.length > 0 || refund) && <section className="panel"><h2 className="mb-3 text-lg">Refunds</h2>
      <p className="mb-3 text-sm">Money Accounts gave back outside this system. Recording it here does not send any money.</p>
      {m.refunds.length > 0 && <div className="mb-4"><Table heads={['Recorded', 'Amount', 'Method', 'Reference']} empty="">{m.refunds.map((x) => <tr key={x.id}><td className="whitespace-nowrap">{date(x.createdAt)}<span className="block text-xs">{x.createdBy ?? '—'}</span></td><td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(x.amount)}</td><td>{METHOD[x.method] ?? x.method}</td><td className="break-all">{x.reference}{x.note && <span className="block text-xs">{x.note}</span>}</td></tr>)}</Table></div>}
      {refund && <Form submit="Record Refund" onSubmit={async (v, f) => { await api(`/admin/orders/${id}/refunds`, 'POST', v); f.reset(); notify('Refund recorded'); await onDone(); }}>
        <div className="grid gap-4 sm:grid-cols-3"><Field name="amount" label="Amount, ৳" inputMode="decimal" placeholder="0.00" hint={`Up to ${formatBDT(m.refundable)}, what was paid less what is already refunded.`} /><Field name="method" label="Given back by" as="select" defaultValue="BKASH">{methods}</Field><Field name="reference" label="Transfer or voucher number" maxLength={120} autoComplete="off" /></div>
        <Field name="note" label="Note" optional maxLength={500} />
      </Form>}</section>}
  </>;
}

/** Accounts' list of Advances waiting for a decision, oldest first. */
export function AdvancesToVerify() {
  const { can } = useAdmin(); const allowed = can(P.ADVANCE_VERIFY); const r = useData<AdvanceDTO[]>(allowed ? '/admin/advances' : null);
  if (!allowed) return <><Head title="Advances to verify" /><p className="panel">You do not have permission to verify Advances.</p></>;
  return <><Head title="Advances to verify" /><State {...r}>{r.data && <AdvanceTable rows={r.data} onDone={r.reload} showOrder empty="No Advances are waiting to be verified." />}</State></>;
}
