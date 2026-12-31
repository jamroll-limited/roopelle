'use client';
import { PERMISSIONS as P, type PurchaseActivityKind } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { PurchaseActivityDTO, PurchaseDetailDTO, PurchaseLineDTO, PurchaseReceiverDTO } from '@roopelle/shared';
import { Check, Download, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { Field, Form } from './form';
import { PurchaseBadge, purchaseDoc } from './purchase-status';
import { Denied } from './purchases';
import { useAdmin } from './shell';
import { PayDialog } from './supplier-payments';
import { A, Act, date, day, Dialog, Head, label, State, Table, TONE, useData, type Tone } from './ui';

type Step = 'receive' | 'qa' | 'approve' | 'cancel';
/** Sends one step of the Purchase and shows where it stands afterwards. */
type Send = (step: Step, body: object, done: string) => Promise<void>;
interface CardProps { p: PurchaseDetailDTO; send: Send }
/** The units of a line that passed the check. */
const goodOf = (l: PurchaseLineDTO) => l.quantity - l.damagedQuantity;

const nameOf = (l: PurchaseLineDTO) => (l.variantName ? `${l.productName} – ${l.variantName}` : l.productName);
const unitsOf = (p: PurchaseDetailDTO) => p.lines.reduce((n, l) => n + goodOf(l), 0);
const damagedOf = (p: PurchaseDetailDTO) => p.lines.reduce((n, l) => n + l.damagedQuantity, 0);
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
  const cards: [string, string][] = p ? [['Total', formatBDT(p.total)], ['Paid', formatBDT(p.paid)], ['Still to pay', p.supplier.isSystem || p.status === 'CANCELLED' ? '—' : approved ? formatBDT(p.balance) : 'After stock update']] : [];
  return <State {...r}>{p && <>
    <Head title={p.purchaseNumber}><PurchaseBadge stage={p.stage} />{!p.supplier.isSystem && <Link className="btn btn-outline" href={`/purchases/${p.id}/print`}><Download size={16} aria-hidden />Download {purchaseDoc(p)}</Link>}<Link className="btn btn-outline" href="/purchases">All purchases</Link></Head>
    <p className="mb-4">{can(P.LEDGER_VIEW) ? <A href={`/suppliers/${p.supplier.id}`}>{p.supplier.name}</A> : p.supplier.name} · {day(p.purchasedAt)}{p.invoiceNo && ` · invoice ${p.invoiceNo}`}{p.createdByName && ` · entered by ${p.createdByName}`}</p>
    <Stepper p={p} />
    {/* A new step starts with an empty form and no open dialog. */}
    <NextStep key={p.stage} p={p} send={send} reload={r.reload} />
    <dl className="my-6 grid gap-3 sm:grid-cols-3">{cards.map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="mt-1 text-2xl font-semibold text-ink">{v}</dd></div>)}</dl>
    <QaSummary p={p} />
    {p.note && <p className="panel mb-6 whitespace-pre-wrap">{p.note}</p>}
    <h2 className="sec-h">Products</h2>
    <Table heads={['Product', 'SKU', 'Batch number', 'Expiry', 'Ordered', 'Damaged', 'Accepted', 'Quality check', ...(can(P.PRODUCT_COST) ? ['Unit cost', 'Line total'] : [])]} empty="">{p.lines.map((l) => <tr key={l.id}><td>{nameOf(l)}</td><td>{l.sku ?? '—'}</td><td>{l.batchId && can(P.PRODUCT_VIEW) ? <A href={`/stock/${l.variantId}`}>{l.batchCode}</A> : l.batchCode}</td><td className="whitespace-nowrap">{l.expiresAt ? day(l.expiresAt) : '—'}</td><td>{l.quantity}</td><td className={l.damagedQuantity ? 'font-semibold text-brand-dark' : ''}>{p.qaVerifiedAt ? l.damagedQuantity : '—'}</td><td>{p.qaVerifiedAt ? goodOf(l) : '—'}</td><td><LineCheck l={l} /></td>{can(P.PRODUCT_COST) && <><td className="whitespace-nowrap">{l.unitCost && formatBDT(l.unitCost)}</td><td className="whitespace-nowrap">{l.lineTotal && formatBDT(l.lineTotal)}</td></>}</tr>)}</Table>
    {p.payments.length > 0 && <><h2 className="sec-h mt-6">Payments</h2><Table heads={['Paid on', 'Method', 'Reference', 'Amount']} empty="">{p.payments.map((x) => <tr key={x.id}><td>{day(x.paidAt)}</td><td>{label(x.method)}</td><td>{x.reference ?? '—'}</td><td>{formatBDT(x.amount)}</td></tr>)}</Table></>}
    <h2 className="sec-h mt-6">Timeline</h2>
    <Timeline items={p.activities} />
    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 text-sm">
      <p>{approved ? 'A purchase in stock cannot be changed. To correct it, make an Adjustment or a Supplier return.' : p.status === 'CANCELLED' ? 'A cancelled purchase cannot be reopened. Enter a new one if the products come after all.' : 'The quotation itself cannot be edited. If it is wrong, a Super Admin can cancel it and it can be entered again.'}</p>
      {!approved && p.status !== 'CANCELLED' && can(P.PURCHASE_APPROVE) && <Act danger onClick={() => setCancelling(true)}>Cancel purchase</Act>}
    </div>
    <Dialog open={cancelling} onClose={() => setCancelling(false)} title={`Cancel ${p.purchaseNumber}`}><Form submit="Cancel purchase" onSubmit={async (v) => { await send('cancel', { reason: v.reason }, 'Purchase cancelled'); setCancelling(false); }}>
      <p>Use this when the supplier cancels or takes the products back. No stock is added and nothing is owed.</p>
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
  return { INVOICED: 1, RECEIVED: 2, QA_PASSED: 3, PAYMENT_PENDING: 4, CLOSED: 5 }[p.stage as Exclude<typeof p.stage, 'CANCELLED'>];
}

function Stepper({ p }: { p: PurchaseDetailDTO }) {
  const done = doneSteps(p); const cancelled = p.status === 'CANCELLED';
  const steps: [title: string, at: string | null, by: string | null][] = [
    ['Quotation', p.createdAt, p.createdByName], ['Received', p.receivedAt, p.receivedByName],
    ['QA verify', p.qaVerifiedAt, p.qaVerifiedByName], ['Stock updated', p.approvedAt, p.approvedByName],
    [p.stage === 'CLOSED' ? 'Closed' : 'Payment', p.payments.at(-1)?.paidAt ?? null, null],
  ];
  return <ol aria-label="Progress" className="panel mb-4 grid gap-4 sm:grid-cols-5 sm:gap-2">{steps.map(([title, at, by], i) => {
    const isDone = i < done; const isNow = i === done && !cancelled;
    const dot = isDone ? 'bg-ok text-white' : isNow ? 'bg-white text-brand ring-2 ring-brand' : 'bg-[#f1ecee] text-body';
    return <li key={i} aria-current={isNow ? 'step' : undefined} className="relative flex gap-3 sm:flex-col sm:items-center sm:gap-2 sm:text-center">
      {i > 0 && <span aria-hidden className={`absolute top-4 right-1/2 -z-0 h-0.5 w-full max-sm:hidden ${i <= done - 1 ? 'bg-ok' : 'bg-line'}`} />}
      <span aria-hidden className={`relative z-10 grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold ${dot}`}>{isDone ? <Check size={16} /> : i + 1}</span>
      <span className="min-w-0"><span className={`block font-semibold ${isDone || isNow ? 'text-ink' : ''}`}>{title}<span className="sr-only">{isDone ? ', done' : isNow ? ', current step' : cancelled ? ', not reached' : ', to do'}</span></span>
        {isDone && at && <span className="block text-sm">{date(at)}{by && <span className="block">{by}</span>}</span>}</span>
    </li>;
  })}</ol>;
}

const BANNER: Record<'ok' | 'bad' | 'info' | 'muted', string> = { ok: 'border-ok bg-[#e3f5ec]', bad: 'border-brand bg-soft', info: 'border-line bg-white', muted: 'border-line bg-[#f1ecee]' };
function Card({ tone = 'info', title, children }: { tone?: keyof typeof BANNER; title: string; children: React.ReactNode }) {
  return <section aria-label="Next step" className={`grid gap-4 rounded-(--radius-card) border p-5 text-ink ${BANNER[tone]}`}><h2 className="text-lg">{title}</h2>{children}</section>;
}

/** The one thing to do now, for whoever may do it; everyone else reads what the purchase waits for. */
function NextStep({ p, send, reload }: CardProps & { reload: () => Promise<void> }) {
  const { can } = useAdmin(); const manage = can(P.PURCHASE_MANAGE);
  if (p.status === 'INVOICED') return <Card title="Waiting for the products">
    <p>The quotation is saved. Download it to send to the supplier. Stock is not updated yet.</p>
    {manage && <ReceiveForm send={send} />}
  </Card>;
  if (p.status === 'RECEIVED') return manage ? <QaCard p={p} send={send} /> : <Card title="Waiting for the quality check"><p>The products are here. Staff check every line before it goes into stock. Stock is not updated yet.</p></Card>;
  if (p.status === 'QA_PASSED') return <StockCard p={p} send={send} />;
  if (p.status === 'CANCELLED') return <Card tone="muted" title="Purchase cancelled"><p>{p.cancelReason}</p><p className="text-sm">{[date(p.cancelledAt), p.cancelledByName].filter(Boolean).join(' · ')}. No stock was added and nothing is owed.</p></Card>;
  return <PaymentCard p={p} reload={reload} />;
}

/** In stock: paying the rest closes the purchase. */
function PaymentCard({ p, reload }: { p: PurchaseDetailDTO; reload: () => Promise<void> }) {
  const { can } = useAdmin(); const [paying, setPaying] = useState(false); const due = p.stage === 'PAYMENT_PENDING';
  return <Card tone={due ? 'info' : 'ok'} title={due ? 'Stock is updated, payment pending' : p.supplier.isSystem ? 'Stock is updated' : 'Paid and closed'}>
    <p>{plural(unitsOf(p), 'unit')} went into stock on {date(p.approvedAt)}{p.approvedByName && `, by ${p.approvedByName}`}.{due && ` Download the invoice and pay ${p.supplier.name} the ${formatBDT(p.balance)} that is left. The purchase closes when it is paid in full.`}</p>
    <ul className="flex flex-wrap gap-2" aria-label="Stock batches">{p.lines.filter(goodOf).map((l) => { const text = `${l.batchCode} · ${plural(goodOf(l), 'unit')}`; const cls = 'inline-flex min-h-8 items-center rounded-full border border-line bg-white px-3 text-sm font-semibold'; return <li key={l.id} title={nameOf(l)}>{can(P.PRODUCT_VIEW) ? <Link href={`/stock/${l.variantId}`} className={`${cls} text-brand hover:underline`}>{text}</Link> : <span className={cls}>{text}</span>}</li>; })}</ul>
    {due && <div className="flex flex-wrap items-center gap-3"><Link className="btn btn-outline" href={`/purchases/${p.id}/print`}><Download size={16} aria-hidden />Download invoice</Link>{can(P.LEDGER_PAY) ? <button type="button" className="btn" onClick={() => setPaying(true)}>Pay supplier</button> : <span className="text-sm">Waiting for someone who may pay suppliers.</span>}</div>}
    <PayDialog supplier={p.supplier} purchase={p} balance={p.balance} open={paying} onClose={() => setPaying(false)} onPaid={reload} />
  </Card>;
}

/** The employee who did a step; it starts on the person signed in, who is also offered when the list cannot be loaded. */
function EmployeeField({ name, label: text, value, onChange }: { name: string; label: string; value: string; onChange: (id: string) => void }) {
  const { user } = useAdmin(); const r = useData<PurchaseReceiverDTO[]>('/admin/purchases/receivers');
  const staff = r.data ?? []; const list = staff.some((x) => x.id === user.id) ? staff : [{ id: user.id, name: user.name, roles: [] }, ...staff];
  return <div><Field name={name} label={text} as="select" value={value} onChange={(e) => onChange(e.target.value)}>{list.map((x) => <option key={x.id} value={x.id}>{x.name}{x.id === user.id ? ' (you)' : x.roles.length > 0 && ` (${x.roles.map(label).join(', ')})`}</option>)}</Field>
    {r.error && <p role="alert" className="mt-1 text-sm">The other employees could not be loaded. <button type="button" className="font-semibold text-brand hover:underline" onClick={() => void r.reload()}>Try again</button></p>}</div>;
}

function ReceiveForm({ send }: { send: Send }) {
  const { user } = useAdmin(); const [chosen, setChosen] = useState(user.id);
  return <Form submit="Mark products received" onSubmit={(v) => send('receive', { receivedById: chosen, note: v.note }, 'Products marked received')}><div className="grid max-w-3xl gap-4 sm:grid-cols-2">
    <EmployeeField name="receivedById" label="Received by" value={chosen} onChange={setChosen} />
    <Field name="note" label="Receiving note" optional maxLength={500} placeholder="Cartons, who delivered it" />
  </div></Form>;
}

/* ---------- quality check ---------- */

/** What the check found and who did it, kept on the page after the step. */
function QaSummary({ p }: { p: PurchaseDetailDTO }) {
  const [open, damaged] = [p.lines.filter((l) => l.damagedQuantity > 0), damagedOf(p)];
  if (!p.qaVerifiedAt || p.supplier.isSystem) return null;
  const facts: [string, React.ReactNode][] = [['Ordered', plural(unitsOf(p) + damaged, 'unit')], ['Damaged', <span key="d" className={damaged ? 'text-brand-dark' : ''}>{plural(damaged, 'unit')}</span>], ['Accepted', plural(unitsOf(p), 'unit')], ['Verified by', p.qaVerifiedByName ?? '—'], ['Verified on', date(p.qaVerifiedAt)]];
  return <section className="panel mb-6 grid gap-4" aria-label="Quality check result"><h2 className="text-lg">Quality check result</h2>
    <dl className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">{facts.map(([k, v]) => <div key={k}><dt className="text-sm">{k}</dt><dd className="font-semibold text-ink">{v}</dd></div>)}</dl>
    {damaged > 0 && <><ul className="grid gap-1">{open.map((l) => <li key={l.id}><b className="text-ink">{nameOf(l)}</b>: {l.damagedQuantity} of {l.quantity} damaged{l.qaNote && ` (${l.qaNote})`}</li>)}</ul>
      <p className="text-sm">The damaged units are not in stock and not paid for. Ordered total {formatBDT(p.orderedTotal)}, accepted total {formatBDT(p.total)}.</p></>}
  </section>;
}

function QaCard({ p, send }: CardProps) {
  // A line is OK until somebody says otherwise; its damaged units are kept as typed.
  const [damaged, setDamaged] = useState<Record<string, string>>({}); const { user } = useAdmin(); const [checker, setChecker] = useState(user.id);
  const replaced = p.activities.findLast((a) => a.kind === 'REPLACED'); const bad = p.lines.filter((l) => l.id in damaged);
  const lost = bad.reduce((n, l) => n + Math.min(l.quantity, Math.max(0, Number(damaged[l.id]) || 0)), 0); const kept = p.lines.reduce((n, l) => n + l.quantity, 0) - lost;
  const toggle = (id: string, on: boolean) => setDamaged(({ [id]: old, ...rest }) => (on ? { ...rest, [id]: old ?? '1' } : rest));
  return <Card title={replaced ? 'Check the products again' : 'Quality check'}>
    <p>{replaced ? 'The supplier’s replacement is here. Check every line again, not only the replaced ones.' : 'Check every line. Damaged units are left out: only the good ones go into stock and are paid for.'} Stock is not updated yet.</p>
    <Form className="grid gap-4" onSubmit={(v) => send('qa', { verifiedById: checker, note: v.note, lines: p.lines.map((l, i) => ({ lineId: l.id, damagedQuantity: l.id in damaged ? Number(damaged[l.id]) : 0, note: v[`lines.${i}.note`] })) }, lost ? `Quality check saved, ${lost} damaged` : 'Quality check passed')}>{({ busy, error }) => <>
      <Table heads={['Product', 'Batch and expiry', 'Quantity', 'Condition', 'Damage']} empty="">{p.lines.map((l, i) => { const on = l.id in damaged; const at = `lines.${i}.`; return <tr key={l.id}>
        <td className="min-w-48"><span className="block font-semibold text-ink">{nameOf(l)}</span>{l.sku && <span className="block text-sm">SKU {l.sku}</span>}{replaced?.meta?.lines?.some((x) => x.lineId === l.id) && <span className={`mt-1 inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold ${TONE.warn}`}>Replaced</span>}</td>
        <td className="whitespace-nowrap">{l.batchCode}<span className="block text-sm">{l.expiresAt ? `Expires ${day(l.expiresAt)}` : 'No expiry'}</span></td>
        <td>{l.quantity}</td>
        <td><div role="group" aria-label={`Condition of ${nameOf(l)}`} className="flex gap-2"><button type="button" aria-pressed={!on} className={`btn btn-sm ${on ? 'btn-outline' : 'bg-ok! text-white'}`} onClick={() => toggle(l.id, false)}><Check size={16} aria-hidden />OK</button><button type="button" aria-pressed={on} className={`btn btn-sm ${on ? '' : 'btn-outline'}`} onClick={() => toggle(l.id, true)}><X size={16} aria-hidden />Damaged</button></div></td>
        <td className="min-w-64">{on ? <div className="grid grid-cols-[7rem_1fr] gap-2"><Field prefix={at} name="damagedQuantity" label="Damaged units" type="number" min={1} max={l.quantity} step={1} inputMode="numeric" value={damaged[l.id]} onChange={(e) => { const x = e.target.value; setDamaged((d) => ({ ...d, [l.id]: x })); }} /><Field prefix={at} name="note" label="What is wrong" optional maxLength={300} /></div> : <Field prefix={at} name="note" label="Note" optional maxLength={300} />}</td>
      </tr>; })}</Table>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2"><EmployeeField name="verifiedById" label="Verified by" value={checker} onChange={setChecker} /><Field name="note" label="Note on the whole check" optional maxLength={500} /></div>
      {error}
      <div className="flex flex-wrap items-center gap-3"><button className="btn bg-ok!" disabled={busy}>{lost ? `Accept ${plural(kept, 'good unit')}` : 'All OK, mark QA passed'}</button><span role="status" className="text-sm">{lost ? `${plural(lost, 'damaged unit')} left out. ` : ''}Next: update the stock.</span></div>
    </>}</Form>
  </Card>;
}

/* ---------- into stock ---------- */

function StockCard({ p, send }: CardProps) {
  const { can } = useAdmin(); const [open, setOpen] = useState(false); const units = unitsOf(p); const damaged = damagedOf(p);
  if (!units) return <Card tone="bad" title="Every unit is damaged"><p>Nothing of this purchase can go into stock and nothing is owed. {can(P.PURCHASE_APPROVE) ? 'Cancel it at the bottom of this page.' : 'A Super Admin can cancel it.'}</p></Card>;
  return <Card tone="ok" title="Quality check done">
    <p>{plural(units, 'good unit')} can go into stock{damaged > 0 && `; ${plural(damaged, 'damaged unit')} left out`}.</p>
    {can(P.PURCHASE_MANAGE) ? <div><button type="button" className="btn" onClick={() => setOpen(true)}>Update stock</button></div> : <p className="font-semibold">Waiting for staff to update the stock.</p>}
    <Dialog open={open} onClose={() => setOpen(false)} title={`Update stock from ${p.purchaseNumber}`} wide><Form className="grid gap-4" onSubmit={(v) => send('approve', { note: v.note }, 'Stock updated, invoice ready')}>{({ busy, error }) => <>
      <p>This cannot be undone. It adds the units below to stock, sets the cost prices, makes the invoice, and adds {formatBDT(p.total)} to what you owe {p.supplier.name}.</p>
      <Table heads={['Product', 'Batch', 'Expiry', 'Damaged', 'Added to stock']} empty="">{[...p.lines.map((l) => <tr key={l.id}><td>{nameOf(l)}</td><td>{l.batchCode}</td><td className="whitespace-nowrap">{l.expiresAt ? day(l.expiresAt) : '—'}</td><td>{l.damagedQuantity || '—'}</td><td className="font-semibold text-ink">+{goodOf(l)}</td></tr>), <tr key="total" className="font-semibold text-ink"><td colSpan={3}>Total</td><td>{damaged || '—'}</td><td>+{units}</td></tr>]}</Table>
      <Field name="note" label="Note" optional maxLength={500} />
      {error}
      <div><button className="btn" disabled={busy}>Add {plural(units, 'unit')} to stock</button></div>
    </>}</Form></Dialog>
  </Card>;
}

/* ---------- timeline ---------- */

const EVENT: Record<PurchaseActivityKind, [title: string, dot: string]> = {
  INVOICED: ['Quotation created', 'bg-[#17508f]'], RECEIVED: ['Products received', 'bg-[#17508f]'], QA_FAILED: ['Quality check: damage found, put on hold', 'bg-brand'], REPLACED: ['Supplier replacement received', 'bg-warn'],
  QA_PASSED: ['Quality check done', 'bg-ok'], APPROVED: ['Stock updated, invoice made', 'bg-ok'], CANCELLED: ['Purchase cancelled', 'bg-body'],
};
const AGAIN: Partial<Record<PurchaseActivityKind, string>> = { QA_FAILED: 'Checked again: damage found, put on hold', QA_PASSED: 'Checked again: all passed' };

function Timeline({ items }: { items: PurchaseActivityDTO[] }) {
  if (!items.length) return <p className="panel">This purchase was saved before its steps were recorded. Its products went straight into stock.</p>;
  return <ol className="panel grid gap-0">{items.map((a, i) => <li key={a.id} className="relative grid grid-cols-[1rem_1fr] gap-3 pb-5 last:pb-0">
    {i < items.length - 1 && <span aria-hidden className="absolute top-4 bottom-0 left-[7px] w-0.5 bg-line" />}
    <span aria-hidden className={`relative mt-1.5 size-4 rounded-full border-4 border-white ring-1 ring-line ${EVENT[a.kind][1]}`} />
    <div className="min-w-0"><p className="font-semibold text-ink">{(a.meta?.recheck && AGAIN[a.kind]) || EVENT[a.kind][0]}</p>
      <p className="text-sm">{date(a.createdAt)}{a.actorName && ` · ${a.actorName}`}</p>
      {a.meta?.lines && <ul className="mt-1">{a.meta.lines.map((l) => <li key={l.lineId}>{l.name}: {a.kind === 'REPLACED' ? `${plural(l.quantity, 'unit')} replaced, batch ${l.batchCode}${l.expiresAt ? `, expires ${day(l.expiresAt)}` : ''}` : `${l.quantity} of ${l.of} damaged`}{l.note && ` (${l.note})`}</li>)}</ul>}
      {a.meta?.receivedBy && <p className="mt-1">Received by {a.meta.receivedBy}</p>}
      {a.meta?.verifiedBy && <p className="mt-1">Verified by {a.meta.verifiedBy}</p>}
      {a.meta?.paid && <p className="mt-1">{formatBDT(a.meta.paid)} paid to the supplier</p>}
      {a.note && <p className="mt-1 whitespace-pre-wrap break-words">{a.note}</p>}</div>
  </li>)}</ol>;
}
