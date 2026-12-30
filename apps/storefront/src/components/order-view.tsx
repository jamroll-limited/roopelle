'use client';
import { invoiceCode, InvoiceDoc, printReady, type DocStore } from '@roopelle/shared/document';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import type { CartDTO } from '@roopelle/shared';
import { Check, ChevronUp, Clock, Copy, CreditCard, Download, Mail, MapPin, MessageSquare, Package, ShieldCheck, Truck, X } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { trackPurchase } from '@/lib/tracking';
import { Logo } from './design-icons';
import { useStore } from './store-provider';

export const statusLabel = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
export interface OrderDTO {
  id: string; orderNumber: string; invoiceNumber: number | null; confirmedAt: string | null; deliveryDate: string | null; outcomeTotal: string | null; /** Verified Advances. */ paidInAdvance: string; email: string | null; status: string; paymentStatus: string; paymentMethod: string; placedAt: string; customerNote: string | null;
  subtotal: string; discountTotal: string; couponCode: string | null; autoDiscountName: string | null; autoDiscountTotal: string | null; shippingTotal: string; shippingMethodName: string | null; packagingName: string | null; packagingTotal: string; grandTotal: string;
  items: { id: string; variantId: string | null; sku?: string | null; productName: string; variantName: string | null; imageUrl: string | null; quantity: number; unitPrice: string; lineTotal: string }[];
  addresses: { type: string; fullName: string; phone: string; line1: string; area: string | null; district: string }[];
  /** Only on a single order that was paid online: what the gateway reported. */
  onlinePayment?: { transactionId: string | null; cardType: string | null } | null;
}
export type StoreInfo = DocStore & { email: string };
interface Props { number: string; payment?: string; store: StoreInfo; /** Delivery time per Zone name. */ days: Record<string, string> }

type Outcome = 'thanks' | 'paid' | 'unpaid' | 'checking' | 'closed';
/** Which screen an order gets. "unpaid" means the gateway attempt ended; an attempt still open is "checking", because the money may yet arrive. */
function outcome(o: OrderDTO): Outcome {
  const online = o.paymentMethod !== 'cod'; const ended = o.status === 'CANCELLED' || o.status === 'REJECTED';
  if (online && o.paymentStatus === 'FAILED') return 'unpaid';
  if (ended || /REFUNDED/.test(o.paymentStatus)) return 'closed';
  if (!online) return 'thanks';
  return o.paymentStatus === 'PAID' ? 'paid' : 'checking';
}
const when = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Dhaka' }).replace(/ (am|pm)$/, (m) => m.toUpperCase());
const free = (v: string) => (toMinor(v) === 0 ? 'Free' : formatBDT(v));
const methodText = (o: OrderDTO) => {
  if (o.paymentMethod === 'cod') return 'Cash on delivery';
  const base = o.paymentMethod === 'paystation' ? 'PayStation' : o.paymentMethod === 'sslcommerz' ? 'SSL Commerz' : 'Online payment';
  return `${base}${o.onlinePayment?.cardType ? ` (${o.onlinePayment.cardType})` : ''}`;
};
const shipTo = (o: OrderDTO) => o.addresses.find((x) => x.type === 'SHIPPING');
function totals(o: OrderDTO): [string, string][] {
  const auto = toMinor(o.autoDiscountTotal ?? '0'); const rest = toMinor(o.discountTotal) - auto;
  return [['Subtotal', formatBDT(o.subtotal)], ...(auto > 0 ? [[`Discount: ${o.autoDiscountName}`, `−${formatBDT(fromMinor(auto))}`] as [string, string]] : []), ...(rest > 0 ? [[auto > 0 ? 'Coupon' : 'Discount', `−${formatBDT(fromMinor(rest))}`] as [string, string]] : []),
    [`Shipping${o.shippingMethodName ? ` (${o.shippingMethodName})` : ''}`, free(o.shippingTotal)], ...(o.packagingName ? [[`Packaging: ${o.packagingName}`, free(o.packagingTotal)] as [string, string]] : [])];
}

const TONE = { ok: ['bg-[#e3f5ea]', 'bg-[#1aa04b]', Check], bad: ['bg-soft', 'bg-brand', X], wait: ['bg-mist', 'bg-body', Clock] } as const;
function Head({ tone, title, children, label, number }: { tone: keyof typeof TONE; title: string; children: React.ReactNode; label: string; number: string }) {
  const { notify } = useStore(); const [ring, dot, Icon] = TONE[tone];
  return <div className="text-center"><span aria-hidden className={`mx-auto grid size-20 place-items-center rounded-full ${ring}`}><span className={`grid size-13 place-items-center rounded-full text-white ${dot}`}><Icon size={26} strokeWidth={2.5} /></span></span>
    <h1 className="mt-4 text-[clamp(26px,4vw,34px)] leading-tight font-semibold text-balance" data-testid="order-heading">{title}</h1><p className="mx-auto mt-2 max-w-[46ch] text-pretty">{children}</p>
    <p className="mt-4 inline-flex min-h-9 items-center gap-1.5 rounded-full bg-soft pr-1.5 pl-4 text-sm">{label}: <b className="font-semibold text-brand-dark">#<span data-testid="order-number">{number}</span></b><button type="button" aria-label={`Copy ${label.toLowerCase()}`} className="grid size-7 place-items-center rounded-full bg-white text-brand hover:text-brand-dark" onClick={() => navigator.clipboard.writeText(number).then(() => notify('Copied'), () => notify('Could not copy'))}><Copy size={14} aria-hidden /></button></p></div>;
}
function Facts({ title, rows }: { title: string; rows: [string, React.ReactNode][] }) {
  return <section className="mt-7 bg-mist p-5"><h2 className="mb-3 text-lg font-medium">{title}</h2><dl className="grid gap-3">{rows.map(([l, v]) => <div key={l} className="flex justify-between gap-6"><dt className="shrink-0">{l}</dt><dd className="min-w-0 text-right font-medium break-words text-ink">{v}</dd></div>)}</dl></section>;
}
const Note = ({ icon: Icon, title, children }: { icon: typeof Truck; title: string; children: React.ReactNode }) => <div className="mt-6 flex items-center gap-4 border border-line p-4"><Icon size={22} strokeWidth={1.75} aria-hidden className="shrink-0 text-brand" /><div><p className="font-medium text-ink">{title}</p><p className="text-sm">{children}</p></div></div>;
const Actions = ({ children }: { children: React.ReactNode }) => <div className="mt-6 grid gap-3 sm:grid-cols-2">{children}</div>;
const OUTLINE = 'btn border-2 border-brand bg-white! text-brand! hover:bg-soft!';

function Summary({ o }: { o: OrderDTO }) {
  return <details open className="group mt-7 bg-mist p-5" data-testid="order-summary"><summary className="flex cursor-pointer list-none items-center justify-between [&::-webkit-details-marker]:hidden"><h2 className="text-lg font-medium">Order Summary</h2><ChevronUp size={18} aria-hidden className="transition-transform group-not-open:rotate-180" /></summary>
    <ul className="mt-3">{o.items.map((i) => <li key={i.id} className="flex items-center gap-3 border-b border-line py-3"><span className="relative size-12 shrink-0 bg-white">{i.imageUrl && <Image src={i.imageUrl} alt="" fill sizes="48px" className="object-contain" />}</span><span className="min-w-0 flex-1"><span className="block text-ink">{i.productName}{i.variantName && ` (${i.variantName})`}</span><span className="text-sm">Qty: {i.quantity}</span></span><span className="font-medium text-ink tabular-nums">{formatBDT(i.lineTotal)}</span></li>)}</ul>
    <dl className="grid gap-2 border-b border-line py-3">{totals(o).map(([l, v]) => <div key={l} className="flex justify-between gap-4"><dt>{l}</dt><dd className={`font-medium tabular-nums ${v === 'Free' ? 'text-ok' : 'text-ink'}`}>{v}</dd></div>)}</dl>
    <p className="flex items-baseline justify-between pt-3 text-ink"><span>Total</span><span className="text-xl font-semibold text-brand-dark tabular-nums">{formatBDT(o.grandTotal)}</span></p></details>;
}
function Delivery({ o }: { o: OrderDTO }) {
  const a = shipTo(o); const area = a && [a.area, a.district].filter(Boolean).join(', ');
  const rows: [typeof Truck, string, React.ReactNode][] = [];
  if (a) rows.push([MapPin, 'Shipping to', [a.fullName, a.line1, a.area, a.district, a.phone].filter(Boolean).map((x, i) => <span key={i} className="block">{x}</span>)]);
  rows.push([CreditCard, 'Payment method', methodText(o)]);
  if (o.shippingMethodName) rows.push([Truck, 'Delivery', [o.shippingMethodName, area].filter(Boolean).join(' — ')]);
  if (o.packagingName) rows.push([Package, 'Packaging', o.packagingName]);
  if (o.customerNote) rows.push([MessageSquare, 'Order note', <span key="n" className="whitespace-pre-wrap">{o.customerNote}</span>]);
  return <section className="mt-4 bg-mist p-5" data-testid="delivery-details"><h2 className="mb-4 text-lg font-medium">Delivery Details</h2><dl className="grid gap-4">{rows.map(([Icon, l, v]) => <div key={l} className="grid grid-cols-[20px_1fr] gap-x-3"><Icon size={18} strokeWidth={1.75} aria-hidden className="mt-0.5 text-brand" /><dt className="font-medium text-ink">{l}</dt><dd className="col-start-2 min-w-0 text-[15px] leading-6 break-words">{v}</dd></div>)}</dl></section>;
}

/** The printable invoice. It exists only while printing; the print rules in globals.css hide everything else on the page. */
function Invoice({ o, store, estimate, onDone }: { o: OrderDTO; store: StoreInfo; estimate?: string; onDone: () => void }) {
  const a = shipTo(o); const name = o.invoiceNumber !== null ? invoiceCode(o.invoiceNumber, o.confirmedAt ?? o.placedAt) : o.orderNumber;
  useEffect(() => {
    const title = document.title; document.title = `Invoice-${name}`; // browsers use it as the PDF's file name
    window.addEventListener('afterprint', onDone); const t = setTimeout(() => void printReady(), 50);
    return () => { clearTimeout(t); window.removeEventListener('afterprint', onDone); document.title = title; };
  }, [name, onDone]);
  return <div data-invoice="" className="hidden print:block"><InvoiceDoc store={store} logo={<Logo />} estimate={estimate} image={(u) => (u.startsWith('/') ? `/_next/image?url=${encodeURIComponent(u)}&w=96&q=75` : u)} o={{ ...o, items: o.items.map((i) => ({ ...i, sku: null })), shipTo: { name: a?.fullName ?? '', phone: a?.phone ?? '', lines: a ? [a.line1, [a.area, a.district, 'Bangladesh'].filter(Boolean).join(', ')] : [] } }} /></div>;
}

function Unpaid({ o, payment, store }: { o: OrderDTO; payment?: string; store: StoreInfo }) {
  const { setCart, notify } = useStore(); const router = useRouter(); const [busy, setBusy] = useState(false);
  // Checkout emptied the cart and this order is closed, so trying again means a new order. Only what is missing is added, so a second press never doubles the items.
  const restore = async (to: string) => {
    setBusy(true);
    try {
      let cart = await api<CartDTO>('/cart'); const problems: string[] = [];
      for (const i of o.items) {
        const missing = i.quantity - (cart.items.find((x) => x.variantId === i.variantId)?.quantity ?? 0);
        if (!i.variantId) problems.push(`${i.productName} is no longer available`);
        else if (missing > 0) try { cart = await api<CartDTO>('/cart/items', 'POST', { variantId: i.variantId, quantity: missing }); } catch (e) { problems.push(`${i.productName}: ${(e as Error).message}`); }
      }
      setCart(cart); if (problems.length) notify(problems.join('. '));
      router.push(problems.length ? '/cart' : to); // the cart page shows what is left before paying
    } catch (e) { notify((e as Error).message); setBusy(false); }
  };
  const failed = payment === 'failed';
  return <><Head tone="bad" title={failed ? 'Payment Failed' : 'Payment Cancelled'} label="Reference" number={o.orderNumber}>Your payment was not completed and you have not been charged. Don’t worry, we can put your items back in your cart.</Head>
    <Facts title="Payment Details" rows={[['Attempted On', when(o.placedAt)], ['Payment Method', methodText(o)], ['Amount', formatBDT(o.grandTotal)], ['Status', <span key="s" className="text-brand-dark">{failed ? 'Failed' : 'Cancelled'}</span>]]} />
    <section className="mt-6"><h2 className="mb-3 text-lg font-medium">What you can do</h2><ul className="grid gap-2.5">{['Try again with the same or a different card', 'Choose another payment method, such as Cash on delivery', 'Contact our support team if the problem continues'].map((x) => <li key={x} className="flex items-start gap-3"><span aria-hidden className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-soft text-brand"><Check size={12} strokeWidth={3} /></span>{x}</li>)}</ul></section>
    <Note icon={ShieldCheck} title="No money has been deducted">If your bank placed a temporary hold, it will be released automatically within 3–7 working days.</Note>
    <Actions><button type="button" className="btn" disabled={busy} onClick={() => restore('/checkout')}>Retry payment</button><button type="button" className={OUTLINE} disabled={busy} onClick={() => restore('/cart')}>Back to cart</button></Actions><Help store={store} /></>;
}
function Help({ store }: { store: StoreInfo }) {
  const link = 'text-brand-dark underline';
  return <p className="mt-6 text-center text-sm">Need help? {store.phone && <>Call <a href={`tel:${store.phone}`} className={link}>{store.phone}</a></>}{store.phone && store.email && ' or '}{store.email && <>{store.phone ? 'email' : 'Email'} <a href={`mailto:${store.email}`} className={link}>{store.email}</a></>}{!store.phone && !store.email && <Link href="/contact-us" className={link}>Contact us</Link>}</p>;
}

export function OrderView({ number, payment, store, days }: Props) {
  const { user } = useStore(); const [o, setO] = useState<OrderDTO | null>(null); const [err, setErr] = useState(''); const [printing, setPrinting] = useState(false); const [checking, setChecking] = useState(false); const printed = useCallback(() => setPrinting(false), []);
  const load = useCallback((check = false) => {
    const t = sessionStorage.getItem(`order:${number}`);
    const qs = new URLSearchParams();
    if (t) qs.set('token', t);
    if (check) qs.set('check', '1');
    const q = qs.toString();
    return api<OrderDTO>(`/orders/${encodeURIComponent(number)}${q ? `?${q}` : ''}`).then(setO, (e: Error) => setErr(e.message));
  }, [number]);
  useEffect(() => { void load(payment === 'pending'); }, [load, payment]);
  // The gateway can confirm a little after the customer is back: ask the server to check PayStation for two minutes, then "Check again" is left.
  const waiting = !!o && outcome(o) === 'checking';
  useEffect(() => {
    if (!waiting) return;
    let left = 12; const t = setInterval(() => { if (left-- > 0) void load(true); else clearInterval(t); }, 10_000);
    return () => clearInterval(t);
  }, [waiting, load]);
  useEffect(() => {
    if (!o) return;
    const k = outcome(o);
    if (k !== 'thanks' && k !== 'paid') return;
    const recent = Date.now() - Date.parse(o.placedAt) < 24 * 3600_000;
    if (!recent && payment !== 'success') return;
    trackPurchase({
      orderNumber: o.orderNumber,
      grandTotal: o.grandTotal,
      shippingTotal: o.shippingTotal,
      discountTotal: o.discountTotal,
      couponCode: o.couponCode,
      paymentMethod: o.paymentMethod,
      items: o.items.map((i, index) => ({
        id: i.sku || i.variantId || i.id,
        name: i.productName,
        variant: i.variantName,
        price: Number(i.unitPrice),
        quantity: i.quantity,
        index,
      })),
    });
  }, [o, payment]);
  if (err) return <div className="py-12 text-center"><h1 className="h-page mb-4">We can’t show this order</h1><p className="mb-6">{err}. Sign in to the account that placed it, or track it with your order number and the email or mobile number you used.</p><Link href="/track-order" className="btn">Track order</Link></div>;
  if (!o) return <div aria-busy className="mx-auto h-96 max-w-[640px] animate-pulse bg-soft" />;

  const kind = outcome(o); const isNew = o.status === 'PENDING'; const a = shipTo(o);
  const orders = <Link href={user ? '/account' : '/track-order'} className="btn">{user ? 'View my orders' : 'Track my order'}</Link>; const shop = <Link href="/shop" className={OUTLINE}>Continue shopping</Link>;
  const status = <>Order status: <b className="font-semibold text-ink">{statusLabel(o.status)}</b></>;
  const estimate = isNew && o.shippingMethodName ? days[o.shippingMethodName] : undefined;
  return <><div className="mx-auto max-w-[640px] bg-white p-5 shadow-[0_4px_28px_rgb(13_12_29/.09)] sm:p-8 print:hidden">
    {kind === 'unpaid' && <Unpaid o={o} payment={payment} store={store} />}
    {kind === 'paid' && <><Head tone="ok" title="Payment Successful!" label="Order ID" number={o.orderNumber}>{isNew ? <>Thank you for shopping with {store.name}. Your order has been placed{o.email && ' and a confirmation has been sent to your email'}.</> : status}</Head>
      <Facts title="Order Details" rows={[['Order Date', when(o.placedAt)], ['Payment Method', methodText(o)], ...(o.onlinePayment?.transactionId ? [['Transaction ID', o.onlinePayment.transactionId] as [string, string]] : []), ...(a ? [['Delivery Address', [a.line1, a.area, a.district].filter(Boolean).join(', ')] as [string, string]] : []), ...(o.shippingMethodName ? [['Delivery', o.shippingMethodName] as [string, string]] : []), ['Amount Paid', <span key="p" className="text-lg font-semibold text-brand-dark">{formatBDT(o.grandTotal)}</span>]]} />
      <Summary o={o} />
      {estimate && <Note icon={Truck} title={`Estimated delivery: ${estimate}`}>You can follow your order at any time with its order number.</Note>}
      <Actions>{orders}{shop}</Actions>
      <div className="mt-3"><button type="button" className={`${OUTLINE} w-full`} onClick={() => setPrinting(true)}><Download size={16} aria-hidden />Download invoice</button></div></>}
    {kind === 'checking' && <><Head tone="wait" title="Payment not confirmed yet" label="Order ID" number={o.orderNumber}>We’re waiting for your payment to be confirmed. If you have just paid, this can take a few minutes. Please don’t pay again yet.</Head>
      <Facts title="Payment Details" rows={[['Attempted On', when(o.placedAt)], ['Payment Method', methodText(o)], ['Amount', formatBDT(o.grandTotal)], ['Status', 'Waiting for confirmation']]} /><Actions><button type="button" className="btn" disabled={checking} onClick={() => { setChecking(true); void load(true).finally(() => setChecking(false)); }}>{checking ? 'Checking…' : 'Check again'}</button>{shop}</Actions><Help store={store} /></>}
    {(kind === 'thanks' || kind === 'closed') && <>{kind === 'thanks'
      ? <Head tone="ok" title="Thank you for your order!" label="Order number" number={o.orderNumber}>{isNew ? 'Your order has been received and is being processed' : status}</Head>
      : <Head tone="bad" title={/REFUNDED/.test(o.paymentStatus) ? 'Order refunded' : `Order ${o.status.toLowerCase()}`} label="Order number" number={o.orderNumber}>{o.paymentStatus === 'PAID' ? 'We received your payment, but this order is closed. Please contact us about your refund.' : /REFUNDED/.test(o.paymentStatus) ? `Payment: ${statusLabel(o.paymentStatus)}` : 'This order is closed and will not be delivered.'}</Head>}
      {kind === 'thanks' && isNew && o.email && <p className="mt-3 flex flex-wrap items-center justify-center gap-x-2 text-sm"><Mail size={16} aria-hidden className="text-brand" />Order confirmation sent to <b className="font-medium break-all text-ink">{o.email}</b></p>}
      <Summary o={o} /><Delivery o={o} />
      <div className="mt-6 grid gap-3"><Link href="/shop" className="btn">Continue shopping</Link>{kind === 'thanks' && <button type="button" className={OUTLINE} onClick={() => setPrinting(true)}><Download size={16} aria-hidden />Download invoice</button>}</div>
      {kind === 'thanks' ? isNew && <p className="mt-5 text-ink">Pay with cash upon delivery.</p> : <Help store={store} />}</>}
  </div>{printing && <Invoice o={o} store={store} estimate={estimate} onDone={printed} />}</>;
}
