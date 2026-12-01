'use client';
import { BD_DISTRICTS } from '@roopelle/shared/bd';
import { BD_AREAS } from '@roopelle/shared/bd-areas';
import { formatBDT } from '@roopelle/shared/money';
import type { CartDTO, CartLineDTO, PaymentMethodDTO } from '@roopelle/shared';
import { Check, X } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { Quantity } from './cart-drawer';
import { Field, Form } from './form';
import { useStore } from './store-provider';

const OTHER = '__other';
const cost = (free: boolean, v: string) => (free ? 'FREE' : formatBDT(v));
const isZero = (v: string) => Number(v) === 0;
const short = (v: string) => formatBDT(v).replace(/\.00$/, '');

function Line({ line, run, busy }: { line: CartLineDTO; run: (p: () => Promise<CartDTO>) => void; busy: boolean }) {
  const opts = Object.entries(line.attributes).map(([k, v]) => `${k}: ${v}`).join(', ');
  return <li className="flex items-center gap-3 border-b border-line py-4" data-testid="checkout-line"><button type="button" disabled={busy} onClick={() => run(() => api<CartDTO>(`/cart/items/${line.id}`, 'DELETE'))} aria-label={`Remove ${line.name}`} className="grid size-8 shrink-0 place-items-center hover:text-brand"><X size={16} aria-hidden /></button><span className="relative size-16 shrink-0 bg-mist">{line.image && <Image src={line.image.url} alt="" fill sizes="64px" className="object-contain mix-blend-multiply" />}</span><div className="min-w-0 flex-1"><Link href={`/product/${line.slug}`} className="leading-5 text-ink hover:text-brand">{line.name}</Link>{opts && <p className="text-sm">{opts}</p>}{line.issue && <p className="text-sm font-semibold text-brand">{line.issue}</p>}<div className="mt-2"><Quantity small value={line.quantity} max={line.maxPurchasable} disabled={busy} onChange={(quantity) => run(() => api<CartDTO>(`/cart/items/${line.id}`, 'PATCH', { quantity }))} label={`Quantity of ${line.name}`} /></div></div><span className="font-semibold text-brand tabular-nums">{formatBDT(line.lineTotal)}</span></li>;
}
/** Sits inside the order form, so Enter must apply the coupon instead of placing the order. */
function Coupon({ cart, setCart }: { cart: CartDTO; setCart: (c: CartDTO) => void }) {
  const [code, setCode] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const run = async (p: () => Promise<CartDTO>) => { setBusy(true); setError(''); try { setCart(await p()); setCode(''); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const apply = () => { if (!code.trim()) { setError('Enter a coupon code'); return; } void run(() => api<CartDTO>('/cart/coupon', 'POST', { code: code.trim() })); };
  return <div className="border-b border-line py-4">{cart.coupon ? <p className="flex items-center justify-between bg-soft px-4 py-1 text-ink"><span>Coupon <b>{cart.coupon.code}</b> applied</span><button type="button" disabled={busy} className="min-h-11 underline" onClick={() => run(() => api<CartDTO>('/cart/coupon', 'DELETE'))}>Remove</button></p> : <><label htmlFor="co-coupon" className="label">Have a coupon code?</label><div className="flex gap-2.5"><input id="co-coupon" className="field" placeholder="Enter coupon code" autoComplete="off" value={code} aria-invalid={!!error} aria-describedby={error ? 'co-coupon-e' : undefined} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } }} /><button type="button" className="btn min-w-22" disabled={busy} onClick={apply}>Apply</button></div></>}{error && <p id="co-coupon-e" role="alert" className="mt-1 text-sm text-brand">{error}</p>}{cart.couponError && <p role="alert" className="mt-1 text-sm text-brand">{cart.couponError}</p>}</div>;
}
function Area({ district, saved }: { district: string; saved?: string }) {
  const list = BD_AREAS[district] ?? []; const known = !saved || list.includes(saved); const [v, setV] = useState(known ? (saved ?? '') : OTHER); const other = v === OTHER;
  return <><Field prefix={other ? '' : 'shippingAddress.'} name={other ? 'areaChoice' : 'area'} label="Area" mark as="select" disabled={!district} value={v} onChange={(e) => setV((e.target as unknown as HTMLSelectElement).value)}><option value="" disabled>{district ? 'Select area' : 'Select a district first'}</option>{list.map((a) => <option key={a}>{a}</option>)}<option value={OTHER}>Other area</option></Field>{other && <div className="sm:col-span-2"><Field prefix="shippingAddress." name="area" label="Area name" mark defaultValue={known ? '' : saved} /></div>}</>;
}
export function CheckoutView() {
  const { cart, ready, user, setCart, refresh, notify } = useStore(); const router = useRouter();
  const [methods, setMethods] = useState<PaymentMethodDTO[] | null>(null); const [methodError, setMethodError] = useState(''); const [pay, setPay] = useState(''); const [saved, setSaved] = useState<Record<string, string>[] | null>(null); const [placed, setPlaced] = useState(false); const [pending, setPending] = useState(0); const [chosen, setChosen] = useState<{ district?: string; packagingOptionId?: string; shippingMethodId?: string }>({}); const queue = useRef(Promise.resolve()); const waiting = useRef(0);
  useEffect(() => { api<PaymentMethodDTO[]>('/checkout/payment-methods').then((m) => { setMethods(m); setPay(m.find((x) => x.available)?.id ?? ''); }, (e: Error) => setMethodError(e.message)); }, []);
  useEffect(() => { if (user) api<Record<string, string>[]>('/account/addresses').then(setSaved, () => setSaved([])); }, [user]);
  // Saved addresses load before the form is shown, so they never replace something already typed.
  if (!ready || placed || (user && !saved)) return <div aria-busy className="h-96 animate-pulse bg-mist" />;
  if (!cart?.items.length) return <div className="py-12 text-center"><p className="mb-6 text-lg text-ink">Your cart is empty, so there’s nothing to check out yet.</p><Link href="/shop" className="btn">Browse products</Link></div>;
  // Cart changes are sent one after another, so a slow earlier answer can never overwrite a later choice.
  const run = (p: () => Promise<CartDTO>) => { setPending(++waiting.current); queue.current = queue.current.then(p).then(setCart, (e: Error) => notify(e.message)).then(() => { setPending(--waiting.current); if (!waiting.current) setChosen({}); }); };
  // A choice shows at once; the server's answer then replaces it.
  const ship = (b: typeof chosen) => { setChosen((c) => ({ ...c, ...b })); run(() => api<CartDTO>('/cart/shipping', 'PUT', b)); }; const busyCart = pending > 0;
  const option = cart.shippingOptions.find((o) => o.id === (chosen.shippingMethodId ?? cart.selectedShippingMethodId)); const def = saved?.find((a) => a.isDefaultShipping) ?? saved?.[0]; const pack = cart.packagingOptions.find((p) => p.id === (chosen.packagingOptionId ?? cart.selectedPackagingId)); const district = chosen.district ?? cart.district ?? ''; const codBlocked = option?.codAllowed === false;
  const row = (l: string, v: string, id: string) => <div className="flex justify-between gap-4 py-2"><dt>{l}</dt><dd className="font-semibold text-brand tabular-nums" data-testid={id}>{v}</dd></div>;
  return (
    <Form className="checkout grid gap-6 lg:grid-cols-2" onSubmit={async (v) => {
      if (!option) throw new RequestError(400, 'Choose a district so we can calculate delivery.');
      if (pay === 'cod' && codBlocked) throw new RequestError(400, 'Cash on delivery is not available for this delivery. Choose another payment method.');
      try {
        const get = (k: string) => v[`shippingAddress.${k}`];
        const r = await api<{ orderNumber: string; accessToken: string; redirectUrl: string | null }>('/checkout', 'POST', { email: v.email, phone: get('phone'), shippingAddress: { fullName: get('fullName'), phone: get('phone'), line1: get('line1'), area: get('area'), district }, shippingMethodId: option.id, packagingOptionId: pack?.id, paymentMethod: pay, customerNote: v.customerNote, saveAddress: v.saveAddress === 'on', marketingConsent: v.marketingConsent === 'on', acceptTerms: v.acceptTerms === 'on', expectedTotal: cart.grandTotal });
        setPlaced(true);
        sessionStorage.setItem(`order:${r.orderNumber}`, r.accessToken); // lets a guest see this confirmation in this tab only
        if (r.redirectUrl) { window.location.assign(r.redirectUrl); return; }
        await refresh(); router.replace(`/order/${r.orderNumber}`);
      } catch (e) { if ((e as RequestError).status === 409) await refresh(); throw e; }
    }}>{({ busy, error }) => <>
      <div className="card">
        <section aria-labelledby="co-d"><div className="mb-5 flex flex-wrap items-baseline justify-between gap-2"><h2 id="co-d" className="co-h">Delivery Address</h2>{!user && <p className="text-sm">Have an account? <Link href="/my-account?next=/checkout" className="text-brand underline">Sign in</Link></p>}</div>
          <div className="grid gap-x-5 gap-y-5 sm:grid-cols-2"><Field prefix="shippingAddress." name="fullName" label="Full Name" mark placeholder="Enter your full name" autoComplete="name" defaultValue={def?.fullName ?? user?.name} /><Field prefix="shippingAddress." name="phone" label="Mobile Number" mark type="tel" inputMode="tel" autoComplete="tel" placeholder="01712-345678" defaultValue={def?.phone ?? user?.phone ?? ''} /><div className="sm:col-span-2"><Field name="email" label="Email" optional type="email" autoComplete="email" placeholder="Enter your email" defaultValue={user?.email} /></div><div className="sm:col-span-2"><Field prefix="shippingAddress." name="line1" label="Street address" mark placeholder="House, road and other details" autoComplete="street-address" defaultValue={def?.line1} /></div>
            <Field prefix="shippingAddress." name="district" label="District" mark as="select" value={district} onChange={(e) => ship({ district: (e.target as unknown as HTMLSelectElement).value })}><option value="" disabled>Select district</option>{BD_DISTRICTS.map((d) => <option key={d}>{d}</option>)}</Field><Area key={district} district={district} saved={def && def.district === district ? def.area : undefined} />
            <div className="sm:col-span-2"><Field name="customerNote" label="Order note" optional as="textarea" placeholder="Notes about your order, e.g. special delivery instructions" /></div></div>
          {user && <label className="mt-4 flex items-start gap-3"><input type="checkbox" name="saveAddress" className="tick" />Save this address to my account</label>}
          <label className="mt-4 flex items-start gap-3 leading-6"><input type="checkbox" name="marketingConsent" className="tick" /><span>If you check this box, you are giving us permission to save some of your details into a contact list. You may receive email messages containing information of commercial or promotional nature concerning this store. Personal data collected: email address and name. <span className="text-sm">(optional)</span></span></label></section>
        {cart.packagingOptions.length > 0 && <fieldset className="mt-9"><legend className="co-h mb-5">Choose Your Packaging</legend><div className="grid gap-5">{cart.packagingOptions.map((p) => { const on = p.id === pack?.id; return <label key={p.id} className={`flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-3 rounded border p-4 sm:flex-nowrap ${on ? 'border-[#e5c3cb] bg-soft' : 'border-line bg-mist'}`}><input type="radio" name="packaging" className="radio" checked={on} aria-label={p.name} onChange={() => ship({ packagingOptionId: p.id })} />{p.imageUrl && <Image src={p.imageUrl} alt="" width={64} height={64} className="size-16 object-contain mix-blend-multiply" />}<span className="min-w-0 flex-1"><span className="block text-ink">{p.name}</span><span className="block text-lg font-medium text-brand">{cost(isZero(p.cost), p.cost)}</span>{p.freeOverAmount && !isZero(p.price) && <span className="block text-sm text-brand">FREE on <b>{short(p.freeOverAmount)}</b> +</span>}</span>{p.features.length > 0 && <span className="grid w-full gap-1 border-line text-sm sm:w-auto sm:border-l sm:pl-4">{p.features.map((f) => <span key={f} className="flex items-center gap-2"><Check size={14} strokeWidth={3} aria-hidden className="shrink-0 text-brand" />{f}</span>)}</span>}</label>; })}</div></fieldset>}
      </div>
      <div className="card">
        <section aria-labelledby="co-o"><div className="flex items-baseline justify-between"><h2 id="co-o" className="co-h font-semibold">Your Order</h2><span className="text-brand">{cart.itemCount} {cart.itemCount === 1 ? 'item' : 'items'}</span></div>
          <ul>{cart.items.map((i) => <Line key={i.id} line={i} run={run} busy={busyCart} />)}</ul>{cart.issues.map((x) => <p key={x} role="alert" className="mt-2 text-brand">{x}</p>)}
          <Coupon cart={cart} setCart={setCart} />
          <dl className="py-3">{row(`Subtotal (${cart.itemCount} ${cart.itemCount === 1 ? 'product' : 'products'})`, formatBDT(cart.subtotal), 'subtotal')}{cart.coupon && row(`Coupon ${cart.coupon.code}`, cart.coupon.freeShipping ? 'Free delivery' : `−${formatBDT(cart.discountTotal)}`, 'discount')}{row('Shipping', cart.shippingTotal === null ? 'Choose a district' : cost(isZero(cart.shippingTotal), cart.shippingTotal), 'shipping')}{pack && row(`Packaging: ${pack.name}`, cost(isZero(cart.packagingTotal), cart.packagingTotal), 'packaging')}</dl>
          <p className="flex items-baseline justify-between border-y border-line py-4 text-lg text-ink" aria-live="polite"><span>Total</span><span className="text-2xl font-semibold text-brand tabular-nums" data-testid="total">{formatBDT(cart.grandTotal)}</span></p></section>
        {cart.deliveryZones.length > 0 && <section aria-labelledby="co-c" className="border-b border-line py-6"><h2 id="co-c" className="co-h mb-3">Delivery Charge</h2><ul>{cart.deliveryZones.map((z) => <li key={z.id} className={`flex min-h-10 items-center gap-4 pl-3 ${z.isSelected ? 'text-brand' : ''}`}><span className="flex-1">{z.name}{z.isSelected && <span className="sr-only"> (selected)</span>}</span><span className="font-semibold tabular-nums">{cost(z.isFree, z.cost)}</span><span aria-hidden className={`radio ${z.isSelected ? 'radio-on' : ''}`} /></li>)}</ul>{cart.shippingOptions.length > 1 && <fieldset className="mt-3 bg-mist p-3"><legend className="sr-only">Delivery method</legend>{cart.shippingOptions.map((o) => <label key={o.id} className="flex min-h-10 items-center gap-4"><span className="flex-1">{o.name}{o.estimatedDays && `, ${o.estimatedDays}`}</span><span className="font-semibold">{cost(o.isFree, o.cost)}</span><input type="radio" name="shippingMethod" className="radio" checked={o.id === option?.id} onChange={() => ship({ shippingMethodId: o.id })} /></label>)}</fieldset>}<p className="mt-2 text-sm">Delivery charge is set automatically once you select your district.{option?.estimatedDays && ` Delivery takes ${option.estimatedDays}.`}</p></section>}
        <fieldset className="border-b border-line py-6"><legend className="co-h float-left mb-3 w-full">Select Payment Method</legend><div className="clear-both">{methodError ? <p role="alert" className="text-brand">{methodError}</p> : !methods ? <div aria-busy className="h-24 animate-pulse bg-mist" /> : methods.map((m) => { const off = !m.available || (m.id === 'cod' && codBlocked); const on = pay === m.id; return <div key={m.id}><label className={`flex min-h-11 items-center gap-4 pl-3 ${off ? '' : 'cursor-pointer'} ${on ? 'text-brand' : off ? '' : 'text-ink'}`}><span className="flex-1">{m.label}{off && <span className="ml-2 text-sm">({m.available ? 'not available for this delivery' : 'not connected yet'})</span>}</span><input type="radio" name="pay" className="radio" checked={on} disabled={off} aria-label={m.label} onChange={() => setPay(m.id)} /></label>{on && m.description && <p className="mb-2 rounded bg-mist px-3 py-2.5 text-sm">{m.description}</p>}</div>; })}</div></fieldset>
        <label className="flex items-start gap-3 py-5"><input type="checkbox" name="acceptTerms" required className="tick" /><span className="mark">I agree to the {[['Terms', '/terms-and-conditions'], ['Privacy Policy', '/privacy-policy'], ['Return Policy', '/refund-returns']].map(([l, h], i) => <span key={h}>{i === 2 ? ', and ' : i ? ', ' : ''}<Link href={h} target="_blank" className="font-semibold text-ink underline">{l}</Link></span>)}.</span></label>
        {error && <div className="mb-4">{error}</div>}
        <button className="btn btn-lg w-full rounded" disabled={busy || busyCart || !pay}>{busy ? 'Placing order…' : 'Place order'}</button>
      </div></>}
    </Form>
  );
}
