'use client';
import { timeLabel } from '@roopelle/shared/cutoff';
import { formatBDT } from '@roopelle/shared/money';
import type { CartDTO, CartLineDTO, PaymentMethodDTO, PublicCutoffDTO } from '@roopelle/shared';
import { Check, Lock, X } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { getAttribution, identifyUser, trackAddPaymentInfo, trackAddShippingInfo, trackBeginCheckout, type TrackItem } from '@/lib/tracking';
import { Quantity } from './cart-drawer';
import { Field, Form } from './form';
import { AreaPicker } from './location-picker';
import { useStore } from './store-provider';
import { useIncompleteCheckout } from './use-incomplete-checkout';

const cost = (free: boolean, v: string) => (free ? 'FREE' : formatBDT(v));
const isZero = (v: string) => Number(v) === 0;
const short = (v: string) => formatBDT(v).replace(/\.00$/, '');

function Line({ line }: { line: CartLineDTO }) {
  const { setQuantity } = useStore();
  const opts = Object.entries(line.attributes).map(([k, v]) => `${k}: ${v}`).join(', ');
  return <li className="flex items-center gap-3 border-b border-line py-4" data-testid="checkout-line"><button type="button" onClick={() => setQuantity(line.id, 0)} aria-label={`Remove ${line.name}`} className="grid size-8 shrink-0 place-items-center hover:text-brand"><X size={16} aria-hidden /></button><span className="relative size-16 shrink-0 bg-mist">{line.image && <Image src={line.image.url} alt="" fill sizes="64px" className="object-contain mix-blend-multiply" />}</span><div className="min-w-0 flex-1"><Link href={`/product/${line.slug}`} className="leading-5 text-ink hover:text-brand">{line.name}</Link>{opts && <p className="text-sm">{opts}</p>}{line.issue && <p className="text-sm font-semibold text-brand">{line.issue}</p>}<div className="mt-2"><Quantity small value={line.quantity} max={line.maxPurchasable} onChange={(quantity) => setQuantity(line.id, quantity)} label={`Quantity of ${line.name}`} /></div></div><span className="font-semibold text-brand tabular-nums">{formatBDT(line.lineTotal)}</span></li>;
}
/** Sits inside the order form, so Enter must apply the coupon instead of placing the order. */
function Coupon({ cart }: { cart: CartDTO }) {
  const { send } = useStore();
  const [code, setCode] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const run = async (p: () => Promise<CartDTO>) => { setBusy(true); setError(''); try { await send(p); setCode(''); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const apply = () => { if (!code.trim()) { setError('Enter a coupon code'); return; } void run(() => api<CartDTO>('/cart/coupon', 'POST', { code: code.trim() })); };
  return <div className="border-b border-line py-4">{cart.coupon ? <p className="flex items-center justify-between bg-soft px-4 py-1 text-ink"><span>Coupon <b>{cart.coupon.code}</b> applied</span><button type="button" disabled={busy} className="min-h-11 underline" onClick={() => run(() => api<CartDTO>('/cart/coupon', 'DELETE'))}>Remove</button></p> : <><label htmlFor="co-coupon" className="label">Have a coupon code?</label><div className="flex gap-2.5"><input id="co-coupon" className="field" placeholder="Enter coupon code" autoComplete="off" value={code} aria-invalid={!!error} aria-describedby={error ? 'co-coupon-e' : undefined} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } }} /><button type="button" className="btn min-w-22" disabled={busy} onClick={apply}>Apply</button></div></>}{error && <p id="co-coupon-e" role="alert" className="mt-1 text-sm text-brand">{error}</p>}{cart.couponError && <p role="alert" className="mt-1 text-sm text-brand">{cart.couponError}</p>}</div>;
}
/** After the daily cutoff the order is still taken; this only says when work on it starts. Nothing shows if the answer does not come. */
function CutoffNotice() {
  const [cutoff, setCutoff] = useState<PublicCutoffDTO | null>(null);
  useEffect(() => { api<PublicCutoffDTO>('/store/cutoff').then(setCutoff, () => undefined); }, []);
  return cutoff?.enabled && cutoff.locked ? <p role="status" className="mb-4 bg-soft px-4 py-3 text-sm text-ink" data-testid="cutoff-notice">You can order at any time. Orders placed now are processed when our team is back at {timeLabel(cutoff.reopenTime)}.</p> : null;
}
export function CheckoutView() {
  // Once the order is placed the form stays as it was until the next page is ready: an emptied, shorter page would jump to the footer.
  const store = useStore(); const { ready, user, pending, adding, send, refresh, notify } = store; const router = useRouter(); const [placed, setPlaced] = useState<CartDTO | null>(null); const cart = placed ?? store.cart;
  const [methods, setMethods] = useState<PaymentMethodDTO[] | null>(null); const [methodError, setMethodError] = useState(''); const [pay, setPay] = useState(''); const [saved, setSaved] = useState<Record<string, string>[] | null>(null); const [picked, setPicked] = useState<{ district?: string; policeStationId?: string; packagingOptionId?: string }>({});
  const trackedCheckout = useRef(false);
  const lastShippingTier = useRef('');
  const lastPaymentTracked = useRef('');
  const toItems = (c: CartDTO): TrackItem[] => c.items.map((i, index) => ({ id: i.sku || i.variantId || i.productId, name: i.name, variant: i.variantName, price: Number(i.unitPrice), quantity: i.quantity, index }));
  // A choice shows at once; when the server has answered, its cart replaces it.
  const chosen = pending > 0 ? picked : {};
  useEffect(() => { api<PaymentMethodDTO[]>('/checkout/payment-methods').then((m) => { setMethods(m); setPay((m.find((x) => x.id === 'cod' && x.available) ?? m.find((x) => x.available))?.id ?? ''); }, (e: Error) => setMethodError(e.message)); }, []);
  useEffect(() => { if (user) api<Record<string, string>[]>('/account/addresses').then(setSaved, () => setSaved([])); }, [user]);
  useEffect(() => {
    if (!ready || !cart?.items.length || trackedCheckout.current) return;
    trackedCheckout.current = true;
    trackBeginCheckout(toItems(cart), Number(cart.grandTotal), cart.coupon?.code);
  }, [ready, cart]);
  useEffect(() => {
    const zone = cart?.delivery?.zone;
    if (!cart?.items.length || !zone || lastShippingTier.current === zone) return;
    lastShippingTier.current = zone;
    trackAddShippingInfo(toItems(cart), Number(cart.grandTotal), zone, cart.coupon?.code);
  }, [cart]);
  const district = chosen.district ?? cart?.district ?? ''; const policeStationId = chosen.policeStationId ?? cart?.policeStationId ?? '';
  const codBlocked = cart?.delivery?.codAllowed === false;
  useEffect(() => {
    if (!codBlocked || pay !== 'cod' || !methods) return;
    const alt = methods.find((x) => x.id !== 'cod' && x.available);
    setPay(alt?.id ?? '');
  }, [codBlocked, pay, methods]);
  const draft = useIncompleteCheckout(cart, { district, policeStationId, packagingOptionId: chosen.packagingOptionId ?? cart?.selectedPackagingId ?? undefined, paymentMethod: pay });
  // Saved addresses load before the form is shown, so they never replace something already typed.
  if (!ready || (user && !saved) || (adding > 0 && !cart?.items.length)) return <div aria-busy className="h-96 animate-pulse bg-mist" />;
  if (!cart?.items.length) return <div className="py-12 text-center"><p className="mb-6 text-lg text-ink">Your cart is empty, so there’s nothing to check out yet.</p><Link href="/shop" className="btn">Browse products</Link></div>;
  const ship = (b: typeof picked, body: object = b) => { setPicked({ ...chosen, ...b }); send(() => api<CartDTO>('/cart/shipping', 'PUT', body)).catch((e: Error) => notify(e.message)); }; const busyCart = pending > 0;
  const def = saved?.find((a) => a.isDefaultShipping) ?? saved?.[0]; const pack = cart.packagingOptions.find((p) => p.id === (chosen.packagingOptionId ?? cart.selectedPackagingId));
  const row = (l: string, v: string, id: string) => <div className="flex justify-between gap-4 py-2"><dt>{l}</dt><dd className="font-semibold text-brand tabular-nums" data-testid={id}>{v}</dd></div>;
  return (
    <div ref={draft.box} onInput={draft.onInput}><Form className="checkout grid gap-6 lg:grid-cols-2" onSubmit={async (v) => {
      if (!district) throw new RequestError(400, 'Choose a district so we can calculate delivery.');
      if (!policeStationId || !v['shippingAddress.area']) throw new RequestError(400, 'Choose your area so we can calculate delivery.');
      if (pay === 'cod' && codBlocked) throw new RequestError(400, 'Cash on delivery is not available for this delivery. Choose another payment method.');
      try {
        const get = (k: string) => v[`shippingAddress.${k}`];
        identifyUser({ email: v.email, phone: get('phone'), name: get('fullName') });
        if (pay && lastPaymentTracked.current !== pay) {
          lastPaymentTracked.current = pay;
          trackAddPaymentInfo(toItems(cart), Number(cart.grandTotal), pay, cart.coupon?.code);
        }
        const r = await api<{ orderNumber: string; accessToken: string; redirectUrl: string | null }>('/checkout', 'POST', { email: v.email, phone: get('phone'), shippingAddress: { fullName: get('fullName'), phone: get('phone'), line1: get('line1'), area: get('area'), district, policeStationId }, packagingOptionId: pack?.id, paymentMethod: pay, customerNote: v.customerNote, saveAddress: v.saveAddress === 'on', acceptTerms: v.acceptTerms === 'on', expectedTotal: cart.grandTotal, tracking: getAttribution() });
        draft.stop(); setPlaced(cart);
        sessionStorage.setItem(`order:${r.orderNumber}`, r.accessToken); // lets a guest see this confirmation in this tab only
        if (r.redirectUrl) { window.location.assign(r.redirectUrl); return; }
        void refresh().catch(() => undefined); router.replace(`/order/${r.orderNumber}`);
      } catch (e) { if ((e as RequestError).status === 409) await refresh(); throw e; }
    }}>{({ busy, error }) => <>
      <div className="card">
        <section aria-labelledby="co-d"><div className="mb-5 flex flex-wrap items-baseline justify-between gap-2"><h2 id="co-d" className="co-h">Delivery Address</h2>{!user && <p className="text-sm">Have an account? <Link href="/my-account?next=/checkout" className="text-brand underline">Sign in</Link></p>}</div>
          <div className="grid gap-x-5 gap-y-5 sm:grid-cols-2"><Field prefix="shippingAddress." name="fullName" label="Full Name" mark placeholder="Enter your full name" autoComplete="name" defaultValue={def?.fullName ?? user?.name} /><Field prefix="shippingAddress." name="phone" label="Mobile Number" mark type="tel" inputMode="tel" autoComplete="tel" placeholder="01712-345678" defaultValue={def?.phone ?? user?.phone ?? ''} /><div className="sm:col-span-2"><Field name="email" label="Email" optional type="email" autoComplete="email" placeholder="Enter your email" defaultValue={user?.email ?? ''} /></div><div className="sm:col-span-2"><Field prefix="shippingAddress." name="line1" label="Street address" mark placeholder="House, road and other details" autoComplete="street-address" defaultValue={def?.line1} /></div>
            <AreaPicker prefix="shippingAddress." saved={def && def.district === district ? def.area : undefined} district={district} policeStationId={policeStationId} onChange={(v) => ship(v, v.policeStationId ? { policeStationId: v.policeStationId } : { district: v.district })} />
            <div className="sm:col-span-2"><Field name="customerNote" label="Order note" optional as="textarea" placeholder="Notes about your order, e.g. special delivery instructions" /></div></div>
          {user && <label className="mt-4 flex items-start gap-3"><input type="checkbox" name="saveAddress" className="tick" />Save this address to my account</label>}</section>
        {cart.packagingOptions.length > 0 && <fieldset className="mt-9"><legend className="co-h mb-5">Choose Your Packaging</legend><div className="grid gap-5">{cart.packagingOptions.map((p) => { const on = p.id === pack?.id; return <label key={p.id} className={`flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-3 rounded border p-4 sm:flex-nowrap ${on ? 'border-[#e5c3cb] bg-soft' : 'border-line bg-mist'}`}><input type="radio" name="packaging" className="radio" checked={on} aria-label={p.name} onChange={() => ship({ packagingOptionId: p.id })} />{p.imageUrl && <Image src={p.imageUrl} alt="" width={64} height={64} className="size-16 object-contain mix-blend-multiply" />}<span className="min-w-0 flex-1"><span className="block text-ink">{p.name}</span><span className="block text-lg font-medium text-brand">{cost(isZero(p.cost), p.cost)}</span>{p.freeOverAmount && !isZero(p.price) && <span className="block text-sm text-brand">FREE on <b>{short(p.freeOverAmount)}</b> +</span>}</span>{p.features.length > 0 && <span className="grid w-full gap-1 border-line text-sm sm:w-auto sm:border-l sm:pl-4">{p.features.map((f) => <span key={f} className="flex items-center gap-2"><Check size={14} strokeWidth={3} aria-hidden className="shrink-0 text-brand" />{f}</span>)}</span>}</label>; })}</div></fieldset>}
      </div>
      <div className="card">
        <section aria-labelledby="co-o"><div className="flex items-baseline justify-between"><h2 id="co-o" className="co-h font-semibold">Your Order</h2><span className="text-brand">{cart.itemCount} {cart.itemCount === 1 ? 'item' : 'items'}</span></div>
          <ul>{cart.items.map((i) => <Line key={i.id} line={i} />)}</ul>{cart.issues.map((x) => <p key={x} role="alert" className="mt-2 text-brand">{x}</p>)}
          <Coupon cart={cart} />
          <dl className="py-3">{row(`Subtotal (${cart.itemCount} ${cart.itemCount === 1 ? 'product' : 'products'})`, formatBDT(cart.subtotal), 'subtotal')}{cart.discount && row(`Discount: ${cart.discount.name}`, `−${formatBDT(cart.discount.amount)}`, 'auto-discount')}{cart.coupon && row(`Coupon ${cart.coupon.code}`, cart.coupon.freeShipping ? 'Free delivery' : `−${formatBDT(cart.coupon.discount)}`, 'discount')}{row('Shipping', !policeStationId ? 'Choose an area' : cart.shippingTotal === null ? (busyCart ? 'Calculating…' : 'Not available here') : cost(isZero(cart.shippingTotal), cart.shippingTotal), 'shipping')}{pack && row(`Packaging: ${pack.name}`, cost(isZero(cart.packagingTotal), cart.packagingTotal), 'packaging')}</dl>
          <p className="flex items-baseline justify-between border-y border-line py-4 text-lg text-ink" aria-live="polite"><span>Total</span><span className="text-2xl font-semibold text-brand tabular-nums" data-testid="total">{formatBDT(cart.grandTotal)}</span></p></section>
        {cart.deliveryZones.length > 0 && <section aria-labelledby="co-c" className="border-b border-line py-6"><h2 id="co-c" className="co-h mb-3">Delivery Charge</h2><ul>{cart.deliveryZones.map((z) => <li key={z.id} className={`flex min-h-10 items-center gap-4 pl-3 ${z.isSelected ? 'text-brand' : ''}`}><span className="flex-1">{z.name}{z.isSelected && <span className="sr-only"> (selected)</span>}</span><span className="font-semibold tabular-nums">{cost(z.isFree, z.cost)}</span><span aria-hidden className={`radio ${z.isSelected ? 'radio-on' : ''}`} /></li>)}</ul><p className="mt-2 text-sm">Delivery charge is set automatically from the area you select.{cart.delivery?.estimatedDays && ` Delivery takes ${cart.delivery.estimatedDays}.`}</p></section>}
        <fieldset className="border-b border-line py-6"><legend className="co-h float-left mb-3 w-full">Select Payment Method</legend><div className="clear-both grid gap-2">{methodError ? <p role="alert" className="text-brand">{methodError}</p> : !methods ? <div aria-busy className="h-24 animate-pulse bg-mist" /> : methods.map((m) => { const off = !m.available || (m.id === 'cod' && codBlocked); const on = pay === m.id; return <div key={m.id} className={`rounded border px-3 py-1 transition-colors ${on ? 'border-[#e5c3cb] bg-soft/45' : 'border-transparent'}`}><label className={`flex min-h-11 items-center gap-4 ${off ? '' : 'cursor-pointer'} ${on ? 'font-medium text-brand' : off ? '' : 'text-ink'}`}><span className="flex flex-1 flex-wrap items-center gap-x-2 gap-y-1"><span>{m.label}</span>{m.id === 'paystation' && m.available && <span className="flex flex-wrap gap-1 text-xs font-normal text-body">{['bKash', 'Nagad', 'Rocket', 'Cards'].map((ch) => <span key={ch} className="rounded bg-white px-1.5 py-0.5 text-ink ring-1 ring-line">{ch}</span>)}</span>}{off && <span className="text-sm font-normal">({m.available ? 'not available for this delivery' : 'not connected yet'})</span>}</span><input type="radio" name="pay" className="radio" checked={on} disabled={off} aria-label={m.label} onChange={() => { setPay(m.id); if (lastPaymentTracked.current !== m.id) { lastPaymentTracked.current = m.id; trackAddPaymentInfo(toItems(cart), Number(cart.grandTotal), m.id, cart.coupon?.code); } }} /></label>{on && m.description && <p className="mb-2 rounded bg-mist px-3 py-2.5 text-sm">{m.description}{m.id === 'paystation' && <span className="mt-1.5 flex items-center gap-1.5 text-xs text-ink"><Lock size={13} aria-hidden className="shrink-0 text-brand" />You will be redirected to PayStation’s secure checkout to complete your payment.</span>}</p>}</div>; })}</div></fieldset>
        <label className="flex items-start gap-3 py-5"><input type="checkbox" name="acceptTerms" required className="tick" /><span className="mark">I agree to the {[['Terms', '/terms-and-conditions'], ['Privacy Policy', '/privacy-policy'], ['Return Policy', '/refund-returns']].map(([l, h], i) => <span key={h}>{i === 2 ? ', and ' : i ? ', ' : ''}<Link href={h} target="_blank" className="font-semibold text-ink underline">{l}</Link></span>)}.</span></label>
        <CutoffNotice />
        {error && <div className="mb-4">{error}</div>}
        <button className="btn btn-lg w-full rounded" disabled={busy || !!placed || busyCart || !pay}>{busy || placed ? (pay === 'paystation' ? 'Redirecting to PayStation…' : 'Placing order…') : pay === 'paystation' ? 'Proceed to PayStation' : 'Place order'}</button>
      </div></>}
    </Form></div>
  );
}
