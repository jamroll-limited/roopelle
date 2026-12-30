'use client';
import { PERMISSIONS as P, SUPPLIER_PAYMENT_METHODS, type PurchaseActivityKind } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { PurchaseActivityDTO, PurchaseDetailDTO, PurchaseLineDTO } from '@roopelle/shared';
import { Check, CircleAlert, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { WalletField } from './accounts';
import { Field, Form } from './form';
import { PurchaseBadge } from './purchase-status';
import { Denied, money } from './purchases';
import { useAdmin } from './shell';
import { A, Act, date, day, Dialog, Head, label, State, Table, TONE, useData, type Tone } from './ui';

type Step = 'receive' | 'qa' | 'replace' | 'approve' | 'cancel';
/** Sends one step of the Purchase and shows where it stands afterwards. */
type Send = (step: Step, body: object, done: string) => Promise<void>;
interface CardProps { p: PurchaseDetailDTO; send: Send }

const nameOf = (l: PurchaseLineDTO) => (l.variantName ? `${l.productName} – ${l.variantName}` : l.productName);
const unitsOf = (p: PurchaseDetailDTO) => p.lines.reduce((n, l) => n + l.quantity, 0);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function PurchaseDetail({ id }: { id: string }) {
  const { can, notify } = useAdmin(); const allowed = can(P.PURCHASE_VIEW); const r = useData<PurchaseDetailDTO>(allowed ? `/admin/purchases/${id}` : null); const [cancelling, setCancelling] = useState(false);
  if (!allowed) return <Denied title="Purchase" what="see purchases" />;
  const p = r.data; const approved = p?.status === 'APPROVED';
  const send: Send = async (step, body, done) => {
    try { await api(`/admin/purchases/${id}/${step}`, 'POST', body); }
    catch (e) {
      // Somebody else moved this purchase on: show where it stands now, and say why this step was refused.
      if (e instanceof RequestError && e.status === 409) { notify(e.message); await r.reload(); }
      throw e;
    }
    notify(done); await r.reload();
  };
  const cards: [string, string][] = p ? [['Total', formatBDT(p.total)], ['Paid', formatBDT(p.paid)], ['Still to pay', p.supplier.isSystem || p.status === 'CANCELLED' ? '—' : approved ? formatBDT(p.balance) : 'After approval']] : [];
  return <State {...r}>{p && <>
    <Head title={p.purchaseNumber}><PurchaseBadge status={p.status} />{p.issueId && <Link className="btn btn-outline" href={`/purchase-issues?purchaseId=${p.id}`}>View purchase issue</Link>}<Link className="btn btn-outline" href="/purchases">All purchases</Link></Head>
    <p className="mb-4">{can(P.LEDGER_VIEW) ? <A href={`/suppliers/${p.supplier.id}`}>{p.supplier.name}</A> : p.supplier.name} · {day(p.purchasedAt)}{p.invoiceNo && ` · invoice ${p.invoiceNo}`}{p.createdByName && ` · entered by ${p.createdByName}`}</p>
    <Stepper p={p} />
    {/* A new step starts with an empty form and no open dialog. */}
    <NextStep key={p.status} p={p} send={send} />
    <dl className="my-6 grid gap-3 sm:grid-cols-3">{cards.map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="mt-1 text-2xl font-semibold text-ink">{v}</dd></div>)}</dl>
    {p.note && <p className="panel mb-6 whitespace-pre-wrap">{p.note}</p>}
    <h2 className="sec-h">Products</h2>
    <Table heads={['Product', 'SKU', 'Batch number', 'Expiry', 'Quantity', 'Quality check', ...(can(P.PRODUCT_COST) ? ['Unit cost', 'Line total'] : [])]} empty="">{p.lines.map((l) => <tr key={l.id}><td>{nameOf(l)}</td><td>{l.sku ?? '—'}</td><td>{l.batchId && can(P.PRODUCT_VIEW) ? <A href={`/stock/${l.variantId}`}>{l.batchCode}</A> : l.batchCode}</td><td className="whitespace-nowrap">{l.expiresAt ? day(l.expiresAt) : '—'}</td><td>{l.quantity}</td><td><LineCheck l={l} /></td>{can(P.PRODUCT_COST) && <><td className="whitespace-nowrap">{l.unitCost && formatBDT(l.unitCost)}</td><td className="whitespace-nowrap">{l.lineTotal && formatBDT(l.lineTotal)}</td></>}</tr>)}</Table>
    {p.payments.length > 0 && <><h2 className="sec-h mt-6">Payments</h2><Table heads={['Paid on', 'Method', 'Reference', 'Amount']} empty="">{p.payments.map((x) => <tr key={x.id}><td>{day(x.paidAt)}</td><td>{label(x.method)}</td><td>{x.reference ?? '—'}</td><td>{formatBDT(x.amount)}</td></tr>)}</Table></>}
    <h2 className="sec-h mt-6">QA and approval timeline</h2>
    <Timeline items={p.activities} />
    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 text-sm">
      <p>{approved ? 'An approved purchase cannot be changed. To correct it, make an Adjustment or a Supplier return.' : p.status === 'CANCELLED' ? 'A cancelled purchase cannot be reopened. Enter a new one if the products come after all.' : 'The invoice itself cannot be edited. If it is wrong, a Super Admin can cancel it and it can be entered again.'}</p>
      {!approved && p.status !== 'CANCELLED' && can(P.PURCHASE_APPROVE) && <Act danger onClick={() => setCancelling(true)}>Cancel purchase</Act>}
    </div>
    <Dialog open={cancelling} onClose={() => setCancelling(false)} title={`Cancel ${p.purchaseNumber}`}><Form submit="Cancel purchase" onSubmit={async (v) => { await send('cancel', { reason: v.reason }, 'Purchase cancelled'); setCancelling(false); }}>
      <p>Use this when the supplier cancels or takes the products back. No stock is added and nothing is owed. Purchase plan lines and the supplier offer it used are open again.</p>
      <Field name="reason" label="Why is it cancelled?" as="textarea" maxLength={500} />
    </Form></Dialog>
  </>}</State>;
}

function LineCheck({ l }: { l: PurchaseLineDTO }) {
  const [text, tone]: [string, Tone] = l.qaStatus === 'DAMAGED' ? [`${l.damagedQuantity} of ${l.quantity} damaged`, 'bad'] : l.qaStatus === 'PASSED' ? ['OK', 'ok'] : ['Not checked', 'muted'];
  return <><span className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold whitespace-nowrap ${TONE[tone]}`}>{text}</span>{l.qaNote && <span className="mt-1 block text-sm">{l.qaNote}</span>}</>;
}

/* ---------- where it stands ---------- */

/** How many of the five steps are done. A cancelled purchase keeps the ones it had reached. */
function doneSteps(p: PurchaseDetailDTO) {
  if (p.status === 'CANCELLED') return p.qaVerifiedAt ? 3 : p.receivedAt ? 2 : 1;
  return { INVOICED: 1, RECEIVED: 2, ON_HOLD: 2, QA_PASSED: 3, APPROVED: 5 }[p.status];
}

function Stepper({ p }: { p: PurchaseDetailDTO }) {
  const done = doneSteps(p); const held = p.status === 'ON_HOLD'; const cancelled = p.status === 'CANCELLED';
  const steps: [title: string, at: string | null, by: string | null][] = [
    ['Invoice', p.createdAt, p.createdByName], ['Received', p.receivedAt, p.receivedByName],
    held ? ['On hold: damage', p.heldAt, p.heldByName] : ['QA verify', p.qaVerifiedAt, p.qaVerifiedByName],
    ['Super Admin approval', p.approvedAt, p.approvedByName], ['Stock updated', p.approvedAt, null],
  ];
  return <ol aria-label="Progress" className="panel mb-4 grid gap-4 sm:grid-cols-5 sm:gap-2">{steps.map(([title, at, by], i) => {
    const isDone = i < done; const isNow = i === done && !cancelled; const bad = isNow && held;
    const dot = isDone ? 'bg-ok text-white' : bad ? 'bg-brand text-white' : isNow ? 'bg-white text-brand ring-2 ring-brand' : 'bg-[#f1ecee] text-body';
    return <li key={i} aria-current={isNow ? 'step' : undefined} className="relative flex gap-3 sm:flex-col sm:items-center sm:gap-2 sm:text-center">
      {i > 0 && <span aria-hidden className={`absolute top-4 right-1/2 -z-0 h-0.5 w-full max-sm:hidden ${i <= done - 1 ? 'bg-ok' : 'bg-line'}`} />}
      <span aria-hidden className={`relative z-10 grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold ${dot}`}>{isDone ? <Check size={16} /> : bad ? <CircleAlert size={16} /> : i + 1}</span>
      <span className="min-w-0"><span className={`block font-semibold ${bad ? 'text-brand-dark' : isDone || isNow ? 'text-ink' : ''}`}>{title}<span className="sr-only">{isDone ? ', done' : isNow ? ', current step' : cancelled ? ', not reached' : ', to do'}</span></span>
        {(isDone || bad) && at && <span className="block text-sm">{date(at)}{by && <span className="block">{by}</span>}</span>}</span>
    </li>;
  })}</ol>;
}

const BANNER: Record<'ok' | 'bad' | 'info' | 'muted', string> = { ok: 'border-ok bg-[#e3f5ec]', bad: 'border-brand bg-soft', info: 'border-line bg-white', muted: 'border-line bg-[#f1ecee]' };
function Card({ tone = 'info', title, children }: { tone?: keyof typeof BANNER; title: string; children: React.ReactNode }) {
  return <section aria-label="Next step" className={`grid gap-4 rounded-(--radius-card) border p-5 text-ink ${BANNER[tone]}`}><h2 className="text-lg">{title}</h2>{children}</section>;
}

/** The one thing to do now, for whoever may do it; everyone else reads what the purchase waits for. */
function NextStep({ p, send }: CardProps) {
  const { can } = useAdmin(); const manage = can(P.PURCHASE_MANAGE);
  if (p.status === 'INVOICED') return <Card title="Waiting for the products">
    <p>The supplier invoice is saved. Stock is not updated yet.</p>
    {manage && <Form submit="Mark products received" onSubmit={(v) => send('receive', { note: v.note }, 'Products marked received')}><div className="max-w-xl"><Field name="note" label="Receiving note" optional maxLength={500} placeholder="Cartons, who delivered it" /></div></Form>}
  </Card>;
  if (p.status === 'RECEIVED') return manage ? <QaCard p={p} send={send} /> : <Card title="Waiting for the quality check"><p>The products are here. Staff check every line before it can be approved. Stock is not updated yet.</p></Card>;
  if (p.status === 'ON_HOLD') return <HoldCard p={p} send={send} manage={manage} />;
  if (p.status === 'QA_PASSED') return <ApproveCard p={p} send={send} />;
  if (p.status === 'CANCELLED') return <Card tone="muted" title="Purchase cancelled"><p>{p.cancelReason}</p><p className="text-sm">{[date(p.cancelledAt), p.cancelledByName].filter(Boolean).join(' · ')}. No stock was added and nothing is owed.</p></Card>;
  const owes = !p.supplier.isSystem && money(p.balance) > 0;
  return <Card tone="ok" title="Approved: stock is updated">
    <p>{plural(unitsOf(p), 'unit')} went into stock on {date(p.approvedAt)}{p.approvedByName && `, approved by ${p.approvedByName}`}.</p>
    <ul className="flex flex-wrap gap-2" aria-label="Stock batches">{p.lines.map((l) => { const text = `${l.batchCode} · ${plural(l.quantity, 'unit')}`; const cls = 'inline-flex min-h-8 items-center rounded-full bg-white px-3 text-sm font-semibold'; return <li key={l.id} title={nameOf(l)}>{can(P.PRODUCT_VIEW) ? <Link href={`/stock/${l.variantId}`} className={`${cls} text-brand hover:underline`}>{text}</Link> : <span className={cls}>{text}</span>}</li>; })}</ul>
    {owes && <p className="flex flex-wrap items-center gap-3">{formatBDT(p.balance)} of this purchase is not paid with it.{can(P.LEDGER_VIEW) && can(P.LEDGER_PAY) && <Link className="btn btn-sm" href={`/suppliers/${p.supplier.id}`}>Pay supplier</Link>}</p>}
  </Card>;
}

/* ---------- quality check ---------- */

function QaCard({ p, send }: CardProps) {
  // A line is OK until somebody says otherwise; its damaged units are kept as typed.
  const [damaged, setDamaged] = useState<Record<string, string>>({});
  const replaced = p.activities.findLast((a) => a.kind === 'REPLACED'); const bad = p.lines.filter((l) => l.id in damaged);
  const toggle = (id: string, on: boolean) => setDamaged(({ [id]: old, ...rest }) => (on ? { ...rest, [id]: old ?? '1' } : rest));
  return <Card title={replaced ? 'Check the products again' : 'Quality check'}>
    <p>{replaced ? 'The supplier’s replacement is here. Check every line again, not only the replaced ones.' : 'Check every line. If even one unit is damaged, the whole purchase is held until the supplier replaces it.'} Stock is not updated yet.</p>
    <Form className="grid gap-4" onSubmit={(v) => send('qa', { note: v.note, lines: p.lines.map((l, i) => ({ lineId: l.id, damagedQuantity: l.id in damaged ? Number(damaged[l.id]) : 0, note: v[`lines.${i}.note`] })) }, bad.length ? 'Purchase put on hold' : 'Quality check passed')}>{({ busy, error }) => <>
      <Table heads={['Product', 'Batch and expiry', 'Quantity', 'Condition', 'Damage']} empty="">{p.lines.map((l, i) => { const on = l.id in damaged; const at = `lines.${i}.`; return <tr key={l.id}>
        <td className="min-w-48"><span className="block font-semibold text-ink">{nameOf(l)}</span>{l.sku && <span className="block text-sm">SKU {l.sku}</span>}{replaced?.meta?.lines?.some((x) => x.lineId === l.id) && <span className={`mt-1 inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold ${TONE.warn}`}>Replaced</span>}</td>
        <td className="whitespace-nowrap">{l.batchCode}<span className="block text-sm">{l.expiresAt ? `Expires ${day(l.expiresAt)}` : 'No expiry'}</span></td>
        <td>{l.quantity}</td>
        <td><div role="group" aria-label={`Condition of ${nameOf(l)}`} className="flex gap-2"><button type="button" aria-pressed={!on} className={`btn btn-sm ${on ? 'btn-outline' : 'bg-ok! text-white'}`} onClick={() => toggle(l.id, false)}><Check size={16} aria-hidden />OK</button><button type="button" aria-pressed={on} className={`btn btn-sm ${on ? '' : 'btn-outline'}`} onClick={() => toggle(l.id, true)}><X size={16} aria-hidden />Damaged</button></div></td>
        <td className="min-w-64">{on ? <div className="grid grid-cols-[7rem_1fr] gap-2"><Field prefix={at} name="damagedQuantity" label="Damaged units" type="number" min={1} max={l.quantity} step={1} inputMode="numeric" value={damaged[l.id]} onChange={(e) => { const x = e.target.value; setDamaged((d) => ({ ...d, [l.id]: x })); }} /><Field prefix={at} name="note" label="What is wrong" optional maxLength={300} /></div> : <Field prefix={at} name="note" label="Note" optional maxLength={300} />}</td>
      </tr>; })}</Table>
      <div className="max-w-xl"><Field name="note" label="Note on the whole check" optional maxLength={500} /></div>
      {error}
      <div className="flex flex-wrap items-center gap-3"><button className={`btn ${bad.length ? '' : 'bg-ok!'}`} disabled={busy}>{bad.length ? 'Hold Purchase (Damage Found)' : 'All OK — Mark QA Passed'}</button><span role="status" className="text-sm">{bad.length ? `${plural(bad.length, 'line')} marked damaged. No line of this purchase goes into stock.` : 'Next: Super Admin approval.'}</span></div>
    </>}</Form>
  </Card>;
}

function HoldCard({ p, send, manage }: CardProps & { manage: boolean }) {
  const [open, setOpen] = useState(false); const damaged = p.lines.filter((l) => l.qaStatus === 'DAMAGED');
  return <Card tone="bad" title="On hold: damaged products found">
    <p role="alert">Purchase is on hold due to damaged items — stock has NOT been updated for any product on this purchase, and nothing is owed yet.</p>
    <ul className="grid gap-1">{damaged.map((l) => <li key={l.id}><b>{nameOf(l)}</b>: {l.damagedQuantity} of {l.quantity} damaged{l.qaNote && ` (${l.qaNote})`}</li>)}</ul>
    {manage ? <div><button type="button" className="btn" onClick={() => setOpen(true)}>Record Supplier Replacement Stock</button></div> : <p className="text-sm">Staff record the replacement when the supplier brings it.</p>}
    <Dialog open={open} onClose={() => setOpen(false)} title="Supplier replacement received" wide><Form submit="Replacement received, check again" onSubmit={(v) => send('replace', { note: v.note, lines: damaged.map((l, i) => ({ lineId: l.id, batchCode: v[`lines.${i}.batchCode`], expiresAt: v[`lines.${i}.expiresAt`] ?? null })) }, 'Replacement recorded')}>
      <p>Confirm that the supplier replaced all the damaged units below. The purchase goes back to the quality check, and every line is checked again.</p>
      {damaged.map((l, i) => <fieldset key={l.id} className="grid gap-3 rounded-2xl border border-line p-4 sm:grid-cols-2"><legend className="px-1 font-semibold text-ink">{nameOf(l)}: {plural(l.damagedQuantity, 'unit')} to replace</legend>
        <Field prefix={`lines.${i}.`} name="batchCode" label="Batch number" maxLength={60} defaultValue={l.batchCode} />
        <Field prefix={`lines.${i}.`} name="expiresAt" label="Expiry date" optional type="date" defaultValue={l.expiresAt?.slice(0, 10) ?? ''} />
      </fieldset>)}
      <p className="text-sm">Each line goes into stock as one batch, so its batch number and expiry count for all its units. If the new units expire on another day, enter the earlier date.</p>
      <Field name="note" label="Note" optional as="textarea" maxLength={500} />
    </Form></Dialog>
  </Card>;
}

/* ---------- approval ---------- */

function ApproveCard({ p, send }: CardProps) {
  const { can } = useAdmin(); const [open, setOpen] = useState(false); const [paidNow, setPaidNow] = useState(''); const [method, setMethod] = useState('CASH'); const trimmed = paidNow.trim(); const paid = money(trimmed); const hasPaidInput = trimmed !== '' && !/^0+(\.0+)?$/.test(trimmed); const units = unitsOf(p);
  return <Card tone="ok" title="All products passed QA">
    <p>All products passed QA. Waiting for Super Admin approval to update stock.</p>
    {can(P.PURCHASE_APPROVE) ? <div><button type="button" className="btn" onClick={() => setOpen(true)}>Approve &amp; Update Stock</button></div> : <p className="font-semibold">Waiting for Super Admin approval</p>}
    <Dialog open={open} onClose={() => { setOpen(false); setPaidNow(''); setMethod('CASH'); }} title={`Approve ${p.purchaseNumber}`} wide><Form className="grid gap-4" onSubmit={(v) => send('approve', { note: v.note, ...(hasPaidInput ? { paidNow: trimmed, paymentMethod: method, paymentReference: v.paymentReference, accountId: v.accountId } : {}) }, 'Purchase approved, stock updated')}>{({ busy, error }) => <>
      <p>This cannot be undone. It adds the units below to stock, sets the cost prices, and adds {formatBDT(p.total)} to what you owe {p.supplier.name}.</p>
      <Table heads={['Product', 'Batch', 'Expiry', 'Added to stock']} empty="">{[...p.lines.map((l) => <tr key={l.id}><td>{nameOf(l)}</td><td>{l.batchCode}</td><td className="whitespace-nowrap">{l.expiresAt ? day(l.expiresAt) : '—'}</td><td className="font-semibold text-ink">+{l.quantity}</td></tr>), <tr key="total" className="font-semibold text-ink"><td colSpan={3}>Total</td><td>+{units}</td></tr>]}</Table>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="paidNow" label="Pay supplier now" optional inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" placeholder="0.00" hint="Leave empty to pay later. The rest stays owed to the supplier." value={paidNow} onChange={(e) => setPaidNow(e.target.value)} />
        {(paid > 0 || hasPaidInput) && <><Field name="paymentMethod" label="Paid by" as="select" value={method} onChange={(e) => setMethod(e.target.value)}>{SUPPLIER_PAYMENT_METHODS.map((m) => <option key={m} value={m}>{label(m)}</option>)}</Field><Field name="paymentReference" label="Payment reference" optional maxLength={120} /><WalletField method={method} label="Paid from" /></>}
      </div>
      <Field name="note" label="Approval note" optional maxLength={500} />
      {error}
      <div><button className="btn" disabled={busy}>Approve and add {plural(units, 'unit')}</button></div>
    </>}</Form></Dialog>
  </Card>;
}

/* ---------- timeline ---------- */

const EVENT: Record<PurchaseActivityKind, [title: string, dot: string]> = {
  INVOICED: ['Supplier invoice entered', 'bg-[#17508f]'], RECEIVED: ['Products received', 'bg-[#17508f]'], QA_FAILED: ['Quality check: damage found, put on hold', 'bg-brand'], REPLACED: ['Supplier replacement received', 'bg-warn'],
  QA_PASSED: ['Quality check passed', 'bg-ok'], APPROVED: ['Approved, stock updated', 'bg-ok'], CANCELLED: ['Purchase cancelled', 'bg-body'],
};
const AGAIN: Partial<Record<PurchaseActivityKind, string>> = { QA_FAILED: 'Checked again: damage found, put on hold', QA_PASSED: 'Checked again: all passed' };

function Timeline({ items }: { items: PurchaseActivityDTO[] }) {
  if (!items.length) return <p className="panel">This purchase was saved before quality checks and approvals were recorded. Its products went straight into stock.</p>;
  return <ol className="panel grid gap-0">{items.map((a, i) => <li key={a.id} className="relative grid grid-cols-[1rem_1fr] gap-3 pb-5 last:pb-0">
    {i < items.length - 1 && <span aria-hidden className="absolute top-4 bottom-0 left-[7px] w-0.5 bg-line" />}
    <span aria-hidden className={`relative mt-1.5 size-4 rounded-full border-4 border-white ring-1 ring-line ${EVENT[a.kind][1]}`} />
    <div className="min-w-0"><p className="font-semibold text-ink">{(a.meta?.recheck && AGAIN[a.kind]) || EVENT[a.kind][0]}</p>
      <p className="text-sm">{date(a.createdAt)}{a.actorName && ` · ${a.actorName}`}</p>
      {a.meta?.lines && <ul className="mt-1">{a.meta.lines.map((l) => <li key={l.lineId}>{l.name}: {a.kind === 'REPLACED' ? `${plural(l.quantity, 'unit')} replaced, batch ${l.batchCode}${l.expiresAt ? `, expires ${day(l.expiresAt)}` : ''}` : `${l.quantity} of ${l.of} damaged`}{l.note && ` (${l.note})`}</li>)}</ul>}
      {a.meta?.paid && <p className="mt-1">{formatBDT(a.meta.paid)} paid to the supplier</p>}
      {a.note && <p className="mt-1 whitespace-pre-wrap break-words">{a.note}</p>}</div>
  </li>)}</ol>;
}
