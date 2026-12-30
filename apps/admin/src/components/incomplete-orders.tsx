'use client';
import { INCOMPLETE_DISMISS_REASONS, PERMISSIONS as P, type IncompleteOrderStatus } from '@roopelle/shared/enums';
import { formatBDT, fromMinor } from '@roopelle/shared/money';
import type { LocationDivisionDTO, Paginated } from '@roopelle/shared';
import { MessageCircle, Phone } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { StatusTabs } from './accounts';
import { CallFields, callForm, Calls, Denied, type Call, type Caller } from './drop';
import { LockNote, useCutoffLock } from './cutoff';
import { Field, Form } from './form';
import { money, ProductSearch, stock, type Hit } from './manual-order';
import { PathaoRate, phoneKey, type PathaoRates } from './orders';
import { useAdmin } from './shell';
import { A, Badge, date, Dialog, Empty, Find, Head, Pager, Pick, Range, State, SyncInput, TONE, useData, useListState } from './ui';

interface Item { variantId: string; productName: string; variantName: string | null; sku: string | null; imageUrl: string | null; unitPrice: string; quantity: number; lineTotal: string }
interface Lead {
  id: string; phone: string; fullName: string | null; email: string | null; line1: string | null; area: string | null; district: string | null; policeStationId: string | null; policeStationName: string | null;
  customerNote: string | null; paymentMethod: string | null; packagingName: string | null; couponCode: string | null; items: Item[]; subtotal: string; discountTotal: string; grandTotal: string;
  status: IncompleteOrderStatus; isRecent: boolean; callerId: string | null; callerName: string | null;
  convertedOrder: { id: string; orderNumber: string; status: string; grandTotal: string } | null; convertedByName: string | null; selfConverted: boolean; convertedAt: string | null;
  dismissReason: string | null; dismissedByName: string | null; dismissedAt: string | null; lastActivityAt: string; calls: Call[];
  customer: { id: string; name: string; tag: string; ordersCount: number; deliveredCount: number; returnedCount: number } | null;
}
interface Detail extends Lead { items: (Item & { current: Hit | null })[] }
interface Summary { total: number; newCount: number; contactedCount: number; convertedCount: number; dismissedCount: number; selfCompletedCount: number; duplicateCount: number; convertedAmount: string; conversionRate: number }
interface List extends Paginated<Lead> { summary: Summary; outcomes: string[]; callers: Caller[] }
interface Line extends Hit { quantity: string; /** The price when the customer left. */ seen?: string; /** No longer sold: it must be removed. */ gone?: boolean }
interface Made { id: string; orderNumber: string; problem?: string; confirmLocked?: string }
type Action = 'call' | 'accept' | 'dismiss' | 'assign';

const base = '/admin/drop/incomplete-orders';
const PAY: Record<string, string> = { cod: 'Cash on delivery', paystation: 'PayStation', sslcommerz: 'Online payment', stripe: 'Card' };
const who = (l: Lead) => l.fullName ?? l.customer?.name ?? 'No name yet';
const itemName = (i: Item) => (i.variantName ? `${i.productName} – ${i.variantName}` : i.productName);
const whatsapp = (l: Lead) => `https://wa.me/88${phoneKey(l.phone)}?text=${encodeURIComponent(`Hello${l.fullName ? ` ${l.fullName}` : ''}, this is Roopelle. You left some items in your cart. Can we help you complete the order?`)}`;

function Stats({ s }: { s: Summary }) {
  const tiles: [string, string, string?][] = [['New to call', String(s.newCount)], ['Contacted', String(s.contactedCount)], ['Converted orders', String(s.convertedCount), 'Accepted by staff'], ['Amount recovered', formatBDT(s.convertedAmount), 'Without cancelled or rejected orders'], ['Conversion rate', `${s.conversionRate}%`, `${s.convertedCount} of ${s.total}`]];
  return <><dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">{tiles.map(([l, v, note]) => <div key={l} className="panel"><dt className="text-sm">{l}</dt><dd className="text-2xl font-semibold text-ink tabular-nums">{v}</dd>{note && <p className="text-sm">{note}</p>}</div>)}</dl>
    {s.selfCompletedCount > 0 && <p className="-mt-2 mb-4 px-1 text-sm">{s.selfCompletedCount.toLocaleString('en')} more finished checkout by themselves. They are listed under Converted but not counted above.</p>}</>;
}

/** What became of a record that is closed. */
function Outcome({ l }: { l: Lead }) {
  if (l.status === 'CONVERTED') return <p className="rounded-xl bg-soft p-3 text-ink">{l.convertedOrder ? <><A href={`/orders/${l.convertedOrder.id}`}>{l.convertedOrder.orderNumber}</A> · {formatBDT(l.convertedOrder.grandTotal)} <Badge value={l.convertedOrder.status} /></> : 'The order was deleted.'}<span className="block text-sm">{l.selfConverted ? 'The customer finished checkout' : `Accepted by ${l.convertedByName}`}, {date(l.convertedAt)}</span></p>;
  if (l.status === 'DISMISSED') return <p className="rounded-xl bg-tint p-3 text-ink">{l.dismissReason}<span className="block text-sm">{l.dismissedByName ?? 'Closed when the customer ordered'}, {date(l.dismissedAt)}</span></p>;
  return null;
}

function LeadCard({ l, pathao, act }: { l: Lead; pathao: { data: PathaoRates | null; error: string } | null; act: (a: Action) => void }) {
  const { can, user } = useAdmin(); const open = l.status === 'NEW' || l.status === 'CONTACTED'; const calls = can(P.DROP_CALL); const assigns = can(P.DROP_ASSIGN);
  const address = [l.line1, l.area, l.policeStationName, l.district].filter(Boolean).join(', '); const name = who(l);
  return <li className="panel">
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <h2 className="flex flex-wrap items-center gap-2 text-lg break-words text-ink">{name}{l.customer && <Badge value={l.customer.tag} />}</h2>
        <div className="flex flex-wrap items-center gap-x-4"><a href={`tel:${l.phone}`} className="inline-flex min-h-10 items-center gap-1.5 font-semibold text-brand tabular-nums underline underline-offset-2"><Phone size={15} aria-hidden />{l.phone}</a><a href={whatsapp(l)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-1.5 font-semibold text-ok"><MessageCircle size={15} aria-hidden />WhatsApp</a></div>
        <p className="text-sm">{l.customer ? <>{can(P.CUSTOMER_VIEW) ? <A href={`/customers/${l.customer.id}`}>{l.customer.name}</A> : l.customer.name}: {l.customer.ordersCount} {l.customer.ordersCount === 1 ? 'order' : 'orders'}, {l.customer.deliveredCount} delivered, {l.customer.returnedCount} returned</> : 'No earlier orders'}</p>
        {pathao && <PathaoRate phone={l.phone} rates={pathao} />}
        <p className="mt-3 break-words text-ink">{address || 'No address yet'}</p>{l.email && <p className="text-sm break-all">{l.email}</p>}
        {l.customerNote && <p className="mt-2 rounded-xl bg-tint p-3 text-sm break-words whitespace-pre-wrap"><b className="text-ink">Customer note:</b> {l.customerNote}</p>}
      </div>
      <div className="min-w-0">
        <ul className="grid gap-3">{l.items.map((i) => <li key={i.variantId} className="flex items-center gap-3">{i.imageUrl ? <Image unoptimized src={i.imageUrl} alt="" width={44} height={44} className="size-11 shrink-0 rounded-lg object-cover" /> : <span aria-hidden className="size-11 shrink-0 rounded-lg bg-tint" />}<span className="min-w-0 flex-1"><span className="block break-words text-ink">{itemName(i)}</span><span className="block text-sm tabular-nums">{i.quantity} × {formatBDT(i.unitPrice)}</span></span><span className="shrink-0 font-semibold text-ink tabular-nums">{formatBDT(i.lineTotal)}</span></li>)}</ul>
        <p className="mt-3 flex justify-between gap-3 border-t border-line pt-3 font-semibold text-ink"><span>Total the customer saw</span><span className="tabular-nums">{formatBDT(l.grandTotal)}</span></p>
        <p className="text-sm">{[Number(l.discountTotal) > 0 && `${formatBDT(l.discountTotal)} discount${l.couponCode ? ` (${l.couponCode})` : ''}`, l.packagingName, l.paymentMethod && (PAY[l.paymentMethod] ?? l.paymentMethod)].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2"><Badge value={l.status} tone={l.status === 'CONVERTED' ? 'ok' : l.status === 'DISMISSED' ? 'muted' : l.status === 'CONTACTED' ? 'info' : 'warn'} />{l.isRecent && <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm ${TONE.calm}`}>May still be typing</span>}</p>
        <p className="mt-2 text-sm">Last activity {date(l.lastActivityAt)}</p><p className="mb-3 text-sm">Caller: <b className="text-ink">{l.callerId === user.id ? 'You' : (l.callerName ?? 'Not assigned')}</b></p>
        <Outcome l={l} />
        <div className={open ? '' : 'mt-3'}><Calls calls={l.calls} who={user.id} /></div>
      </div>
    </div>
    {l.status !== 'CONVERTED' && <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4 empty:hidden">
      {open && calls && <button type="button" className="btn btn-sm" aria-label={`Record a call with ${name}`} onClick={() => act('call')}>Record call</button>}
      {can(P.ORDER_CREATE) && <button type="button" className={`btn btn-sm ${open && calls ? 'btn-soft' : ''}`} aria-label={`Accept as order for ${name}`} onClick={() => act('accept')}>Accept as order</button>}
      {open && assigns && <button type="button" className="btn btn-outline btn-sm" aria-label={`Assign a caller for ${name}`} onClick={() => act('assign')}>{l.callerId ? 'Change caller' : 'Assign caller'}</button>}
      {open && (calls || assigns) && <button type="button" className="btn btn-outline btn-sm" aria-label={`Dismiss ${name}`} onClick={() => act('dismiss')}>Dismiss</button>}
    </div>}
  </li>;
}

/** The order as staff agree it with the customer on the phone. It starts from what the customer typed; prices and stock are the current ones. */
function Accept({ lead, tree, onDone }: { lead: Detail; tree: LocationDivisionDTO[]; onDone: (m: Made) => void }) {
  const { can } = useAdmin(); const confirming = useRef(false); const confirmLocked = useCutoffLock().locked('confirm');
  const districts = tree.flatMap((d) => d.districts.map((x) => ({ ...x, division: d.name })));
  const home = districts.find((d) => d.stations.some((x) => x.id === lead.policeStationId)); const start = home ?? districts.find((d) => d.name === lead.district);
  const [districtId, setDistrictId] = useState(start?.id ?? ''); const [stationId, setStationId] = useState(home ? lead.policeStationId! : '');
  const [lines, setLines] = useState<Line[]>(lead.items.map((i) => (i.current ? { ...i.current, quantity: String(i.quantity), seen: i.unitPrice } : { id: i.variantId, sku: i.sku, label: itemName(i), price: i.unitPrice, onHand: 0, trackInventory: true, allowBackorder: false, quantity: String(i.quantity), gone: true })));
  const [discount, setDiscount] = useState(Number(lead.discountTotal) > 0 ? lead.discountTotal : ''); const [charge, setCharge] = useState(''); const [edited, setEdited] = useState(false);
  const sub = lines.reduce((n, l) => n + (l.gone ? 0 : money(l.price) * (Number(l.quantity) || 0)), 0); const off = Math.min(money(discount), sub); const after = sub - off;
  const rate = useData<{ deliveryCharge: string | null; zoneName: string | null }>(stationId ? `/admin/orders/delivery-charge?policeStationId=${stationId}&subtotal=${fromMinor(after)}` : null);
  useEffect(() => { if (!edited && rate.data) setCharge(rate.data.deliveryCharge ?? ''); }, [rate.data, edited]);
  const add = (v: Hit) => setLines((x) => (x.some((l) => l.id === v.id) ? x.map((l) => (l.id === v.id ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l)) : [...x, { ...v, quantity: '1' }]));
  const save = async (v: Record<string, string>) => {
    if (!lines.length) throw new RequestError(400, 'Add at least one product');
    if (lines.some((l) => l.gone)) throw new RequestError(400, 'Remove the products that are no longer sold');
    const confirm = confirming.current;
    try {
      const m = await api<Made>(`${base}/${lead.id}/convert`, 'POST', { fullName: v.fullName, phone: v.phone, email: v.email ?? '', line1: v.line1, area: v.area ?? '', policeStationId: stationId, items: lines.map((l) => ({ variantId: l.id, quantity: Number(l.quantity) })), discount: discount.trim() || '0', ...(charge.trim() ? { deliveryCharge: charge.trim() } : {}), customerNote: v.customerNote ?? '', confirm });
      onDone({ ...m, problem: m.confirmLocked });
    } catch (e) {
      const b = (e as RequestError).body as { saved?: Made; short?: { needed: number; available: number; message: string }[] } | undefined;
      if (!b?.saved) throw e;
      // The order exists, only Confirm was refused. A short line's message is "<product>: n ordered, m in stock".
      const names = (b.short ?? []).map((s) => `${s.message.slice(0, s.message.lastIndexOf(': '))} (need ${s.needed}, have ${s.available})`);
      onDone({ ...b.saved, problem: names.length ? `Not enough stock for: ${names.join('; ')}.` : 'It could not be confirmed.' });
    }
  };
  return <Form onSubmit={save} className="grid gap-5">{({ busy, error }) => <>
    {lead.isRecent && <p role="status" className={`rounded-xl p-3 ${TONE.calm}`}>The customer changed this less than 3 minutes ago and may still be on checkout. Agree with them first, so they do not order twice.</p>}
    <div className="grid gap-4 sm:grid-cols-2">
      <Field name="fullName" label="Customer name" maxLength={120} defaultValue={lead.fullName ?? lead.customer?.name ?? ''} /><Field name="phone" label="Phone" inputMode="tel" defaultValue={lead.phone} />
      <Field name="district" label="District" as="select" value={districtId} onChange={(e) => { setDistrictId(e.target.value); setStationId(''); setEdited(false); }}><option value="" disabled>Choose a district</option>{tree.map((d) => <optgroup key={d.id} label={d.name}>{d.districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>)}</Field>
      <Field name="policeStationId" label="Police station" as="select" value={stationId} onChange={(e) => { setStationId(e.target.value); setEdited(false); }}><option value="" disabled>{districtId ? 'Choose a Police station' : 'Choose a district first'}</option>{districts.find((d) => d.id === districtId)?.stations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Field>
      <Field name="line1" label="Street address" maxLength={255} defaultValue={lead.line1 ?? ''} /><Field name="area" label="Area" optional maxLength={120} defaultValue={lead.area ?? ''} />
      <Field name="email" label="Email" optional type="email" defaultValue={lead.email ?? ''} /><Field name="customerNote" label="Customer note" optional maxLength={1000} defaultValue={lead.customerNote ?? ''} />
    </div>
    <section className="grid gap-3"><h3 className="font-semibold text-ink">Products</h3>
      <ol className="grid gap-3">{lines.map((l, i) => { const n = Number(l.quantity) || 0; const over = !l.gone && l.trackInventory && !l.allowBackorder && n > l.onHand; return <li key={l.id} className="grid gap-3 rounded-2xl border border-line p-3 sm:grid-cols-[minmax(0,1fr)_5.5rem_7rem_auto] sm:items-end">
        <div className="min-w-0"><p className="break-words font-semibold text-ink">{l.label}</p>{l.gone ? <p className="text-sm text-brand">No longer sold. Remove it to continue.</p> : <p className="text-sm">{[l.sku && `SKU ${l.sku}`, formatBDT(l.price), stock(l)].filter(Boolean).join(' · ')}</p>}{!l.gone && l.seen && money(l.seen) !== money(l.price) && <p className="text-sm text-warn">The customer saw {formatBDT(l.seen)}.</p>}{over && <p className="text-sm text-brand">More than the stock. It can be saved as Pending, not confirmed.</p>}</div>
        <Field prefix={`items.${i}.`} name="quantity" label="Quantity" type="number" min={1} step={1} inputMode="numeric" disabled={l.gone} value={l.quantity} onChange={(e) => setLines((x) => x.map((y) => (y.id === l.id ? { ...y, quantity: e.target.value } : y)))} />
        <p><span className="label">Line total</span><span className="block min-h-10.5 py-2 font-semibold text-ink tabular-nums">{l.gone ? '—' : formatBDT(money(l.price) * n, { isMinor: true })}</span></p>
        <button type="button" className="btn btn-outline btn-sm" aria-label={`Remove ${l.label}`} onClick={() => setLines((x) => x.filter((y) => y.id !== l.id))}>Remove</button></li>; })}</ol>
      <ProductSearch onPick={add} /></section>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field name="discount" label="Discount" optional inputMode="decimal" placeholder="0.00" value={discount} onChange={(e) => { setDiscount(e.target.value); setEdited(false); }} hint={Number(lead.discountTotal) > 0 ? `The customer saw ${formatBDT(lead.discountTotal)} off${lead.couponCode ? ` with ${lead.couponCode}` : ''}.` : undefined} />
      <Field name="deliveryCharge" label="Delivery charge" inputMode="decimal" placeholder="0.00" value={charge} onChange={(e) => { setCharge(e.target.value); setEdited(true); }} hint={!stationId ? 'Choose a Police station to fill this in.' : rate.error || (!rate.data ? 'Looking up…' : rate.data.deliveryCharge ? `The station’s charge is ${formatBDT(rate.data.deliveryCharge)}.` : 'No delivery zone covers this station. Enter the charge.')} />
    </div>
    <div className="border-t border-line pt-4">
      <p className="flex justify-between gap-3 text-ink"><span className="text-lg">Total, cash on delivery</span><b className="text-xl tabular-nums">{formatBDT(after + money(charge), { isMinor: true })}</b></p>
      <p className="mb-4 text-sm">The customer saw {formatBDT(lead.grandTotal)}{lead.packagingName ? ` with ${lead.packagingName}` : ''}{lead.paymentMethod && lead.paymentMethod !== 'cod' ? ', to pay online' : ''}. Packaging is not charged on an order staff enter.</p>
      {error}<div className="mt-3 flex flex-wrap gap-2"><button className={can(P.ORDER_CONFIRM) ? 'btn btn-outline' : 'btn'} disabled={busy} onClick={() => { confirming.current = false; }}>Create Pending order</button>{can(P.ORDER_CONFIRM) && <button className="btn" disabled={busy || confirmLocked} onClick={() => { confirming.current = true; }}>Create and confirm order</button>}</div>{can(P.ORDER_CONFIRM) && <LockNote scope="confirm" />}
    </div></>}</Form>;
}
function AcceptDialog({ lead, onClose, onDone }: { lead: Lead | null; onClose: () => void; onDone: (m: Made) => void }) {
  const d = useData<Detail>(lead ? `${base}/${lead.id}` : null); const tree = useData<LocationDivisionDTO[]>(lead ? '/locations' : null);
  return <Dialog open={!!lead} onClose={onClose} title={lead ? `Accept as order: ${who(lead)}` : ''} wide>{lead && <State {...d}>{d.data && <State {...tree}>{tree.data && <Accept key={d.data.id} lead={d.data} tree={tree.data} onDone={onDone} />}</State>}</State>}</Dialog>;
}

const OTHER = 'Other';
function DismissForm({ id, onDone }: { id: string; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  return <Form submit="Dismiss" onSubmit={async (v) => { await api(`${base}/${id}/dismiss`, 'POST', { reason: reason === OTHER ? v.reason : reason }); await onDone(); }}>
    <p>It leaves the list of customers to call. You can still accept it as an order if they call back.</p>
    <Field name={reason === OTHER ? 'choice' : 'reason'} label="Reason" as="select" value={reason} onChange={(e) => setReason(e.target.value)}><option value="" disabled>Choose a reason</option>{[...INCOMPLETE_DISMISS_REASONS, OTHER].map((r) => <option key={r}>{r}</option>)}</Field>
    {reason === OTHER && <Field name="reason" label="What is the reason?" maxLength={200} />}
  </Form>;
}

export function IncompleteOrders() {
  const { can, notify, reloadIncomplete } = useAdmin(); const s = useListState(); const allowed = [P.DROP_CALL, P.DROP_ASSIGN, P.ORDER_CREATE].some(can);
  const query = new URLSearchParams(s.query); if (!s.status) query.set('status', 'NEW');
  const r = useData<List>(allowed ? `${base}?${query}` : null); const d = r.data;
  const phones = [...new Set((d?.items ?? []).map((l) => phoneKey(l.phone)))].sort().join(','); const rated = can(P.ORDER_VIEW);
  const pathao = useData<PathaoRates>(rated && phones ? `/admin/pathao/success?phones=${phones}` : null);
  const [at, setAt] = useState<{ lead: Lead; act: Action } | null>(null); const [made, setMade] = useState<Made | null>(null);
  const reload = r.reload;
  // Customers come and go while the page is open. Nothing moves under an open dialog.
  useEffect(() => { if (!allowed || at) return; const t = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, 60_000); return () => clearInterval(t); }, [allowed, at, reload]);
  if (!allowed) return <Denied title="Incomplete orders" what="see incomplete orders" />;
  const done = async (m: string) => { setAt(null); notify(m); reloadIncomplete(); await reload(); };
  const close = () => setAt(null); const on = (a: Action) => (at?.act === a ? at.lead : null);
  const calling = on('call'); const dismissing = on('dismiss'); const assigning = on('assign'); const mine = !!s.get('mine');
  return <><Head title="Incomplete orders" />
    {made && <div role="status" className={`panel mb-4 flex flex-wrap items-center justify-between gap-3 border ${made.problem ? 'border-brand' : 'border-line'}`}><p className="text-ink">{made.problem ? `${made.orderNumber} is saved as Pending. ${made.problem}` : `${made.orderNumber} is created.`} <A href={`/orders/${made.id}`}>Open the order</A></p><button type="button" className="btn btn-outline btn-sm" onClick={() => setMade(null)}>Hide</button></div>}
    {d && <Stats s={d.summary} />}
    <StatusTabs first="NEW" counts={d ? { NEW: d.summary.newCount, CONTACTED: d.summary.contactedCount, CONVERTED: d.summary.convertedCount + d.summary.selfCompletedCount, DISMISSED: d.summary.dismissedCount + d.summary.duplicateCount } : undefined} tabs={[['NEW', 'New'], ['CONTACTED', 'Contacted'], ['CONVERTED', 'Converted'], ['DISMISSED', 'Dismissed'], ['ALL', 'All']]} />
    <form role="search" className="filterbar" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set(Object.fromEntries(['q', 'from', 'to'].map((k) => [k, String(f.get(k) ?? '').trim()]))); }}>
      <Find name="q" value={s.q} placeholder="Name or phone" />
      <Pick id="lead-caller" label="Caller" on={mine || !!s.get('callerId')}><select id="lead-caller" value={mine ? 'mine' : s.get('callerId')} onChange={(e) => s.set(e.target.value === 'mine' ? { mine: '1', callerId: '' } : { mine: '', callerId: e.target.value })}><option value="">All</option>{can(P.DROP_CALL) && <option value="mine">Assigned to me</option>}{d?.callers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Pick>
      <Range label="Last activity" on={!!(s.get('from') || s.get('to'))}><SyncInput name="from" type="date" aria-label="Last activity from" value={s.get('from')} /><SyncInput name="to" type="date" aria-label="Last activity to" value={s.get('to')} /></Range>
      <button className="btn btn-outline">Search</button></form>
    <State {...r}>{d && <>{d.items.length ? <ul className="grid gap-3">{d.items.map((l) => <LeadCard key={l.id} l={l} pathao={rated ? pathao : null} act={(act) => setAt({ lead: l, act })} />)}</ul> : <Empty>No incomplete orders here. When a customer enters their phone number at checkout and leaves, they show up on this page.</Empty>}<Pager {...d} /></>}</State>
    <Dialog open={!!calling} onClose={close} title={calling ? `Call with ${who(calling)}` : ''}>{calling && d && <Form submit="Save call" onSubmit={async (_v, f) => { await api(`${base}/${calling.id}/call`, 'POST', callForm(f)); await done('Call saved'); }}><CallFields outcomes={d.outcomes} /></Form>}</Dialog>
    <Dialog open={!!dismissing} onClose={close} title={dismissing ? `Dismiss ${who(dismissing)}` : ''}>{dismissing && <DismissForm id={dismissing.id} onDone={() => done('Dismissed')} />}</Dialog>
    <Dialog open={!!assigning} onClose={close} title={assigning ? `Caller for ${who(assigning)}` : ''}>{assigning && d && <Form submit="Assign" onSubmit={async (v) => { await api(`${base}/${assigning.id}/assign`, 'POST', { callerId: v.callerId }); await done('Caller assigned'); }}><Field name="callerId" label="Caller" as="select" defaultValue={assigning.callerId ?? ''} hint={d.callers.length ? undefined : 'No staff can make Drop calls yet. Give a Role the Drop calls permission first.'}><option value="" disabled>Choose a caller</option>{d.callers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Field></Form>}</Dialog>
    <AcceptDialog lead={on('accept')} onClose={close} onDone={(m) => { setMade(m); void done(m.problem ? `${m.orderNumber} saved as Pending` : `${m.orderNumber} created`); }} />
  </>;
}
