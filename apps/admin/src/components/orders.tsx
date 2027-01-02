'use client';
import { InvoiceDoc } from '@roopelle/shared/document';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import { isUnpaidOnline, needsConfirmPermission, ORDER_STATUSES, ORDER_TRANSITIONS, PAYMENT_STATUSES, PERMISSIONS as P, type CustomDeliveryStatus, type OrderStatus } from '@roopelle/shared/enums';
import type { CustomDeliveryManDTO, LocationDivisionDTO, PartnerRefDTO, StationPartnerDTO, OrderMoneyDTO, OrderRefusedDTO, OutcomeLineDTO, Paginated } from '@roopelle/shared';
import { Check, ChevronDown, CircleAlert, Download, ExternalLink, Eye, History, MapPin, MessageCircle, Minus, Phone, Printer, Receipt, RefreshCw, SlidersHorizontal, StickyNote, TrendingDown, TrendingUp, TriangleAlert, Wallet } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import QRCode from 'qrcode';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, RequestError } from '@/lib/client';
import { OrderMoney } from './advances';
import { CUTOFF_FILTER, CutoffBanner, CycleTag, LockNote, useCutoffLock } from './cutoff';
import { DELIVERY_STATUS_LABEL, deliveryStatusTone, OrderDeliveryManSection, PathaoTag } from './order-delivery-man';
import { pathaoLabel } from './pathao-timeline';
import { docImage, docLogo, PrintButton, useDocStore } from './document';
import { Field, Form } from './form';
import { count, List, PageHead, plural, shortDay, Tag, taka } from './kit';
import { OrderReturns } from './returns';
import { Avatar, useAdmin } from './shell';
import { A, Act, Badge, date, day, Dialog, Drawer, Find, Head, label, Pager, Pick, Range, RowsPerPage, State, SyncInput, Table, TONE, toneOf, useData, useListState, type Tone } from './ui';

interface Success { total: number; delivered: number; rate: number; last: boolean[]; trend: 'up' | 'down' | 'same' }
interface Row { id: string; orderNumber: string; email: string | null; phone: string; status: OrderStatus; paymentStatus: string; paymentMethod: string; grandTotal: string; placedAt: string; customerNote: string | null; source: string }
interface ListRow extends Row { deliveryDate: string | null; shippingTotal: string; customerName: string; courier: string | null; trackingNumber: string | null; customDeliveryManName: string | null; customDeliveryManPhone: string | null; customDeliveryStatus: CustomDeliveryStatus | null; consignment: Pick<Consignment, 'state' | 'pathaoStatus' | 'trackingUrl'> | null; success: Success | null; _count: { items: number } }
interface OrderList extends Paginated<ListRow> { pageTotals: { grandTotal: string; shippingTotal: string }; counts: Record<'all' | 'awaiting' | OrderStatus, number> }
interface Consignment { state: 'STARTED' | 'BOOKED' | 'FAILED' | 'TIMED_OUT'; consignmentId: string | null; trackingUrl: string | null; pathaoStatus: string | null; failureReason: string | null; needsStaffCheck: boolean; staffCheckNote: string | null; deliveryFee: string | null; collectedAmount: string | null; bookedAt: string | null }
interface Full extends Row { /** What the gateway reported; null for cash on delivery. */ onlinePayment: { transactionId: string | null; cardType: string | null; payerPhone?: string | null } | null; packingPartner: PartnerRefDTO | null; deliveryMan: CustomDeliveryManDTO | null; hasOpenHandover: boolean; cashCollected: string | null; subtotal: string; discountTotal: string; autoDiscountName: string | null; autoDiscountTotal: string | null; shippingTotal: string; packagingName: string | null; packagingTotal: string; couponCode: string | null; shippingMethodName: string; items: { id: string; productId: string | null; productName: string; variantName: string | null; sku: string | null; imageUrl: string | null; unitPrice: string; quantity: number; keptQuantity: number | null; lineTotal: string }[]; addresses: { id: string; type: string; fullName: string; phone: string; line1: string; line2: string | null; policeStationId: string | null; area: string | null; city: string | null; district: string; postcode: string | null; policeStation: { name: string; pathaoCityId: number | null; pathaoZoneId: number | null } | null }[]; statusHistory: { id: string; toStatus: string; note: string | null; createdAt: string }[]; notes: { id: string; body: string; createdAt: string }[]; shipments: { id: string; carrier: string; trackingNumber: string | null; trackingUrl: string | null; createdAt: string }[]; invoiceNumber: number | null; deliveryDate: string | null; confirmedAt: string | null; outcomeTotal: string | null; rejectReason: string | null; createdBy: { name: string } | null; targetCredit: { name: string } | null; logs: Log[]; smsLogs: { id: string; purpose: string; result: string; error: string | null; createdAt: string }[]; customer: Customer | null; consignment: Consignment | null; money: OrderMoneyDTO }
interface Log { id: string; field: string; itemId: string | null; fromValue: string | null; toValue: string | null; note: string | null; createdAt: string; actor: { name: string } | null }
interface Customer { ordersCount: number; deliveredCount: number; returnedCount: number; rejectedCount: number; tag: string; successRate: number | null; risky: boolean; riskyRate: number }
interface HistoryData { name: string; phone: string; total: number; delivered: number; returned: number; cancelled: number; success: Success | null; couriers: { courier: string; total: number; delivered: number; returned: number; cancelled: number }[]; recent: { id: string; orderNumber: string; status: string; total: string; placedAt: string; first: string; more: number; image: string | null }[] }

const PAY: Record<string, string> = { cod: 'Cash on delivery', paystation: 'PayStation', sslcommerz: 'SSL Commerz' };
const whatsapp = (phone: string, order: string) => `https://wa.me/88${phone.replace(/\D/g, '').replace(/^88/, '')}?text=${encodeURIComponent(`Hello, this is Roopelle about your order ${order}.`)}`;
/** Confirm, reject, custody and delivery outcomes each have their own workflows. `packing` is false while the daily cutoff locks it. */
const nextOf = (o: Pick<Row, 'status'>, canCancel: boolean, packing: boolean) => ORDER_TRANSITIONS[o.status].filter((status) => (status === 'PACKED' && packing) || (status === 'CANCELLED' && canCancel));
function StatusBadge({ o }: { o: Pick<Row, 'status' | 'paymentMethod' | 'paymentStatus'> }) { return isUnpaidOnline(o) ? <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold whitespace-nowrap ${TONE.warn}`}>Awaiting payment</span> : <Badge value={o.status} />; }
const level = (rate: number): [string, Tone, string] => (rate >= 80 ? ['High', 'ok', 'bg-c4'] : rate >= 50 ? ['Mid', 'warn', 'bg-c3'] : ['Risk', 'bad', 'bg-c1']);
/** Delivered (including partial) out of deliveries and returns for this customer. */
function Rate({ s, wide }: { s: Success | null; wide?: boolean }) {
  if (!s) return null;
  const [word, tone, bar] = level(s.rate); const T = s.trend === 'up' ? TrendingUp : s.trend === 'down' ? TrendingDown : Minus;
  return <div className={wide ? '' : 'w-32'}><p className="flex items-center justify-between text-sm"><span className={`rounded-full px-2 font-semibold ${TONE[tone]}`}>{s.rate}% {word}</span><span className="flex items-center gap-1" title={s.trend === 'same' ? 'Steady' : s.trend === 'up' ? 'Recent orders better than overall' : 'Recent orders worse than overall'}><T size={14} aria-hidden /><span className="sr-only">Trend {s.trend === 'same' ? 'steady' : s.trend}</span></span></p><span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-page"><span className={`block h-full origin-left animate-grow rounded-full ${bar}`} style={{ width: `${s.rate}%` }} /></span><p className="mt-1.5 flex items-center gap-1 text-xs">Last {s.last.length}<span role="img" aria-label={`${s.last.filter(Boolean).length} of the last ${s.last.length} delivered`} className="flex gap-1">{s.last.map((ok, i) => <i key={i} className={`size-2 rounded-full ${ok ? 'bg-c4' : 'bg-c1'}`} />)}</span><span className="ml-auto">{s.delivered}/{s.total}</span></p></div>;
}
export interface PathaoRates { available: boolean; rates: Record<string, { total: number; delivered: number; rating: string | null; rate: number | null } | null> }
/** Pathao's verdict on the customer, e.g. `excellent_customer` → "Excellent customer"; the colour follows the word, and an unknown word stays neutral. */
const ratingTone = (r: string): Tone => (/fraud|fake|risk|bad|poor/.test(r) ? 'bad' : /moderate|average|fair/.test(r) ? 'warn' : /excellent|good|great/.test(r) ? 'ok' : /new/.test(r) ? 'info' : 'muted');
const ratingLabel = (r: string) => { const t = r.replace(/[_-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
export const phoneKey = (phone: string) => phone.replace(/\D/g, '').replace(/^88(?=01)/, '');
/** Pathao's own record of this phone across every merchant, under the store's rate. Nothing when Pathao is not set up. */
export function PathaoRate({ phone, rates }: { phone: string; rates: { data: PathaoRates | null; error: string } }) {
  if (rates.error || (rates.data && !rates.data.available)) return null;
  const p = rates.data?.rates[phoneKey(phone)];
  const body = !rates.data ? <span className="text-body">Checking…</span> : p === undefined ? null : p === null ? <span className="text-body">Couldn’t check</span> : p.rate === null ? <span className="text-body">No parcels yet</span>
    : <><span className={`rounded-full px-2 font-semibold ${TONE[level(p.rate)[1]]}`}>{p.rate}%</span><span className="ml-auto tabular-nums">{p.delivered}/{p.total}</span></>;
  if (!body) return null;
  return <><p className="mt-1.5 flex w-32 items-center gap-1.5 text-xs" title="Delivered out of all finished Pathao parcels for this phone, across every merchant"><span className="font-semibold text-ink">Pathao</span>{body}</p>
    {p?.rating && <span className={`mt-1 inline-block max-w-32 truncate rounded-full px-2 text-xs font-semibold ${TONE[ratingTone(p.rating)]}`} title={`Pathao’s rating: ${ratingLabel(p.rating)}`}>{ratingLabel(p.rating)}</span>}</>;
}
/** The order page's Delivery success rate: Pathao's live record for the phone, with the store's own record when Pathao is not set up or cannot answer. */
function PathaoSuccess({ phone, rates, own }: { phone: string; rates: { data: PathaoRates | null; error: string }; own: { data: HistoryData | null; error: string } }) {
  const ownRate = own.data ? <Rate s={own.data.success} wide /> : <p className="text-sm" role={own.error ? 'alert' : undefined}>{own.error || 'Loading…'}</p>;
  if (!rates.data && !rates.error) return <p className="text-sm">Checking Pathao…</p>;
  if (rates.error || !rates.data?.available) return ownRate;
  const p = rates.data.rates[phoneKey(phone)];
  if (!p) return <><p className="mb-2 text-sm" role="status">Couldn’t reach Pathao right now. This store’s own record:</p>{ownRate}</>;
  const rating = p.rating && <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE[ratingTone(p.rating)]}`}>{ratingLabel(p.rating)}</span>;
  if (p.rate === null) return <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm">No finished Pathao parcels for this phone yet.</p>{rating}</div>;
  const [word, tone, bar] = level(p.rate);
  return <div><p className="flex items-center justify-between gap-2"><span className={`rounded-full px-2.5 font-semibold ${TONE[tone]}`}>{p.rate}% {word}</span>{rating}</p>
    <span className="mt-2 block h-2 overflow-hidden rounded-full bg-page"><span className={`block h-full origin-left animate-grow rounded-full ${bar}`} style={{ width: `${p.rate}%` }} /></span>
    <dl className="mt-3 grid grid-cols-3 gap-2 text-center">{([['Total', p.total], ['Delivered', p.delivered], ['Not delivered', p.total - p.delivered]] as const).map(([k, v]) => <div key={k} className="rounded-xl bg-tint p-2"><dt className="text-xs">{k}</dt><dd className="font-semibold text-ink tabular-nums">{v}</dd></div>)}</dl>
    <p className="mt-2 text-xs">Pathao parcels to this phone across every merchant.</p></div>;
}
/** Every status change is chosen and confirmed, so a slip of the mouse or keyboard never cancels an order. */
function StatusDialog({ order: o, first, onClose, onDone }: { order: Row | null; first?: OrderStatus; onClose: () => void; onDone: () => Promise<void> }) {
  const { notify, can } = useAdmin(); const packing = !useCutoffLock().locked('packing'); const next = o ? nextOf(o, can(P.ORDER_CANCEL), packing) : []; const [pick, setPick] = useState<OrderStatus | ''>(''); const to = (pick && next.includes(pick) ? pick : first && next.includes(first) ? first : next[0]) as OrderStatus | undefined; useEffect(() => setPick(''), [o, first]);
  const cancelling = !!o && to === 'CANCELLED'; const rs = useData<{ reasons: string[] }>(cancelling ? '/admin/orders/cancel-reasons' : null); const reasons = rs.data?.reasons ?? [];
  return <Dialog open={!!o} onClose={onClose} title={o ? `${cancelling ? 'Cancel' : 'Change status of'} ${o.orderNumber}` : ''}>{o && to && <Form submit={cancelling ? 'Cancel order' : `Mark ${label(to).toLowerCase()}`} onSubmit={async (v) => { if (cancelling) await api(`/admin/orders/${o.id}/cancel`, 'POST', { reason: v.reason, note: v.note }); else await api(`/admin/orders/${o.id}/status`, 'PATCH', { status: to, note: v.note, notifyCustomer: v.notify === 'on' }); onClose(); notify(cancelling ? `${o.orderNumber} cancelled` : 'Order updated'); await onDone(); }}><p>Now: <StatusBadge o={o} /></p>{o.status === 'CONFIRMED' && <LockNote scope="packing" />}<Field name="to" label="New status" as="select" value={to} onChange={(e) => setPick((e.target as unknown as HTMLSelectElement).value as OrderStatus)}>{next.map((x) => <option key={x} value={x}>{x === 'CANCELLED' ? 'Cancelled (needs a reason)' : label(x)}</option>)}</Field>{cancelling && <><Field name="reason" label="Reason" as="select" defaultValue=""><option value="" disabled>Choose a reason</option>{reasons.map((x) => <option key={x} value={x}>{x}</option>)}</Field><p>{rs.data && !reasons.length ? 'No cancel reasons are set yet. Add them under Setup, Store. ' : ''}Every item goes back to the batch it was taken from. This cannot be undone.{o.email ? ' The customer is emailed.' : ` This customer gave no email, so no message is sent. Call ${o.phone}.`}</p></>}<Field name="note" label="Note" as="textarea" optional />{!cancelling && (o.email ? <label className="flex min-h-10 items-center gap-3"><input type="checkbox" name="notify" className="check" defaultChecked />Email the customer</label> : <p>This customer gave no email, so no message is sent. Call {o.phone}.</p>)}</Form>}</Dialog>;
}
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const amount = (n: string | undefined, was: string) => (n !== undefined && Number(n) !== Number(was) ? n : undefined);
const validAmount = /^\d{1,10}(\.\d{1,2})?$/;
/** Confirm takes the stock, so every line must be in stock; short lines come back as errors under their quantity. */
function ConfirmDialog({ order: o, onClose, onDone }: { order: Full | null; onClose: () => void; onDone: () => Promise<void> }) {
  return <Dialog wide open={!!o} onClose={onClose} title={o ? `Confirm ${o.orderNumber}` : ''}>{o && <ConfirmForm key={o.id} order={o} onClose={onClose} onDone={onDone} />}</Dialog>;
}
interface ConfirmDelivery { zoneName: string; deliveryCharge: string; suggestedPartner: StationPartnerDTO | null; partners: PartnerRefDTO[] }
function ConfirmForm({ order: o, onClose, onDone }: { order: Full; onClose: () => void; onDone: () => Promise<void> }) {
  const { notify } = useAdmin(); const locked = useCutoffLock().locked('confirm');
  const a = o.addresses.find((x) => x.type === 'SHIPPING');
  const tree = useData<LocationDivisionDTO[]>('/locations');
  const divisions = tree.data ?? [];
  const [location, setLocation] = useState<{ divisionId: string; districtId: string; policeStationId: string } | null>(null);
  const division = location ? divisions.find((v) => v.id === location.divisionId) : divisions.find((v) => v.districts.some((d) => d.stations.some((s) => s.id === a?.policeStationId)));
  const district = division?.districts.find((d) => location ? d.id === location.districtId : d.stations.some((s) => s.id === a?.policeStationId));
  const divisionId = division?.id ?? ''; const districtId = district?.id ?? ''; const policeStationId = location?.policeStationId ?? (district ? a?.policeStationId ?? '' : '');
  const [addressEdited, setAddressEdited] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [discount, setDiscount] = useState(o.discountTotal);
  const subtotal = o.items.reduce((sum, i) => {
    const qty = Number(quantities[i.id] ?? i.quantity);
    return sum + (qty === i.quantity ? toMinor(i.lineTotal) : qty * toMinor(i.unitPrice));
  }, 0);
  const net = subtotal - (validAmount.test(discount) ? toMinor(discount) : NaN);
  const reprice = addressEdited || net !== toMinor(o.subtotal) - toMinor(o.discountTotal);
  const query = policeStationId && Number.isSafeInteger(net) && net >= 0 ? new URLSearchParams({ divisionId, districtId, policeStationId, subtotal: fromMinor(net) }) : null;
  const preview = useData<ConfirmDelivery>(query ? `/admin/orders/${o.id}/confirm-delivery?${query}` : null);
  const quote = preview.data; const suggested = quote?.suggestedPartner;
  const [partner, setPartner] = useState('');
  const [charge, setCharge] = useState('');
  const automatic = reprice && quote ? quote.deliveryCharge : o.shippingTotal;
  const validCharge = !charge || validAmount.test(charge);
  const ready = (!a || !!tree.data) && ((!a?.policeStationId && !addressEdited) || !!quote) && Number.isSafeInteger(net) && net >= 0 && validCharge;
  return <Form onSubmit={async (v) => {
    if (!ready) return;
    const items = o.items.filter((i) => Number(v[`items.${i.id}`]) !== i.quantity).map((i) => ({ itemId: i.id, quantity: Number(v[`items.${i.id}`]) }));
    const shippingAddress = addressEdited ? {
      divisionId, districtId, policeStationId, fullName: v['shippingAddress.fullName'], phone: v['shippingAddress.phone'], line1: v['shippingAddress.line1'],
      line2: v['shippingAddress.line2'] ?? '', area: v['shippingAddress.area'] ?? '', city: v['shippingAddress.city'] ?? '', postcode: v['shippingAddress.postcode'] ?? '',
    } : undefined;
    await api(`/admin/orders/${o.id}/confirm`, 'POST', { items: items.length ? items : undefined, discount: amount(v.discount, o.discountTotal), shippingAddress, packingPartnerId: v.packingPartnerId, deliveryCharge: v.deliveryCharge, deliveryDate: v.deliveryDate, note: v.note });
    onClose(); notify(`${o.orderNumber} confirmed`); await onDone();
  }}>{({ busy, error }) => <>
    <p>Stock is taken from the batches that expire first. Every change below is saved in the Order log. Confirm stops if any line is short.</p>
    <div className="grid gap-4 sm:grid-cols-2">{o.items.map((i) => <Field key={i.id} name={`items.${i.id}`} label={`${i.productName}${i.variantName ? ` (${i.variantName})` : ''}`} type="number" min={1} step={1} inputMode="numeric" value={quantities[i.id] ?? i.quantity} max={100000} onChange={(e) => setQuantities({ ...quantities, [i.id]: e.target.value })} hint={`Ordered ${i.quantity} at ${formatBDT(i.unitPrice)}`} />)}</div>
    <div className="grid gap-4 sm:grid-cols-2"><Field name="discount" label="Discount, ৳" type="number" min={0} step="0.01" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /><Field name="deliveryDate" label="Delivery date" type="date" defaultValue={tomorrow()} /></div>
    {!validAmount.test(discount) && <p role="alert">Enter a discount with up to 10 digits and 2 decimal places.</p>}
    {net < 0 && <p role="alert">The discount cannot be more than the items total.</p>}
    {a && <fieldset className="grid min-w-0 gap-3 border-t border-line pt-3" onChange={() => setAddressEdited(true)}>
      <legend className="pr-2 font-semibold text-ink">Shipping address for this order</legend>
      <div className="grid gap-3 sm:grid-cols-2"><Field prefix="shippingAddress." name="fullName" label="Recipient" defaultValue={a.fullName} /><Field prefix="shippingAddress." name="phone" label="Recipient phone" type="tel" defaultValue={a.phone} /></div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field prefix="shippingAddress." name="divisionId" label="Division" as="select" value={divisionId} optional={!addressEdited && !a.policeStationId} onChange={(e) => setLocation({ divisionId: e.target.value, districtId: '', policeStationId: '' })}><option value="">Choose division</option>{divisions.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</Field>
        <Field prefix="shippingAddress." name="districtId" label="District" as="select" value={districtId} optional={!addressEdited && !a.policeStationId} onChange={(e) => setLocation({ divisionId, districtId: e.target.value, policeStationId: '' })}><option value="">Choose district</option>{division?.districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Field>
        <Field prefix="shippingAddress." name="policeStationId" label="Police station" as="select" value={policeStationId} optional={!addressEdited && !a.policeStationId} onChange={(e) => setLocation({ divisionId, districtId, policeStationId: e.target.value })}><option value="">Choose station</option>{district?.stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Field>
      </div>
      {tree.error && <p role="alert">{tree.error}</p>}
      {tree.data && !policeStationId && <p>Current address: {place(a)}. Choose an active station to update delivery.</p>}
      <div className="grid gap-3 sm:grid-cols-2"><Field prefix="shippingAddress." name="line1" label="Address" defaultValue={a.line1} /><Field prefix="shippingAddress." name="line2" label="Address line 2" optional defaultValue={a.line2 ?? ''} /></div>
      <div className="grid gap-3 sm:grid-cols-3">{(['area', 'city', 'postcode'] as const).map((k) => <Field key={k} prefix="shippingAddress." name={k} label={label(k)} optional defaultValue={a[k] ?? ''} />)}</div>
    </fieldset>}
    <div className="rounded-xl bg-tint p-3" aria-live="polite">
      {preview.error ? <p role="alert">{preview.error}</p> : query && !quote ? <p>Checking delivery…</p> : <>
        {quote && <p>{quote.zoneName}: {formatBDT(quote.deliveryCharge)} · Suggested partner: {suggested ? `${suggested.partner.name} (${suggested.source})` : 'None'}</p>}
        {validCharge ? <p className="font-semibold text-ink">Delivery charge: {formatBDT(charge || automatic)}</p> : <p role="alert">Enter a charge with up to 10 digits and 2 decimal places.</p>}
      </>}
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field name="deliveryCharge" label="Override delivery charge, ৳" optional type="number" min={0} step="0.01" inputMode="decimal" placeholder={automatic} value={charge} onChange={(e) => setCharge(e.target.value)} />
      {quote && <Field name="packingPartnerId" label="Packing partner override" as="select" optional value={partner} onChange={(e) => setPartner(e.target.value)} hint="For packing and labels only. Handover or Pathao assigns custody."><option value="">Use station or zone default</option>{quote.partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Field>}
    </div>
    <Field name="note" label="Note" as="textarea" optional />
    {error}<LockNote scope="confirm" /><button className="btn" disabled={busy || !ready || locked}>Confirm order</button>
  </>}</Form>;
}
function RejectDialog({ order: o, onClose, onDone }: { order: Row | null; onClose: () => void; onDone: () => Promise<void> }) {
  const { notify } = useAdmin(); const r = useData<{ reasons: string[] }>(o ? '/admin/orders/reject-reasons' : null); const reasons = r.data?.reasons ?? [];
  return <Dialog open={!!o} onClose={onClose} title={o ? `Reject ${o.orderNumber}` : ''}>{o && <State {...r}>{r.data && (reasons.length ? <Form submit="Reject order" onSubmit={async (v) => { await api(`/admin/orders/${o.id}/reject`, 'POST', { reason: v.reason, note: v.note }); onClose(); notify(`${o.orderNumber} rejected`); await onDone(); }}>
    <Field name="reason" label="Reason" as="select" defaultValue=""><option value="" disabled>Choose a reason</option>{reasons.map((x) => <option key={x} value={x}>{x}</option>)}</Field>
    <Field name="note" label="Note" as="textarea" optional />
    <p>This records a rejection, not a cancellation or a delivery refusal.{o.email ? ' The customer is emailed.' : ''}</p>
  </Form> : <p>No reject reasons are set yet. Add them under Setup, Store.</p>)}</State>}</Dialog>;
}
const LOG_NAME: Record<string, string> = { shippingAddress: 'Shipping address', policeStationId: 'Police station ID', shippingMethodName: 'Delivery zone', packingPartnerId: 'Packing partner ID', deliveryMan: 'Delivery man', deliveryStatus: 'Delivery status', advance: 'Advance', cashCollected: 'Cash collected', discount: 'Discount', deliveryCharge: 'Delivery charge', deliveryDate: 'Delivery date', handover: 'Handover', keptQuantity: 'Quantity kept', pathao: 'Pathao', paymentStatus: 'Payment status', print: 'Print', quantity: 'Quantity', refund: 'Refund', status: 'Status' };
const logValue = (l: Log, v: string | null) => (v === null ? '—' : l.field === 'status' || l.field === 'advance' || l.field === 'deliveryStatus' || l.field === 'paymentStatus' ? label(v) : l.field === 'discount' || l.field === 'deliveryCharge' || l.field === 'cashCollected' || l.field === 'refund' ? formatBDT(v) : v);
function HistoryDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const r = useData<HistoryData>(id ? `/admin/orders/${id}/customer` : null); const h = r.data;
  return <Drawer open={!!id} onClose={onClose} title={h?.name || 'Customer history'} subtitle="Customer history and courier performance"><State {...r}>{h && <div className="stagger grid grid-cols-1 gap-5">
    <section><h3 className="mb-2 font-semibold">Courier success</h3>{h.couriers.length ? <div className="overflow-x-auto rounded-2xl border border-line" tabIndex={0} role="region" aria-label="Courier success"><table className="tbl text-sm"><thead><tr>{['Courier', 'Total', 'Delivered', 'Returned', 'Rate'].map((x) => <th key={x} scope="col">{x}</th>)}</tr></thead><tbody>{h.couriers.map((c) => { const done = c.delivered + c.returned; return <tr key={c.courier}><td className="font-semibold text-ink">{c.courier}</td><td>{c.total}</td><td>{c.delivered}</td><td>{c.returned}</td><td>{done ? `${Math.round((c.delivered / done) * 100)}%` : ''}</td></tr>; })}</tbody></table></div> : <p>No order of this customer has a courier yet.</p>}</section>
    <dl className="grid grid-cols-3 gap-3">{([['Orders', h.total, 'bg-tint text-ink'], ['Delivered', h.delivered, TONE.ok], ['Returned', h.returned, TONE.bad]] as const).map(([l, v, c]) => <div key={l} className={`rounded-2xl p-3 text-center ${c}`}><dt className="text-sm">{l}</dt><dd className="text-2xl font-semibold tabular-nums">{v}</dd></div>)}</dl>
    <section className="rounded-2xl bg-tint p-4"><h3 className="mb-2 font-semibold">Overall success</h3><Rate s={h.success} wide /><p className="mt-2 text-xs">Delivered (including partial) out of delivered plus returned. Rejections and cancellations do not count.</p></section>
    <section><h3 className="mb-2 font-semibold">Last {h.recent.length} {h.recent.length === 1 ? 'order' : 'orders'}</h3><ul className="grid grid-cols-1 gap-2">{h.recent.map((x) => <li key={x.id}><Link href={`/orders/${x.id}`} onClick={onClose} className="flex items-center gap-3 rounded-2xl p-2 transition-colors hover:bg-tint"><span className="relative size-12 shrink-0 overflow-hidden rounded-xl bg-page">{x.image && <Image src={x.image} alt="" fill sizes="48px" className="object-contain" />}</span><span className="min-w-0 flex-1"><span className="block font-semibold text-ink">{x.orderNumber}</span><span className="block truncate text-sm">{x.first}{x.more > 0 && ` and ${x.more} more`}</span></span><span className="text-right text-sm"><span className="block">{day(x.placedAt)}</span><b className="text-ink tabular-nums">{formatBDT(x.total)}</b><span className="block">{label(x.status)}</span></span></Link></li>)}</ul></section></div>}</State></Drawer>;
}
function OrderCustomerFilter({ id, onChange }: { id: string; onChange: (id: string) => void }) {
  const [term, setTerm] = useState(''); const [ask, setAsk] = useState('');
  useEffect(() => { const t = setTimeout(() => setAsk(term.trim()), 250); return () => clearTimeout(t); }, [term]);
  const options = useData<{ id: string; name: string; phone: string | null }[]>(`/admin/orders/customer-options?${id ? 'id=' + encodeURIComponent(id) : 'q=' + encodeURIComponent(ask)}`);
  return <>
    <div className="fpick" data-on={id ? 'true' : undefined}>
      <label htmlFor="order-customer">Customer</label>
      {!id && <input className="w-32 border-r! border-line!" aria-label="Find customer by name or phone" placeholder="Name or phone" maxLength={120} value={term} onChange={(e) => setTerm(e.target.value)} />}
      <select id="order-customer" className="max-w-56!" value={id} onChange={(e) => onChange(e.target.value)}>
        <option value="">All customers</option>
        {id && !options.data?.length && <option value={id}>{options.data ? 'Unknown customer' : 'Selected customer'}</option>}
        {options.data?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.phone ? ' · ' + c.phone : ''}</option>)}
      </select>
    </div>
    {options.error && <p role="alert" className="text-sm">{options.error}</p>}
    {!id && ask && !options.data?.length && options.data && <p role="status" className="text-sm">No matching customers.</p>}
  </>;
}

/** What a row's status menu offers: only steps the person may take now. Confirming and rejecting wait until an online order is paid. */
function rowSteps(o: ListRow, may: { confirmer: boolean; edit: boolean; cancel: boolean; packing: boolean }): OrderStatus[] {
  if (o.status === 'PENDING') return may.confirmer && !isUnpaidOnline(o) ? ['CONFIRMED', 'REJECTED'] : [];
  return may.edit ? nextOf(o, may.cancel, may.packing) : [];
}
const STEP: Partial<Record<OrderStatus, string>> = { CONFIRMED: 'Confirm order', REJECTED: 'Reject order', PACKED: 'Mark as packed', CANCELLED: 'Cancel order' };
/** The status, and a menu of next steps when there are any. The menu floats over the page, so the table never clips it. */
function StatusMenu({ o, steps, onPick }: { o: ListRow; steps: OrderStatus[]; onPick: (to: OrderStatus) => void }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null); const box = useRef<HTMLDivElement>(null); const btn = useRef<HTMLButtonElement>(null); const id = useId(); const wait = isUnpaidOnline(o); const tone = wait ? 'warn' : toneOf(o.status); const text = wait ? 'Awaiting payment' : label(o.status);
  useEffect(() => { if (!at) return; box.current?.querySelector('button')?.focus(); const off = (e: Event) => { if (!box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setAt(null); }; const shut = () => setAt(null); document.addEventListener('pointerdown', off); window.addEventListener('scroll', shut, true); window.addEventListener('resize', shut); return () => { document.removeEventListener('pointerdown', off); window.removeEventListener('scroll', shut, true); window.removeEventListener('resize', shut); }; }, [at]);
  if (!steps.length) return <Tag tone={tone}>{text}</Tag>;
  const toggle = () => { const b = btn.current!.getBoundingClientRect(); const high = steps.length * 40 + 16; setAt(at ? null : { left: b.left, top: b.bottom + 6 + high > window.innerHeight ? b.top - 6 - high : b.bottom + 6 }); };
  return <><button ref={btn} type="button" aria-label={`${text}, change the status of ${o.orderNumber}`} aria-expanded={!!at} aria-controls={at ? id : undefined} onClick={toggle} className={`inline-flex h-7 items-center gap-2 rounded-full pr-2.5 pl-3 text-xs font-medium whitespace-nowrap transition-shadow hover:shadow-[0_0_0_2px_rgb(42_7_18/.08)] ${TONE[tone]}`}>{text}<ChevronDown size={14} aria-hidden /></button>
    {at && createPortal(<div ref={box} id={id} style={at} onKeyDown={(e) => { if (e.key === 'Escape') { setAt(null); btn.current?.focus(); } }} onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setAt(null); }} className="fixed z-40 w-44 animate-pop rounded-2xl border border-line bg-white p-2 shadow-xl">{steps.map((x) => <button key={x} type="button" onClick={() => { setAt(null); btn.current?.focus(); onPick(x); }} className={`flex min-h-10 w-full items-center rounded-xl px-3 text-left text-sm font-medium hover:bg-tint ${x === 'CANCELLED' || x === 'REJECTED' ? 'text-brand-dark' : 'text-ink'}`}>{STEP[x] ?? label(x)}</button>)}</div>, document.body)}</>;
}
/** Who brings the order, where it is, and the delivery date while it is still on its way. */
function DeliveryCell({ o }: { o: ListRow }) {
  const who = o.courier ?? o.customDeliveryManName; const parcel = o.consignment?.state === 'BOOKED' ? o.consignment : null; const over = o.status !== 'CANCELLED' && ORDER_TRANSITIONS[o.status].length === 0;
  const now = parcel ? (parcel.pathaoStatus ? pathaoLabel(parcel.pathaoStatus) : 'Booked') : o.customDeliveryStatus ? DELIVERY_STATUS_LABEL[o.customDeliveryStatus] : ''; const bad = parcel ? /fail|cancel|return/i.test(now) : !!o.customDeliveryStatus && deliveryStatusTone(o.customDeliveryStatus) === 'bad';
  const late = !!o.deliveryDate && o.deliveryDate.slice(0, 10) < new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' }); const due = !over && o.deliveryDate ? `${late && (!who || o.status === 'CANCELLED') ? 'was due' : 'due'} ${shortDay(o.deliveryDate)}` : ''; const line = [o.courier && o.customDeliveryManName, now, due].filter(Boolean).join(', ');
  return <><span className={`flex items-center gap-2 ${who ? 'font-medium text-ink' : ''}`}><span className="break-words">{who ?? 'Unassigned'}</span>{parcel?.trackingUrl && <a href={parcel.trackingUrl} target="_blank" rel="noopener noreferrer" title="Open Pathao tracking" className="shrink-0 text-body hover:text-brand"><ExternalLink size={14} aria-hidden /><span className="sr-only">Track {o.orderNumber}, opens in a new tab</span></a>}</span>{line && <span className={`lst-sub ${bad ? 'text-brand-dark' : ''}`}>{line.charAt(0).toUpperCase() + line.slice(1)}</span>}</>;
}
function TotalCell({ o }: { o: ListRow }) {
  const cod = o.paymentMethod === 'cod'; const state = label(o.paymentStatus); const charge = Number(o.shippingTotal) > 0 ? `, ${taka(o.shippingTotal)} delivery` : '';
  return <><b className="font-semibold whitespace-nowrap text-ink">{formatBDT(o.grandTotal)}</b><span className={`lst-sub ${o.paymentStatus === 'FAILED' ? 'text-brand-dark' : o.paymentStatus === 'PAID' ? 'text-ok' : ''}`}>{cod ? `${state} COD` : `${state}, ${PAY[o.paymentMethod] ?? o.paymentMethod}`}{charge}</span></>;
}
/** Pathao's record of the phone across every merchant; the store's own record when Pathao is not set up. */
function SuccessCell({ o, rates, on }: { o: ListRow; rates: { data: PathaoRates | null }; on: boolean }) {
  const pill = (tone: Tone, text: string, under?: string, title?: string) => <span title={title}><span className={`inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap ${tone === 'muted' ? 'bg-page text-body' : TONE[tone]}`}>{text}</span>{under && <span className="lst-sub">{under}</span>}</span>;
  if (!on) return o.success ? pill(level(o.success.rate)[1], `${o.success.rate}%`, `${o.success.delivered}/${o.success.total} delivered`, 'This store’s own record: delivered out of delivered and returned') : pill('muted', 'No record yet');
  if (!rates.data) return <span className="text-xs">Checking…</span>;
  const p = rates.data.rates[phoneKey(o.phone)]; if (!p) return pill('muted', 'Couldn’t check');
  const word = p.rating ? ratingLabel(p.rating) : ''; if (p.rate === null) return pill('warn', 'No parcels yet', word);
  return pill(level(p.rate)[1], `${p.rate}%`, `${word ? `${word.replace(/ customer$/i, '')}, ` : ''}${p.delivered}/${p.total}`, 'Delivered out of all finished Pathao parcels for this phone, across every merchant');
}

/** The path of an order first, then the ways it can end without a sale. */
const TAB_ORDER: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PACKED', 'HANDED_OVER', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED', 'REJECTED', 'CANCELLED'];
const TABS: [string, string][] = [['all', 'All'], ['awaiting', 'Awaiting payment'], ...[...ORDER_STATUSES].sort((a, b) => TAB_ORDER.indexOf(a) - TAB_ORDER.indexOf(b)).map((x): [string, string] => [x, label(x)])];
/** Filters besides the status tabs; Clear resets these and leaves the tab. */
const FILTER_KEYS = ['q', 'payment', 'method', 'courier', 'from', 'to', 'deliveryFrom', 'deliveryTo', 'division', 'district', 'station', 'customer', 'phone', 'min', 'max', 'entered', 'enteredFrom', 'enteredTo', 'cycle'] as const;
/** Filters kept under More filters; the count on that button says how many are set. */
const MORE_KEYS = ['from', 'to', 'deliveryFrom', 'deliveryTo', 'division', 'district', 'station', 'customer', 'phone', 'min', 'max'] as const;
export function Orders() {
  const s = useListState(); const r = useData<OrderList>(`/admin/orders?${s.query}`); const phones = [...new Set((r.data?.items ?? []).map((o) => phoneKey(o.phone)).filter(Boolean))].sort().join(','); const pathao = useData<PathaoRates>(phones ? `/admin/pathao/success?phones=${phones}` : null); const couriers = useData<string[]>('/admin/orders/couriers'); const { can, notify, reloadOverview, reloadStages, cutoff } = useAdmin(); const { locked } = useCutoffLock(); const write = can(P.ORDER_EDIT); const confirmer = can(P.ORDER_CONFIRM); const d = r.data;
  const [sel, setSel] = useState<string[]>([]); useEffect(() => setSel([]), [s.query]); useEffect(() => { if (d) setSel((x) => x.filter((i) => d.items.some((o) => o.id === i))); }, [d]); // never act on rows that are no longer visible
  const [counts, setCounts] = useState<OrderList['counts'] | null>(null); useEffect(() => { if (d) setCounts(d.counts); }, [d]); const [exporting, setExporting] = useState(false); const [hist, setHist] = useState<string | null>(null); const [bulk, setBulk] = useState<'status' | 'courier' | null>(null); const [problems, setProblems] = useState<{ order: string; message: string }[]>([]);
  const tree = useData<LocationDivisionDTO[]>('/locations'); const divisions = tree.data ?? [];
  const districts = divisions.filter((v) => !s.get('division') || v.id === s.get('division')).flatMap((v) => v.districts);
  const stations = districts.filter((x) => !s.get('district') || x.id === s.get('district')).flatMap((x) => x.stations.map((y): [string, string] => [y.id, `${y.name}, ${x.name}`]));
  const bulkOptions = (['CONFIRMED', 'REJECTED', 'PACKED', 'CANCELLED'] as const).filter((status) => {
    if (needsConfirmPermission(status)) return confirmer && !locked('confirm');
    if (status === 'CANCELLED') return can(P.ORDER_CANCEL);
    return !locked('packing');
  });
  const [selectedBulkStatus, setSelectedBulkStatus] = useState('');
  const bulkStatus = bulkOptions.find((status) => status === selectedBulkStatus) ?? bulkOptions[0];
  const cancelling = bulk === 'status' && bulkStatus === 'CANCELLED';
  const rejecting = bulk === 'status' && bulkStatus === 'REJECTED';
  const bulkReasons = useData<{ reasons: string[] }>(cancelling ? '/admin/orders/cancel-reasons' : rejecting ? '/admin/orders/reject-reasons' : null);
  /** The step chosen in a row's status menu. Confirm needs the whole order; the others only the row. */
  const [step, setStep] = useState<{ id: string; to: OrderStatus } | null>(null); const stepRow = d?.items.find((o) => o.id === step?.id) ?? null; const full = useData<Full>(step?.to === 'CONFIRMED' ? `/admin/orders/${step.id}` : null); useEffect(() => { if (full.error) { notify(full.error); setStep(null); } }, [full.error, notify]);
  const again = async () => { await r.reload(); reloadOverview(); reloadStages(); }; const tab = s.get('awaiting') ? 'awaiting' : s.get('status') || 'all'; const filtered = FILTER_KEYS.some((k) => s.get(k)); const exportQuery = new URLSearchParams([...new URLSearchParams(s.query)].filter(([k]) => k !== 'page' && k !== 'perPage')).toString();
  const pick = (k: string, l: string, opts: [string, string][]) => <Pick id={`o-${k}`} label={l} on={!!s.get(k)}><select id={`o-${k}`} value={s.get(k)} onChange={(e) => s.set({ [k]: e.target.value, ...(k === 'division' ? { district: '', station: '' } : k === 'district' ? { station: '' } : {}) })}><option value="">All</option>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Pick>;
  const extra = MORE_KEYS.filter((k) => s.get(k)).length; const [more, setMore] = useState(extra > 0); const dates = (l: string, a: string, b: string) => <Range label={l} on={!!(s.get(a) || s.get(b))}>{[<input key={a} type="date" aria-label={`${l} from`} value={s.get(a)} onChange={(e) => s.set({ [a]: e.target.value })} />, <input key={b} type="date" aria-label={`${l} to`} value={s.get(b)} onChange={(e) => s.set({ [b]: e.target.value })} />]}</Range>;
  const pathaoOn = !pathao.error && pathao.data?.available !== false; const steps = (o: ListRow) => rowSteps(o, { confirmer: confirmer && !locked('confirm'), edit: write, cancel: can(P.ORDER_CANCEL), packing: !locked('packing') });
  return <><PageHead title="Orders" sub={d ? plural(d.total, 'order') : r.error ? '' : 'Loading…'}>{write && <button type="button" className="btn btn-outline" disabled={exporting} onClick={async () => { setExporting(true); try { const x = await fetch(`/api/v1/admin/orders/export.csv?${exportQuery}`); if (x.status === 401) window.dispatchEvent(new Event('admin:signed-out')); if (!x.ok) throw new RequestError(x.status, ((await x.json().catch(() => ({}))) as { message?: string }).message ?? 'The export failed'); const u = URL.createObjectURL(await x.blob()); const a = document.createElement('a'); a.href = u; a.download = 'orders.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000); } catch (e) { notify((e as Error).message); } finally { setExporting(false); } }}><Download size={16} aria-hidden />Export CSV</button>}<button type="button" className="btn btn-outline" onClick={() => window.print()}><Printer size={16} aria-hidden />Print</button></PageHead>
    <CutoffBanner scope={['confirm', 'packing', 'dispatch']} />
    <div className="no-print mb-4 overflow-x-auto rounded-full bg-white shadow-[0_1px_3px_rgb(42_7_18/.05)] [scrollbar-width:none]" tabIndex={0} role="region" aria-label="Order status tabs, scrollable"><div className="flex w-max min-w-full justify-between p-1">{TABS.map(([k, t]) => { const on = tab === k; const n = counts?.[k as keyof OrderList['counts']]; return <button key={k} type="button" aria-pressed={on} onClick={() => s.set({ status: k === 'all' || k === 'awaiting' ? '' : k, awaiting: k === 'awaiting' ? '1' : '' })} className={`flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap transition-colors ${on ? 'bg-brand text-white' : n ? 'text-ink hover:text-brand' : 'hover:text-brand'}`}>{t}<span className={`font-semibold tabular-nums ${on ? '' : n ? 'text-brand' : 'font-medium!'}`}>{n ?? '…'}</span></button>; })}</div></div>
    <section className="card pt-5! pb-3.5! print:p-0! print:shadow-none!">
    <form role="search" className="order-filters no-print" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set(Object.fromEntries(['q', 'phone', 'min', 'max'].map((k) => [k, String(f.get(k) ?? '').trim()]))); }}>
      <Find id="o-q" name="q" value={s.q} placeholder="Order number, customer, phone or email" />
      {pick('payment', 'Payment', PAYMENT_STATUSES.map((x) => [x, label(x)]))}
      {pick('method', 'Method', [['cod', 'Cash on delivery'], ['paystation', 'PayStation'], ['sslcommerz', 'SSL Commerz']])}
      {pick('courier', 'Courier', [['none', 'Unassigned'], ...(couriers.data ?? []).map((c): [string, string] => [c, c])])}
      {cutoff?.status.cycleCutoffIso && pick('cycle', 'Cycle', CUTOFF_FILTER)}
      <button type="button" className="btn btn-outline sm:min-w-32" aria-expanded={more} aria-controls="order-more" onClick={() => setMore(!more)}><SlidersHorizontal size={16} aria-hidden />More filters{extra > 0 && <span className="fcount">{extra}</span>}</button>
      <button className="btn min-w-[90px]">Search</button>
      {filtered && <button type="button" className="btn btn-soft" onClick={() => s.set(Object.fromEntries(FILTER_KEYS.map((k) => [k, ''])))}>Clear</button>}
      <div id="order-more" className="fmore" hidden={!more}>{/* kept in the form while hidden, so Search still sends phone and totals */}
        {dates('Order date', 'from', 'to')}{dates('Delivery date', 'deliveryFrom', 'deliveryTo')}
        <OrderCustomerFilter key={s.get('customer')} id={s.get('customer')} onChange={(customer) => s.set({ customer })} />
        {pick('division', 'Division', divisions.map((v) => [v.id, v.name]))}{pick('district', 'District', districts.map((x) => [x.id, x.name]))}{pick('station', 'Police station', stations)}
        <Pick id="o-phone" label="Phone" on={!!s.get('phone')}><SyncInput id="o-phone" name="phone" value={s.get('phone')} type="tel" inputMode="tel" placeholder="01XXXXXXXXX" className="w-32" /></Pick>
        <Range label="Total ৳" on={!!(s.get('min') || s.get('max'))}>{[<SyncInput key="min" name="min" aria-label="Total from" value={s.get('min')} inputMode="decimal" pattern="\d{1,9}(\.\d{1,2})?" placeholder="Min" />, <SyncInput key="max" name="max" aria-label="Total to" value={s.get('max')} inputMode="decimal" pattern="\d{1,9}(\.\d{1,2})?" placeholder="Max" />]}</Range>
      </div>
    </form>
    {s.get('entered') && <p className="no-print mt-3 flex flex-wrap items-center gap-2"><span className="inline-flex min-h-8 items-center gap-2 rounded-full bg-soft px-3 text-sm font-semibold text-ink">Entered {s.get('entered').split(',').map(label).join(' or ')}{s.get('enteredFrom') && (s.get('enteredFrom') === s.get('enteredTo') ? ` on ${s.get('enteredFrom')}` : ` from ${s.get('enteredFrom')}${s.get('enteredTo') ? ` to ${s.get('enteredTo')}` : ''}`)}<button type="button" aria-label="Remove the entered filter" className="grid size-6 place-items-center rounded-full hover:bg-white" onClick={() => s.set({ entered: '', enteredFrom: '', enteredTo: '' })}>×</button></span></p>}
    {write && sel.length > 0 && <div className="no-print mt-3 mb-3 flex animate-pop flex-wrap items-center gap-2 rounded-2xl bg-soft p-3" role="group" aria-label="Bulk actions"><span className="px-2 font-semibold text-ink">{sel.length} selected</span><button type="button" className="btn btn-outline btn-sm" disabled={!bulkOptions.length} title={bulkOptions.length ? undefined : 'Locked by the daily cutoff'} onClick={() => setBulk('status')}>Change status</button><button type="button" className="btn btn-outline btn-sm" onClick={() => setBulk('courier')}>Assign courier</button><button type="button" className="btn btn-outline btn-sm" onClick={() => setSel([])}>Clear selection</button></div>}
    {problems.length > 0 && <div role="alert" className="mt-3 rounded-2xl bg-[#fff2d6] p-4 text-warn"><p className="font-semibold">{problems.length} {problems.length === 1 ? 'order was' : 'orders were'} not changed:</p><ul>{problems.map((p) => <li key={p.order}>{p.order}: {p.message}</li>)}</ul><Act className="mt-2" onClick={() => setProblems([])}>Dismiss</Act></div>}
    <State {...r}>{d && (d.items.length ? <><List className="orders-list" heads={[...(write ? [{ key: 'pick', cell: <input type="checkbox" className="check" aria-label="Select all orders on this page" checked={d.items.length > 0 && sel.length === d.items.length} onChange={(e) => setSel(e.target.checked ? d.items.map((o) => o.id) : [])} /> }] : []), 'Order', 'Customer', 'Status', 'Delivery', { key: 'total', cell: 'Total', right: true }, pathaoOn ? 'Pathao success' : 'Success rate', { key: 'acts', cell: <span className="sr-only">Actions</span> }]}>{d.items.map((o) => <tr key={o.id}>
        {write && <td><input type="checkbox" className="check" aria-label={`Select ${o.orderNumber}`} checked={sel.includes(o.id)} onChange={(e) => setSel(e.target.checked ? [...sel, o.id] : sel.filter((x) => x !== o.id))} /></td>}
        <td><span className="flex items-center gap-2 whitespace-nowrap"><Link href={`/orders/${o.id}`} className="font-semibold text-brand hover:text-brand-dark hover:underline">{o.orderNumber}</Link>{o.customerNote && <span title={o.customerNote} className="text-body"><StickyNote size={14} aria-hidden /><span className="sr-only">Customer note: {o.customerNote}</span></span>}</span><span className="lst-sub">{shortDay(o.placedAt)}, {plural(o._count.items, 'item')}{o.source !== 'WEBSITE' && `, ${label(o.source).toLowerCase()}`}</span>{!isUnpaidOnline(o) && <CycleTag placedAt={o.placedAt} status={o.status} />}</td>
        <td><span className="block font-medium break-words text-ink">{o.customerName}</span><span className="lst-sub">{o.phone}</span></td>
        <td><StatusMenu o={o} steps={steps(o)} onPick={(to) => setStep({ id: o.id, to })} /></td><td><DeliveryCell o={o} /></td><td className="text-right"><TotalCell o={o} /></td><td><SuccessCell o={o} rates={pathao} on={pathaoOn} /></td>
        <td><span className="no-print ml-auto flex w-max gap-1.5"><Link href={`/orders/${o.id}`} className="icon-btn" aria-label={`Open ${o.orderNumber}`} title="Open"><Eye size={16} aria-hidden /></Link><button type="button" className="icon-btn" aria-label={`History of ${o.customerName}, ${o.orderNumber}`} title="Customer history" onClick={() => setHist(o.id)}><History size={16} aria-hidden /></button><Link href={`/orders/${o.id}/print`} className="icon-btn" aria-label={`Print ${o.orderNumber}`} title="Print"><Printer size={16} aria-hidden /></Link></span></td></tr>)}</List>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line pt-3.5 text-sm"><p role="status" className="no-print">{d.totalPages > 1 ? `Page ${d.page} of ${d.totalPages}, ` : ''}{count(d.total)} total</p><p className="tabular-nums"><b className="mr-2 font-semibold text-ink">Page total {formatBDT(d.pageTotals.grandTotal)}</b>including {formatBDT(d.pageTotals.shippingTotal)} delivery</p><RowsPerPage /></div></>
      : <p className="mt-4 rounded-xl bg-tint px-4 py-12 text-center">{filtered || tab !== 'all' ? 'No orders match.' : 'No orders yet.'}</p>)}</State></section>
    {d && d.totalPages > 1 && <Pager {...d} plain />}
    <ConfirmDialog order={step?.to === 'CONFIRMED' && full.data?.id === step.id ? full.data : null} onClose={() => setStep(null)} onDone={again} /><RejectDialog order={step?.to === 'REJECTED' ? stepRow : null} onClose={() => setStep(null)} onDone={again} /><StatusDialog order={step?.to === 'PACKED' || step?.to === 'CANCELLED' ? stepRow : null} first={step?.to} onClose={() => setStep(null)} onDone={again} />
    <HistoryDrawer id={hist} onClose={() => setHist(null)} />
    <Dialog open={!!bulk} onClose={() => setBulk(null)} title={bulk === 'courier' ? 'Assign courier' : 'Change status'}>
      <Form submit={`Apply to ${sel.length} ${sel.length === 1 ? 'order' : 'orders'}`} onSubmit={async (v) => {
        if (cancelling && !confirm(`Cancel ${sel.length} ${sel.length === 1 ? 'order' : 'orders'}? Their stock returns to inventory. This cannot be undone.`)) return;
        const x = await api<{ updated: number; failed: { order: string; message: string }[] }>('/admin/orders/bulk', 'POST', bulk === 'courier' ? { ids: sel, carrier: v.carrier } : { ids: sel, status: bulkStatus, reason: v.reason || undefined, note: v.note || undefined, notifyCustomer: v.notify === 'on' });
        setBulk(null); setSel([]); setProblems(x.failed); notify(`${x.updated} ${x.updated === 1 ? 'order' : 'orders'} updated`); await again();
      }}>{bulk === 'courier' ? <><Field name="carrier" label="Courier" list="couriers" autoComplete="off" /><datalist id="couriers">{couriers.data?.map((c) => <option key={c} value={c} />)}</datalist></> : <>
        <Field name="status" label="New status" as="select" value={bulkStatus} onChange={(e) => setSelectedBulkStatus(e.target.value)} hint="Each order follows the same rules as a single change. Orders that cannot take this step are left as they are and listed. Steps locked by the daily cutoff are not offered.">{bulkOptions.map((status) => <option key={status} value={status}>{label(status)}</option>)}</Field>
        {(cancelling || rejecting) && <Field key={bulkStatus} name="reason" label="Reason" as="select" defaultValue=""><option value="" disabled>Choose a reason</option>{(bulkReasons.data?.reasons ?? []).map((x) => <option key={x} value={x}>{x}</option>)}</Field>}
        <label className="flex min-h-10 items-center gap-3"><input type="checkbox" name="notify" className="check" defaultChecked />Email customers who gave an email</label>
      </>}</Form>
    </Dialog></>;
}
function Qr({ text }: { text: string }) {
  const d = useMemo(() => { const q = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules; let p = ''; for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.get(y, x)) p += `M${x} ${y}h1v1h-1z`; return { p, n: q.size }; }, [text]);
  return <svg viewBox={`-2 -2 ${d.n + 4} ${d.n + 4}`} className="size-32 shrink-0 rounded-xl bg-white" role="img" aria-label={`QR code of order ${text}`} shapeRendering="crispEdges"><path d={d.p} fill="#241a1d" /></svg>;
}
const Totals = ({ o }: { o: Full }) => <dl>{[['Subtotal', o.subtotal], ...(o.autoDiscountTotal ? [[`Discount: ${o.autoDiscountName}`, o.autoDiscountTotal]] : []), ...(!o.autoDiscountTotal || toMinor(o.discountTotal) > toMinor(o.autoDiscountTotal) ? [[o.couponCode ? `${o.autoDiscountTotal ? 'Coupon' : 'Discount'} (${o.couponCode})` : 'Discount', fromMinor(toMinor(o.discountTotal) - toMinor(o.autoDiscountTotal ?? '0'))]] : []), [`Delivery (${o.shippingMethodName})`, o.shippingTotal], ...(o.packagingName ? [[`Packaging (${o.packagingName})`, o.packagingTotal]] : []), ['Total', o.grandTotal], ...(o.paymentMethod !== 'cod' && o.paymentStatus === 'PAID' ? [[`Paid online (${PAY[o.paymentMethod] ?? o.paymentMethod})`, o.grandTotal], ['Cash to collect', '0.00']] : Number(o.money.verifiedAdvances) ? [['Less verified Advances', o.money.verifiedAdvances], ['Cash to collect', o.money.cashToCollect]] : []), ...(Number(o.money.refunded) ? [['Less refunds', o.money.refunded], ['Net sale', o.money.netSale]] : [])].map(([l, v]) => <div key={l} className={`flex justify-between py-2 ${l === 'Total' ? 'mt-1 border-t border-line text-lg font-semibold text-ink' : ''}`}><dt>{l}</dt><dd className="font-semibold text-ink tabular-nums">{formatBDT(v)}</dd></div>)}</dl>;
const place = (a: Full['addresses'][number]) => [a.line1, a.line2, a.area, a.policeStation && `${a.policeStation.name} Police station`, a.city, a.district, a.postcode].filter(Boolean).join(', ');
/**
 * What the Customer refused on a Partial delivery or a Return, and what Store has recorded as not brought back. Store records Missing goods after the
 * return check: the stock is written off as Lost and the sale-price value is charged to the Delivery man.
 */
function RefusedGoods({ id, status, onDone }: { id: string; status: string; onDone: () => void }) {
  const { can, notify } = useAdmin(); const show = status === 'PARTIAL_DELIVERY' || status === 'RETURNED'; const r = useData<OrderRefusedDTO>(show ? `/admin/orders/${id}/missing-goods` : null);
  const [rec, setRec] = useState<OutcomeLineDTO | null>(null); const d = r.data; const record = can(P.RETURN_CHECK); const left = rec ? rec.refused - rec.missing : 0;
  if (!show) return null;
  return <section className="panel"><h2 className="mb-3 text-lg">Refused goods</h2><State {...r}>{d && <>
    <p className="mb-3 text-sm">{d.partner ? `${d.partner.name} is bringing these back to the store.` : 'These are expected back at the store.'} Record an item as missing when it is not there at the return check. It is written off as Lost and its value is charged to the Delivery man.</p>
    <Table heads={['Product', 'Refused', 'Missing', 'Expected back', ...(record ? [''] : [])]} empty="Nothing was refused.">{d.lines.map((l) => <tr key={l.itemId}><td><span className="font-semibold text-ink">{l.name}</span>{l.variant && <span className="block text-xs">{l.variant}</span>}</td><td>{l.refused}</td><td>{l.missing}</td><td className="font-semibold text-ink">{l.refused - l.missing}</td>
      {record && <td>{l.refused - l.missing > 0 && <button type="button" className="btn btn-outline btn-sm" aria-label={`Record ${l.name} as missing goods`} onClick={() => setRec(l)}>Missing goods</button>}</td>}</tr>)}</Table>
    {d.missingGoods.length > 0 && <><h3 className="mt-4 mb-2 font-semibold text-ink">Recorded as missing</h3>
      <Table heads={['Product', 'Quantity', 'Value', 'Recorded by', 'Note']} empty="">{d.missingGoods.map((m) => <tr key={m.id}><td>{m.productName}</td><td>{m.quantity}</td><td className="whitespace-nowrap tabular-nums">{formatBDT(m.amount)}</td><td>{m.createdBy ?? '—'}<span className="block text-xs">{date(m.createdAt)}</span></td><td>{m.note ?? '—'}</td></tr>)}</Table></>}
  </>}</State>
    <Dialog open={!!rec} onClose={() => setRec(null)} title="Record missing goods">{rec && <Form key={rec.itemId} submit="Record as missing" onSubmit={async (v) => { await api(`/admin/orders/${id}/missing-goods`, 'POST', { orderItemId: rec.itemId, quantity: Number(v.quantity), ...(v.note && { note: v.note }) }); setRec(null); notify('Missing goods recorded'); await r.reload(); onDone(); }}>
      <p>{rec.name}{rec.variant ? `, ${rec.variant}` : ''}: {left} still expected back.</p>
      <Field name="quantity" label="Quantity not brought back" type="number" min={1} max={left} step={1} defaultValue={left} />
      <Field name="note" label="Note" optional />
    </Form>}</Dialog></section>;
}
function orderStageInfo(o: Full, status: OrderStatus): { at: string | null; by: string | null } {
  const hist = [...o.statusHistory].reverse().find((x) => x.toStatus === status);
  const log = [...o.logs].reverse().find((l) => l.field === 'status' && l.toValue === status);
  return {
    at: hist?.createdAt ?? log?.createdAt ?? (status === 'CONFIRMED' ? o.confirmedAt : null),
    by: log?.actor?.name ?? null,
  };
}

/** Five-step visual stage timeline matching the Purchase detail stepper. */
function OrderStepper({ o }: { o: Full }) {
  const unpaid = isUnpaidOnline(o);
  const rejected = o.status === 'REJECTED';
  const cancelled = o.status === 'CANCELLED';
  const partial = o.status === 'PARTIAL_DELIVERY';
  const returned = o.status === 'RETURNED';

  const confirmed = orderStageInfo(o, 'CONFIRMED');
  const packed = orderStageInfo(o, 'PACKED');
  const handed = orderStageInfo(o, 'HANDED_OVER');
  const finalInfo = orderStageInfo(o, partial ? 'PARTIAL_DELIVERY' : returned ? 'RETURNED' : 'DELIVERED');
  const rejectedInfo = rejected ? orderStageInfo(o, 'REJECTED') : null;
  const cancelledInfo = cancelled ? orderStageInfo(o, 'CANCELLED') : null;

  let done = 1;
  if (o.status === 'DELIVERED') done = 5;
  else if (partial || returned || o.status === 'HANDED_OVER') done = 4;
  else if (o.status === 'PACKED') done = 3;
  else if (o.status === 'CONFIRMED') done = 2;
  else if (cancelled) done = packed.at ? 3 : confirmed.at ? 2 : 1;
  else if (rejected) done = 1;

  const dispatchSub = o.consignment?.consignmentId
    ? `Pathao${o.consignment.pathaoStatus ? ` · ${pathaoLabel(o.consignment.pathaoStatus)}` : ''}`
    : o.deliveryMan
      ? `${o.deliveryMan.name}${o.deliveryMan.status ? ` · ${DELIVERY_STATUS_LABEL[o.deliveryMan.status]}` : ''}`
      : handed.by;

  const base: { title: string; at: string | null; by: string | null }[] = [
    { title: 'Order placed', at: o.placedAt, by: o.createdBy?.name ?? label(o.source) },
    unpaid ? { title: 'Awaiting payment', at: null, by: PAY[o.paymentMethod] ?? o.paymentMethod } : { title: 'Confirmed', at: confirmed.at, by: confirmed.by },
    { title: 'Packed', at: packed.at, by: packed.by },
    { title: 'Handed over', at: handed.at ?? o.consignment?.bookedAt ?? null, by: dispatchSub },
    partial
      ? { title: 'Partial delivery', at: finalInfo.at, by: finalInfo.by }
      : returned
        ? { title: 'Returned', at: finalInfo.at, by: finalInfo.by }
        : { title: 'Delivered', at: finalInfo.at, by: finalInfo.by },
  ];

  const stopIdx = rejected ? 1 : cancelled ? done : -1;
  if (rejected && rejectedInfo) base[1] = { title: 'Rejected', at: rejectedInfo.at, by: o.rejectReason ?? rejectedInfo.by };
  else if (cancelled && cancelledInfo && stopIdx >= 1 && stopIdx < base.length) base[stopIdx] = { title: 'Cancelled', at: cancelledInfo.at, by: cancelledInfo.by };

  const steps = base.map((s, i) => {
    const state: 'done' | 'now' | 'warn' | 'bad' | 'todo' = i < done
      ? 'done'
      : i === stopIdx || (i === 4 && returned)
        ? 'bad'
        : i === 4 && partial
          ? 'warn'
          : i === done && !rejected && !cancelled && !returned && !partial
            ? 'now'
            : 'todo';
    return { ...s, state };
  });

  return <ol aria-label="Order progress" className="panel mb-4 grid gap-4 sm:grid-cols-5 sm:gap-2">{steps.map((s, i) => {
    const isDone = s.state === 'done'; const isNow = s.state === 'now'; const isBad = s.state === 'bad'; const isWarn = s.state === 'warn';
    const dot = isDone ? 'bg-ok text-white' : isWarn ? 'bg-c3 text-white' : isBad ? 'bg-brand text-white' : isNow ? 'bg-white text-brand ring-2 ring-brand' : 'bg-[#f1ecee] text-body';
    const lineColor = isDone ? 'bg-ok' : isWarn ? 'bg-c3' : isBad ? 'bg-brand' : 'bg-line';
    return <li key={i} aria-current={isNow ? 'step' : undefined} className="relative flex gap-3 sm:flex-col sm:items-center sm:gap-2 sm:text-center">
      {i > 0 && <span aria-hidden className={`absolute top-4 right-1/2 -z-0 h-0.5 w-full max-sm:hidden ${lineColor}`} />}
      <span aria-hidden className={`relative z-10 grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold ${dot}`}>{isDone || isWarn ? <Check size={16} /> : isBad ? <CircleAlert size={16} /> : i + 1}</span>
      <span className="min-w-0">
        <span className={`block font-semibold ${isBad ? 'text-brand-dark' : isDone || isNow || isWarn ? 'text-ink' : ''}`}>{s.title}<span className="sr-only">{isDone ? ', done' : isNow ? ', current step' : isBad || isWarn ? ', final status' : ', to do'}</span></span>
        {(isDone || isBad || isWarn || (isNow && unpaid)) && (s.at || s.by) && <span className="block text-sm">{s.at && date(s.at)}{s.by && <span className="block">{s.by}</span>}</span>}
      </span>
    </li>;
  })}</ol>;
}

/** The one thing to do now. An order is confirmed, then packed, then delivered; the Delivery section takes over once it is Packed. */
function NextStep({ o, onAct, onPack, onSync, syncing }: { o: Full; onAct: (a: 'confirm' | 'reject') => void; onPack: () => void; onSync?: () => void; syncing?: boolean }) {
  const { can } = useAdmin(); const { locked } = useCutoffLock();
  if (o.status !== 'PENDING' && o.status !== 'CONFIRMED') return null;
  const unpaid = isUnpaidOnline(o); const pending = o.status === 'PENDING'; const may = pending ? can(P.ORDER_CONFIRM) && !unpaid : can(P.ORDER_EDIT);
  const canSync = unpaid && o.paymentMethod === 'paystation' && (can(P.ORDER_EDIT) || can(P.ORDER_CONFIRM)) && !!onSync;
  const [title, text] = unpaid ? ['Waiting for the online payment', 'The order can be confirmed once the payment arrives.'] : pending ? ['Next: confirm the order', 'Check the order with the customer. Confirming takes the stock.'] : ['Next: pack the order', 'Once it is packed, give it to a delivery man or send it with Pathao.'];
  return <section aria-label="Next step" className="panel mb-4 flex flex-wrap items-center justify-between gap-4"><div><h2 className="text-lg">{title}</h2><p>{text}</p>{!pending && o.deliveryMan && <p className="text-sm">Delivery man chosen: <b className="text-ink">{o.deliveryMan.name}</b></p>}{!may && !unpaid && <p className="text-sm">Your role cannot do this step.</p>}<LockNote scope={pending ? 'confirm' : 'packing'} /></div>
    {canSync ? <button type="button" className="btn btn-outline" disabled={syncing} onClick={onSync}><RefreshCw size={16} aria-hidden className={syncing ? 'animate-spin' : ''} />{syncing ? 'Checking PayStation…' : 'Check PayStation status'}</button>
      : may && <div className="flex flex-wrap gap-2">{pending ? <><button type="button" className="btn btn-outline" disabled={locked('confirm')} onClick={() => onAct('reject')}>Reject order</button><button type="button" className="btn" disabled={locked('confirm')} onClick={() => onAct('confirm')}>Confirm order</button></> : <>{can(P.PACK_MANAGE) && <Link href="/packing" className="btn btn-outline">Packing list</Link>}<button type="button" className="btn" disabled={locked('packing')} onClick={onPack}>Mark as packed</button></>}</div>}</section>;
}
export function OrderDetail({ id }: { id: string }) {
  const r = useData<Full>(`/admin/orders/${id}`); const h = useData<HistoryData>(`/admin/orders/${id}/customer`); const o = r.data; const pathao = useData<PathaoRates>(o && phoneKey(o.phone) ? `/admin/pathao/success?phones=${phoneKey(o.phone)}` : null); const { can, notify, reloadOverview, reloadStages } = useAdmin(); const { locked } = useCutoffLock(); const write = can(P.ORDER_EDIT); const [to, setTo] = useState<OrderStatus | 'any' | null>(null); const [hist, setHist] = useState(false); const [act, setAct] = useState<'confirm' | 'reject' | null>(null); const [syncingPay, setSyncingPay] = useState(false);
  const ship = o && [...o.shipments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]; const next = o ? nextOf(o, can(P.ORDER_CANCEL), !locked('packing')) : []; const closed = !!o && ['REJECTED', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED', 'CANCELLED'].includes(o.status); const a = o?.addresses.find((x) => x.type === 'SHIPPING'); const bill = o?.addresses.find((x) => x.type === 'BILLING'); const other = a && bill && place(a) !== place(bill) ? bill : null; const done = async () => { await Promise.all([r.reload(), h.reload()]); reloadOverview(); reloadStages(); };
  const syncPay = async () => {
    setSyncingPay(true);
    try {
      const res = await api<{ paymentStatus: string; changed: boolean }>(`/admin/orders/${id}/sync-payment`, 'POST');
      notify(res.paymentStatus === 'PAID' ? (res.changed ? 'PayStation payment confirmed!' : 'Already marked paid.') : `PayStation status: ${label(res.paymentStatus)}. Payment not completed yet.`);
      await done();
    } catch (e) { notify((e as Error).message); } finally { setSyncingPay(false); }
  };
  // Delivery is the work of a Packed order, so it comes first on the page then, and only once there is something to deliver.
  const delivering = o?.status === 'PACKED' || o?.status === 'HANDED_OVER'; const delivered = !!o && ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'].includes(o.status);
  const delivery = o && (delivering || delivered || o.consignment) ? <OrderDeliveryManSection key="delivery" order={{ ...o, shippingAddress: a ?? null }} canEdit={write} canPathao={can(P.HANDOVER_MANAGE)} canUpdateOutcome={can(P.DELIVERY_UPDATE)} canChangeOutcome={can(P.ORDER_OUTCOME_CHANGE)} onDone={done} /> : null;
  // Pathao is asked where the parcel is when the page opens and every two minutes after; its own callbacks may have changed the order too, so it is read again.
  const follow = !!o && o.status === 'HANDED_OVER' && o.consignment?.state === 'BOOKED'; const mayFollow = can(P.HANDOVER_MANAGE); const reload = r.reload;
  useEffect(() => {
    if (!follow) return;
    const ask = async () => { if (document.visibilityState !== 'visible') return; if (mayFollow) await api(`/admin/pathao/orders/${id}/auto-resync`, 'POST', {}).catch(() => undefined); await reload(); };
    void ask(); const t = setInterval(() => void ask(), 120_000); return () => clearInterval(t);
  }, [follow, mayFollow, id, reload]);
  return <State {...r}>{o && <><Head title={`Order ${o.orderNumber}`}><StatusBadge o={o} /><PathaoTag c={o.consignment} /><Link href={`/orders/${id}/print`} className="btn btn-outline btn-sm"><Printer size={16} aria-hidden />Print order</Link><Link href={`/orders/${id}/print?slip`} className="btn btn-outline btn-sm"><Receipt size={16} aria-hidden />Packing slip</Link>{write && next.includes('CANCELLED') && <button type="button" className="btn btn-sm" onClick={() => setTo('CANCELLED')}>Cancel order</button>}</Head>
    <OrderStepper o={o} />
    <NextStep o={o} onAct={setAct} onPack={() => setTo('PACKED')} onSync={syncPay} syncing={syncingPay} />
    {!closed && o.status !== 'HANDED_OVER' && <CutoffBanner scope={o.status === 'PENDING' ? ['confirm'] : o.status === 'CONFIRMED' ? ['packing'] : ['dispatch']} />}
    {o.customer?.risky && !closed && <div role="alert" className={`mb-4 flex items-start gap-3 rounded-2xl p-4 ${TONE.bad}`}><TriangleAlert size={20} aria-hidden className="mt-0.5 shrink-0" /><p><b>Risky customer.</b> {o.customer.successRate !== null && o.customer.successRate < o.customer.riskyRate ? `Success rate ${o.customer.successRate}% is under ${o.customer.riskyRate}%.` : 'Tagged Risky.'} Check with the customer before confirming.</p></div>}
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_380px]"><div className="stagger grid h-fit grid-cols-1 gap-4">
      {delivering && delivery}
      <section className="panel"><div className="mb-3 flex items-center justify-between"><h2 className="text-lg">Products</h2><span>{String(o.items.length).padStart(2, '0')} {o.items.length === 1 ? 'item' : 'items'}</span></div><Table heads={['#', 'Product', 'Qty', 'Price', 'Total']} empty="">{o.items.map((i, k) => <tr key={i.id}><td>{String(k + 1).padStart(2, '0')}</td><td><span className="flex items-center gap-3"><span className="relative size-14 shrink-0 overflow-hidden rounded-xl bg-page">{i.imageUrl && <Image src={i.imageUrl} alt="" fill sizes="56px" className="object-contain" />}</span><span className="min-w-40"><span className="block font-semibold text-ink">{i.productId ? <Link href={`/products/${i.productId}`} className="hover:text-brand">{i.productName}</Link> : i.productName}</span>{i.sku && <span className="block text-xs">SKU: {i.sku}</span>}{i.variantName && <span className="mt-1 inline-block rounded-md bg-soft px-2 text-xs text-brand-dark">{i.variantName}</span>}</span></span></td><td><span className="inline-grid size-9 place-items-center rounded-xl bg-tint font-semibold text-ink">{i.quantity}</span></td><td className="whitespace-nowrap tabular-nums">{formatBDT(i.unitPrice)}</td><td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(i.lineTotal)}</td></tr>)}</Table><div className="mt-4 ml-auto max-w-md"><Totals o={o} /></div></section>
      {o.customerNote && <section className="panel"><h2 className="mb-3 text-lg">Order note from the customer</h2><p className="rounded-2xl bg-tint p-4 whitespace-pre-wrap text-ink">{o.customerNote}</p></section>}
      {!delivering && delivery}
      <RefusedGoods id={id} status={o.status} onDone={done} />
      <OrderReturns id={id} status={o.status} onDone={done} />
      <OrderMoney id={id} money={o.money} status={o.status} paidOnline={o.paymentMethod !== 'cod' && o.paymentStatus === 'PAID'} onDone={done} />
      <section className="panel"><h2 className="mb-3 text-lg">Staff notes</h2><ul className="mb-4 grid gap-2">{o.notes.map((n) => <li key={n.id} className="rounded-2xl bg-tint p-3"><span className="text-ink">{n.body}</span> <span className="text-sm">{date(n.createdAt)}</span></li>)}</ul>{write && <Form submit="Add note" onSubmit={async (v, f) => { await api(`/admin/orders/${id}/notes`, 'POST', v); f.reset(); await r.reload(); }}><Field name="body" label="Note" as="textarea" /></Form>}</section></div>
      <aside className="stagger grid h-fit grid-cols-1 gap-4"><section className="panel"><h2 className="mb-4 text-lg">Customer</h2><div className="flex items-center gap-3"><Avatar name={a?.fullName ?? '?'} className="size-14" /><div className="min-w-0"><p className="font-semibold text-ink">{a?.fullName}</p><p className="truncate text-sm">{o.email ?? 'No email'}</p><a href={`tel:${o.phone}`} className="flex items-center gap-1.5 text-sm hover:text-brand"><Phone size={14} aria-hidden />{o.phone}</a></div></div><a href={whatsapp(o.phone, o.orderNumber)} target="_blank" rel="noopener noreferrer" className={`btn btn-sm mt-3 w-full ${TONE.ok} hover:bg-[#d3eede]`}><MessageCircle size={16} aria-hidden />WhatsApp</a>
          {a && <div className="mt-4 border-t border-line pt-4"><p className="flex items-center gap-2 font-semibold text-ink"><MapPin size={16} aria-hidden />Delivery location</p><address className="mt-1 not-italic">{place(a)}</address>{a.phone !== o.phone && <p>{a.phone}</p>}{o.deliveryMan ? <p>Delivery man: <b className="text-ink">{o.deliveryMan.name}</b>{o.deliveryMan.phone ? ` (${o.deliveryMan.phone})` : ''}</p> : o.packingPartner && <p>Packing partner: {o.packingPartner.name}</p>}</div>}{other && <div className="mt-3"><p className="font-semibold text-ink">Billing address</p><address className="not-italic">{other.fullName}, {place(other)}</address></div>}<p className="mt-3 flex items-center gap-2"><Wallet size={16} aria-hidden /><b className="text-ink">Payment:</b> {PAY[o.paymentMethod] ?? o.paymentMethod}</p>
          {o.customer && <div className="mt-4 border-t border-line pt-4"><p className="mb-2 flex items-center justify-between gap-2 font-semibold text-ink">Customer record<Badge value={o.customer.tag} /></p><dl className="grid grid-cols-4 gap-2 text-center">{([['Orders', o.customer.ordersCount], ['Delivered', o.customer.deliveredCount], ['Returned', o.customer.returnedCount], ['Rejected', o.customer.rejectedCount]] as const).map(([l, v]) => <div key={l} className="rounded-xl bg-tint p-2"><dt className="text-xs">{l}</dt><dd className="text-lg font-semibold text-ink tabular-nums">{v}</dd></div>)}</dl>{o.customer.successRate !== null && <p className="mt-2 text-sm">Success rate <b className={o.customer.risky ? 'text-brand-dark' : 'text-ink'}>{`${o.customer.successRate}%`}</b>, delivered out of delivered plus returned.</p>}</div>}
          <div className="mt-4 border-t border-line pt-4"><p className="mb-2 font-semibold text-ink">Delivery success rate</p><PathaoSuccess phone={o.phone} rates={pathao} own={h} /><button type="button" className="btn btn-soft mt-4 w-full" onClick={() => setHist(true)}>Courier history and stats</button></div></section>
        {o.consignment && <section className="panel"><h2 className="mb-4 text-lg">Pathao</h2><dl className="grid grid-cols-2 gap-4">{([['Booking', <Badge key="b" value={o.consignment.state} />], ['Pathao status', o.consignment.pathaoStatus ? pathaoLabel(o.consignment.pathaoStatus) : '—'], ['Consignment', o.consignment.consignmentId ? (o.consignment.trackingUrl ? <a key="c" href={o.consignment.trackingUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand underline underline-offset-2">{o.consignment.consignmentId}<span className="sr-only"> (opens Pathao tracking in a new tab)</span></a> : o.consignment.consignmentId) : '—'], ['Delivery fee', o.consignment.deliveryFee ? formatBDT(o.consignment.deliveryFee) : '—'], ['Cash collected', o.consignment.collectedAmount ? formatBDT(o.consignment.collectedAmount) : '—'], ['Booked', date(o.consignment.bookedAt)]] as [string, React.ReactNode][]).map(([l, v]) => <div key={l}><dt className="text-sm">{l}</dt><dd className="mt-1 break-words text-ink">{v}</dd></div>)}</dl>{o.consignment.failureReason && <p className="mt-3 text-sm text-brand-dark">{o.consignment.failureReason}</p>}{o.consignment.needsStaffCheck && <p role="alert" className={`mt-3 rounded-xl p-3 text-sm ${TONE.warn}`}><b>Needs a check.</b> {o.consignment.staffCheckNote ?? 'Look at this order in the Pathao panel.'}{can(P.HANDOVER_MANAGE) && <> <A href="/pathao">Open the Pathao page</A></>}</p>}</section>}
        <section className="panel"><h2 className="mb-4 text-lg">Order summary</h2><dl className="grid grid-cols-2 gap-4">{([['Order ID', <b key="i" className="text-ink">{o.orderNumber}</b>], ['Order date', date(o.placedAt)], ['Order status', <span key="s" className="flex flex-wrap items-center gap-2"><StatusBadge o={o} />{!isUnpaidOnline(o) && <CycleTag placedAt={o.placedAt} status={o.status} />}</span>], ['Payment method', PAY[o.paymentMethod] ?? o.paymentMethod], ['Payment status', <Badge key="p" value={o.paymentStatus} />], ...(o.onlinePayment?.cardType ? [['Paid with', o.onlinePayment.cardType] as [string, React.ReactNode]] : []), ...(o.onlinePayment?.transactionId ? [['Transaction ID', o.onlinePayment.transactionId] as [string, React.ReactNode]] : []), ...(o.onlinePayment?.payerPhone ? [['Payer phone', o.onlinePayment.payerPhone] as [string, React.ReactNode]] : []), ['Courier', ship?.carrier ?? 'Unassigned'], ...(o.deliveryMan ? [['Delivery man', o.deliveryMan.phone ? `${o.deliveryMan.name} (${o.deliveryMan.phone})` : o.deliveryMan.name] as [string, React.ReactNode], ...(o.deliveryMan.status ? [['Delivery status', <span key="ds" className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE[deliveryStatusTone(o.deliveryMan.status)]}`}>{DELIVERY_STATUS_LABEL[o.deliveryMan.status]}</span>] as [string, React.ReactNode]] : [])] : []), ...(o.consignment?.state === 'BOOKED' ? [['Pathao status', <PathaoTag key="ps" c={o.consignment} />] as [string, React.ReactNode]] : []), ['Tracking', ship?.trackingUrl ? <a key="t" href={ship.trackingUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand underline underline-offset-2">{ship.trackingNumber ?? 'Track parcel'}<span className="sr-only"> (opens tracking in a new tab)</span></a> : ship?.trackingNumber ?? '—'], ['Invoice no.', o.invoiceNumber ?? '—'], ['Delivery date', o.deliveryDate ? day(o.deliveryDate) : '—'], ['Target credit', o.targetCredit?.name ?? '—'], ...([['Source', label(o.source)], ...(o.createdBy ? [['Created by', o.createdBy.name]] : [])]), ...(o.rejectReason ? [['Rejected for', o.rejectReason]] : [])] as [string, React.ReactNode][]).map(([l, v]) => <div key={l}><dt className="text-sm">{l}</dt><dd className="mt-1 break-words text-ink">{v}</dd></div>)}</dl>{o.paymentMethod === 'paystation' && o.paymentStatus !== 'PAID' && (can(P.ORDER_EDIT) || can(P.ORDER_CONFIRM)) && <button type="button" className="btn btn-outline btn-sm mt-4 w-full" disabled={syncingPay} onClick={syncPay}><RefreshCw size={15} aria-hidden className={syncingPay ? 'animate-spin' : ''} />{syncingPay ? 'Checking PayStation…' : 'Sync payment with PayStation'}</button>}<div className="mt-5 flex items-center gap-4 rounded-2xl bg-tint p-4"><Qr text={o.orderNumber} /><p><b className="text-ink">Order QR code</b><br />Scan to copy {o.orderNumber} on a phone.</p></div></section>
        <section className="panel"><h2 className="mb-3 text-lg">History</h2><ol className="border-l-2 border-soft pl-4">{o.statusHistory.map((x) => <li key={x.id} className="relative py-1.5 before:absolute before:top-3.5 before:-left-[21px] before:size-2.5 before:rounded-full before:bg-brand"><b className="text-ink">{label(x.toStatus)}</b> <span className="text-sm">{date(x.createdAt)}</span>{x.note && <p className="text-sm">{x.note}</p>}</li>)}</ol></section>
        <section className="panel"><h2 className="mb-3 text-lg">Order log</h2>{o.logs.length ? <ol className="grid gap-2">{o.logs.map((l) => <li key={l.id} className="rounded-xl bg-tint p-3 text-sm"><b className="text-ink">{LOG_NAME[l.field] ?? label(l.field)}</b>{l.field === 'quantity' && l.note ? ` of ${l.note}` : ''}: {logValue(l, l.fromValue)} → <b className="text-ink">{logValue(l, l.toValue)}</b>{l.field !== 'quantity' && l.note && <span className="block">{l.note}</span>}<span className="block text-xs">{l.actor?.name ?? 'System'}, {date(l.createdAt)}</span></li>)}</ol> : <p>No changes recorded yet.</p>}</section>
        <section className="panel"><h2 className="mb-3 text-lg">SMS to the customer</h2>{o.smsLogs.length ? <ul className="grid gap-2">{o.smsLogs.map((m) => <li key={m.id} className="rounded-xl bg-tint p-3 text-sm"><b className="text-ink">{label(m.purpose.replace(/^ORDER_/, ''))}</b> <Badge value={m.result} /><span className="block text-xs">{m.error ?? date(m.createdAt)}</span></li>)}</ul> : <p>No SMS sent for this order.</p>}{can(P.SMS_VIEW) && <p className="mt-3 text-sm"><A href={`/sms-log?orderId=${id}`}>Open in the SMS log</A> to read the messages{o.smsLogs.some((m) => m.result === 'FAILED') ? ' or send a failed one again' : ''}.</p>}</section></aside></div>
    <ConfirmDialog order={act === 'confirm' ? o : null} onClose={() => setAct(null)} onDone={done} /><RejectDialog order={act === 'reject' ? o : null} onClose={() => setAct(null)} onDone={done} /><StatusDialog order={to ? o : null} first={to && to !== 'any' ? to : undefined} onClose={() => setTo(null)} onDone={done} /><HistoryDrawer id={hist ? id : null} onClose={() => setHist(false)} /></>}</State>;
}
/** The invoice of one order, or its packing slip (no prices, with the order QR code). */
export function OrderPrint({ id, slip }: { id: string; slip: boolean }) {
  const r = useData<Full>(`/admin/orders/${id}`); const store = useDocStore(); const o = r.data; const a = o?.addresses.find((x) => x.type === 'SHIPPING');
  return <State {...r}>{o && a && <><div className="no-print"><Head title={slip ? `Packing slip ${o.orderNumber}` : `Invoice ${o.orderNumber}`}><Link href={`/orders/${id}`} className="btn btn-outline btn-sm">Back</Link><PrintButton disabled={!store} /></Head></div>
    {store && <InvoiceDoc slip={slip} store={store} logo={docLogo} image={docImage} extra={[o.deliveryMan ? `Delivery man: ${o.deliveryMan.name}${o.deliveryMan.phone ? ` (${o.deliveryMan.phone})` : ''}` : o.packingPartner && `Packing partner: ${o.packingPartner.name}`]} aside={<Qr text={o.orderNumber} />}
      o={{ ...o, paidInAdvance: o.money.verifiedAdvances, shipTo: { name: a.fullName, phone: a.phone, lines: [[a.line1, a.line2], [a.area, a.policeStation && a.policeStation.name !== a.area && `${a.policeStation.name} Police station`, a.city, a.district, a.postcode, 'Bangladesh']].map((l) => l.filter(Boolean).join(', ')).filter(Boolean) } }} />}</>}</State>;
}
