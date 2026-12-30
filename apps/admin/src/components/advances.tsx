'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { AdvanceDTO, MoneyPage, OrderMoneyDTO, RefundDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { ExportButton, FilterBar, METHOD_LABEL as METHOD, MethodField, methodPick, ReasonDialog, StatusTabs, useWallets, WalletField, walletPick } from './accounts';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Act, Badge, date, Dialog, Head, Pager, State, Table, useData, useListState } from './ui';

type Counted<T> = MoneyPage<T> & { counts: Record<string, number> };

function RejectAdvance({ advance: a, onClose, onDone }: { advance: AdvanceDTO | null; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { notify } = useAdmin();
  return <Dialog open={!!a} onClose={onClose} title={a ? `Reject Advance ${a.transactionId}` : ''}>{a && <Form submit="Reject Advance" onSubmit={async (v) => { await api(`/admin/advances/${a.id}/reject`, 'POST', { reason: v.reason }); onClose(); notify('Advance rejected'); await onDone(); }}>
    <Field name="reason" label="Why is it rejected?" as="textarea" maxLength={500} />
    <p>The reason and your name are saved in the Order log.{a.status === 'VERIFIED' && ` The cash to collect goes back up by ${formatBDT(a.amount)}.`}</p>
  </Form>}</Dialog>;
}

/** Accounts checked the money arrived: it lowers the cash to collect and goes into the chosen wallet. */
function VerifyAdvances({ advances, onClose, onDone }: { advances: AdvanceDTO[]; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { notify } = useAdmin(); const one = advances.length === 1 ? advances[0]! : null; const same = advances.every((a) => a.method === advances[0]?.method); const total = advances.reduce((n, a) => n + Number(a.amount), 0);
  return <Dialog open={advances.length > 0} onClose={onClose} title={one ? `Verify Advance ${one.transactionId}` : `Verify ${advances.length} Advances`}>{advances.length > 0 && <Form submit={one ? 'Verify' : `Verify ${advances.length} Advances`} onSubmit={async (v) => {
    if (one) { await api(`/admin/advances/${one.id}/verify`, 'POST', { accountId: v.accountId }); notify(`Advance ${one.transactionId} verified`); }
    else {
      const r = await api<{ verified: AdvanceDTO[]; failed: { id: string; message: string }[] }>('/admin/advances/bulk-verify', 'POST', { ids: advances.map((a) => a.id), accountId: v.accountId });
      const f = r.failed[0]; notify(`${r.verified.length} verified${f ? `, ${r.failed.length} not: ${advances.find((a) => a.id === f.id)?.transactionId}: ${f.message}` : ''}`);
    }
    onClose(); await onDone();
  }}>
    <p>Check that <b className="text-ink">{formatBDT(total)}</b> arrived{one ? ` by ${METHOD[one.method]}${one.senderPhone ? ` from ${one.senderPhone}` : ''}` : ''}. Verifying lowers the cash to collect.</p>
    {same ? <WalletField method={advances[0]!.method} label="Received in" /> : <p>Each Advance goes to the default wallet of its method.</p>}
  </Form>}</Dialog>;
}

/** Advances as rows, with Verify and Reject for Accounts. Used on the order page and in the Advances register, where `picked` adds the tick boxes. */
function AdvanceTable({ rows, onDone, showOrder, empty, picked, onPick }: { rows: AdvanceDTO[]; onDone: () => Promise<unknown>; showOrder?: boolean; empty: string; picked?: Set<string>; onPick?: (ids: string[], on: boolean) => void }) {
  const { can } = useAdmin(); const decide = can(P.ADVANCE_VERIFY); const [rejecting, setRejecting] = useState<AdvanceDTO | null>(null); const [verifying, setVerifying] = useState<AdvanceDTO | null>(null);
  const pending = rows.filter((a) => a.status === 'PENDING'); const pick = !!picked && !!onPick && pending.length > 0;
  return <><Table heads={[...(pick ? [<input key="all" type="checkbox" className="check" aria-label="Choose every pending Advance on this page" checked={pending.every((a) => picked.has(a.id))} onChange={(e) => onPick(pending.map((a) => a.id), e.target.checked)} />] : []), ...(showOrder ? ['Order'] : []), 'Recorded', 'Method', 'Transaction ID', 'Amount', 'Status']} empty={empty}>{rows.map((a) => <tr key={a.id}>
    {pick && <td>{a.status === 'PENDING' && <input type="checkbox" className="check" aria-label={`Choose Advance ${a.transactionId}`} checked={picked.has(a.id)} onChange={(e) => onPick([a.id], e.target.checked)} />}</td>}
    {showOrder && <td><A href={`/orders/${a.orderId}`}>{a.orderNumber}</A></td>}
    <td className="whitespace-nowrap">{date(a.createdAt)}<span className="block text-xs">{a.createdBy ?? '—'}</span></td><td>{METHOD[a.method] ?? a.method}{a.senderPhone && <span className="block text-xs">from {a.senderPhone}</span>}</td>
    <td className="break-all">{a.transactionId}{a.proof && <a className="block text-xs font-semibold text-brand underline" href={`/api/v1/admin/advances/image/${a.proof}`} target="_blank" rel="noopener">See screenshot</a>}</td><td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(a.amount)}</td>
    <td><Badge value={a.status} />{a.status === 'VERIFIED' && <span className="block text-xs">{a.verifiedBy} · {date(a.verifiedAt)}{a.account && ` · ${a.account.name}`}</span>}{a.status === 'REJECTED' && <span className="block max-w-[28ch] text-xs">{a.rejectedBy} · {date(a.rejectedAt)}: {a.rejectReason}</span>}
      {decide && a.status !== 'REJECTED' && <span className="acts mt-1">{a.status === 'PENDING' && <Act aria-label={`Verify Advance ${a.transactionId}`} onClick={() => setVerifying(a)}>Verify</Act>}<Act danger aria-label={`Reject Advance ${a.transactionId}`} onClick={() => setRejecting(a)}>Reject</Act></span>}</td></tr>)}</Table>
  <VerifyAdvances advances={verifying ? [verifying] : []} onClose={() => setVerifying(null)} onDone={onDone} />
  <RejectAdvance advance={rejecting} onClose={() => setRejecting(null)} onDone={onDone} /></>;
}

/** Records an Advance. A transaction ID that is already on record is pointed out as soon as it is typed; the server refuses it in any case. */
function RecordAdvance({ id, onDone }: { id: string; onDone: () => Promise<unknown> }) {
  const { notify } = useAdmin(); const [method, setMethod] = useState('BKASH'); const [trx, setTrx] = useState(''); const [used, setUsed] = useState<{ orderNumber: string; status: string } | null>(null);
  useEffect(() => {
    setUsed(null); if (!trx.trim()) return;
    let live = true; const wait = setTimeout(() => { api<{ taken: { orderNumber: string; status: string } | null }>(`/admin/advances/check?transactionId=${encodeURIComponent(trx.trim())}`).then((r) => { if (live) setUsed(r.taken); }, () => undefined); }, 400);
    return () => { live = false; clearTimeout(wait); };
  }, [trx]);
  return <Form submit="Record Advance" onSubmit={async (_v, f) => {
    const b = new FormData(f); if (!(b.get('image') as File)?.size) b.delete('image');
    await api(`/admin/orders/${id}/advances`, 'POST', b); f.reset(); setTrx(''); notify('Advance recorded, waiting for Accounts to verify'); await onDone();
  }}>
    <div className="grid gap-4 sm:grid-cols-3"><MethodField value={method} onChange={setMethod} />
      <div><Field name="transactionId" label="Transaction ID" maxLength={120} autoComplete="off" value={trx} onChange={(e) => setTrx(e.target.value)} />{used && <p role="alert" className="mt-1 text-sm text-brand">Already recorded on order {used.orderNumber} ({used.status.toLowerCase()}). The same payment cannot be used twice.</p>}</div>
      <Field name="amount" label="Amount, ৳" inputMode="decimal" placeholder="0.00" /></div>
    <div className="grid gap-4 sm:grid-cols-2"><Field name="senderPhone" label="Sent from number" optional inputMode="tel" maxLength={20} placeholder="01XXXXXXXXX" /><Field name="image" label="Payment screenshot" optional type="file" accept="image/jpeg,image/png,image/webp" /></div>
  </Form>;
}

function RecordRefund({ id, refundable, onDone }: { id: string; refundable: string; onDone: () => Promise<unknown> }) {
  const { notify } = useAdmin(); const [method, setMethod] = useState('BKASH'); const [status, setStatus] = useState('PAID'); const paid = status === 'PAID';
  return <Form submit="Record Refund" onSubmit={async (v, f) => { await api(`/admin/orders/${id}/refunds`, 'POST', v); f.reset(); setStatus('PAID'); notify(paid ? 'Refund recorded' : 'Refund saved, to be paid'); await onDone(); }}>
    <div className="grid gap-4 sm:grid-cols-3"><Field name="amount" label="Amount, ৳" inputMode="decimal" placeholder="0.00" hint={`Up to ${formatBDT(refundable)}, what was paid less what is already refunded or waiting.`} />
      <Field name="status" label="Is it paid?" as="select" value={status} onChange={(e) => setStatus(e.target.value)}><option value="PAID">Already given back</option><option value="PENDING">Still to pay</option></Field>
      <MethodField value={method} onChange={setMethod} label="Given back by" />
      {paid && <><Field name="reference" label="Transfer or voucher number" maxLength={120} autoComplete="off" /><WalletField method={method} label="Paid from" /></>}</div>
    <Field name="note" label="Note" optional maxLength={500} />
  </Form>;
}

/** Refunds as rows. A pending one can be paid; a pending or wrongly recorded one can be cancelled with a reason. */
function RefundTable({ rows, onDone, showOrder, empty }: { rows: RefundDTO[]; onDone: () => Promise<unknown>; showOrder?: boolean; empty: string }) {
  const { can, notify } = useAdmin(); const decide = can(P.ORDER_REFUND); const [paying, setPaying] = useState<RefundDTO | null>(null); const [cancelling, setCancelling] = useState<RefundDTO | null>(null); const [method, setMethod] = useState('BKASH');
  return <><Table heads={[...(showOrder ? ['Order'] : []), 'Recorded', 'Amount', 'Method', 'Reference', 'Status']} empty={empty}>{rows.map((x) => <tr key={x.id}>
    {showOrder && <td><A href={`/orders/${x.orderId}`}>{x.orderNumber}</A></td>}
    <td className="whitespace-nowrap">{date(x.createdAt)}<span className="block text-xs">{x.createdBy ?? '—'}</span></td><td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(x.amount)}</td><td>{METHOD[x.method] ?? x.method}</td><td className="break-all">{x.reference ?? '—'}{x.note && <span className="block text-xs">{x.note}</span>}</td>
    <td><Badge value={x.status} />{x.status === 'PAID' && <span className="block text-xs">{x.paidBy ?? '—'} · {date(x.paidAt)}{x.account && ` · ${x.account.name}`}</span>}{x.status === 'CANCELLED' && <span className="block max-w-[28ch] text-xs">{x.cancelledBy ?? '—'} · {date(x.cancelledAt)}: {x.cancelReason}</span>}
      {decide && x.status !== 'CANCELLED' && <span className="acts mt-1">{x.status === 'PENDING' && <Act aria-label={`Pay the refund of ${x.orderNumber}`} onClick={() => { setMethod(x.method); setPaying(x); }}>Mark as paid</Act>}<Act danger aria-label={`Cancel the refund of ${x.orderNumber}`} onClick={() => setCancelling(x)}>Cancel</Act></span>}</td></tr>)}</Table>
  <Dialog open={!!paying} onClose={() => setPaying(null)} title={paying ? `Pay refund of ${paying.orderNumber}` : ''}>{paying && <Form submit="Mark as paid" onSubmit={async (v) => { await api(`/admin/refunds/${paying.id}/pay`, 'POST', v); setPaying(null); notify('Refund paid'); await onDone(); }}>
    <p>Give back <b className="text-ink">{formatBDT(paying.amount)}</b> first. This records it and does not send any money.</p>
    <MethodField value={method} onChange={setMethod} label="Given back by" /><Field name="reference" label="Transfer or voucher number" maxLength={120} autoComplete="off" /><WalletField method={method} label="Paid from" />
  </Form>}</Dialog>
  <ReasonDialog open={!!cancelling} title="Cancel refund" submit="Cancel refund" onClose={() => setCancelling(null)} onSubmit={async (note) => { await api(`/admin/refunds/${cancelling!.id}/cancel`, 'POST', { note }); notify('Refund cancelled'); await onDone(); }}>
    <p>{cancelling?.status === 'PAID' ? `Use this when ${formatBDT(cancelling.amount)} never left, or came back. The order’s net sale goes up again${cancelling.account ? ` and the money returns to ${cancelling.account.name}` : ''}.` : 'The money will not be given back. The amount can be refunded again later.'}</p>
  </ReasonDialog></>;
}

/** The order page's Advances and Refunds sections. Only a verified Advance lowers the cash to collect; a paid Refund lowers the net sale and never calls a gateway. */
export function OrderMoney({ id, money: m, status, paidOnline, onDone }: { id: string; money: OrderMoneyDTO; status: string; paidOnline?: boolean; onDone: () => Promise<unknown> }) {
  const { can } = useAdmin(); const open = !['CANCELLED', 'REJECTED'].includes(status); const record = open && !paidOnline && can(P.ADVANCE_CREATE); const refund = can(P.ORDER_REFUND) && Number(m.refundable) > 0;
  return <>
    {(m.advances.length > 0 || record) && <section className="panel"><h2 className="mb-3 text-lg">Advances</h2>
      <p className="mb-3 text-sm">Money the customer sent before delivery. It lowers the cash to collect only after Accounts verifies it.</p>
      {m.advances.length > 0 && <div className="mb-4"><AdvanceTable rows={m.advances} onDone={onDone} empty="" /></div>}
      {record && <RecordAdvance id={id} onDone={onDone} />}</section>}
    {(m.refunds.length > 0 || refund) && <section className="panel"><h2 className="mb-3 text-lg">Refunds</h2>
      <p className="mb-3 text-sm">Money Accounts gave back outside this system. Recording it here does not send any money.</p>
      {m.refunds.length > 0 && <div className="mb-4"><RefundTable rows={m.refunds} onDone={onDone} empty="" /></div>}
      {refund && <RecordRefund id={id} refundable={m.refundable} onDone={onDone} />}</section>}
  </>;
}

/** The Advances register: the queue to verify, and everything decided before. */
export function AdvancesToVerify() {
  const { can } = useAdmin(); const allowed = can(P.ADVANCE_VERIFY); const s = useListState(); const wallets = useWallets(allowed); const status = s.status || 'PENDING'; const [picked, setPicked] = useState<Set<string>>(new Set()); const [bulk, setBulk] = useState<AdvanceDTO[]>([]);
  const q = new URLSearchParams(s.query); q.set('status', status); if (!q.has('page')) q.set('page', '1');
  const r = useData<Counted<AdvanceDTO>>(allowed ? `/admin/advances?${q}` : null); const d = r.data;
  useEffect(() => { setPicked(new Set()); }, [s.query]);
  if (!allowed) return <><Head title="Advances" /><p className="panel">You do not have permission to verify Advances.</p></>;
  const chosen = d?.items.filter((a) => a.status === 'PENDING' && picked.has(a.id)) ?? [];
  return <><Head title="Advances">{chosen.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setBulk(chosen)}>Verify {chosen.length} chosen</button>}<ExportButton url={`/admin/advances/export.csv?${q}`} name="advances.csv" disabled={!d?.total} /></Head>
    <StatusTabs first="PENDING" counts={d?.counts} tabs={[['PENDING', 'To verify'], ['VERIFIED', 'Verified'], ['REJECTED', 'Rejected'], ['ALL', 'All']]} />
    <FilterBar find="Order, transaction ID or phone" picks={[methodPick, walletPick(wallets)]} />
    <State {...r}>{d && <><p className="mb-3">{d.total} {d.total === 1 ? 'Advance' : 'Advances'} · <b className="text-ink">{formatBDT(d.totalAmount)}</b></p>
      <AdvanceTable rows={d.items} onDone={r.reload} showOrder empty={status === 'PENDING' ? 'No Advances are waiting to be verified.' : 'No Advances match.'} picked={picked} onPick={(ids, on) => setPicked((p) => { const n = new Set(p); for (const i of ids) if (on) n.add(i); else n.delete(i); return n; })} />
      <Pager page={d.page} totalPages={d.totalPages} total={d.total} sizes /></>}</State>
    <VerifyAdvances advances={bulk} onClose={() => setBulk([])} onDone={async () => { setPicked(new Set()); await r.reload(); }} /></>;
}

/** The Refunds register: what still has to be given back, and what was. */
export function Refunds() {
  const { can } = useAdmin(); const allowed = can(P.ORDER_REFUND); const s = useListState(); const wallets = useWallets(allowed); const q = new URLSearchParams(s.query); q.set('status', s.status || 'ALL');
  const r = useData<Counted<RefundDTO>>(allowed ? `/admin/refunds?${q}` : null); const d = r.data;
  if (!allowed) return <><Head title="Refunds" /><p className="panel">You do not have permission to see Refunds.</p></>;
  return <><Head title="Refunds"><ExportButton url={`/admin/refunds/export.csv?${q}`} name="refunds.csv" disabled={!d?.total} /></Head>
    <StatusTabs first="ALL" counts={d?.counts} tabs={[['ALL', 'All'], ['PENDING', 'To pay'], ['PAID', 'Paid'], ['CANCELLED', 'Cancelled']]} />
    <FilterBar find="Order, reference, note or phone" picks={[methodPick, walletPick(wallets)]} />
    <State {...r}>{d && <><p className="mb-3">{d.total} {d.total === 1 ? 'refund' : 'refunds'} · <b className="text-ink">{formatBDT(d.totalAmount)}</b></p>
      <RefundTable rows={d.items} onDone={r.reload} showOrder empty="No refunds match. Record one from the order page." /><Pager page={d.page} totalPages={d.totalPages} total={d.total} sizes /></>}</State></>;
}
