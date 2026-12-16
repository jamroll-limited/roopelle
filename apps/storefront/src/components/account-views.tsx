'use client';
import { formatBDT } from '@roopelle/shared/money';
import { normalizeBdPhone } from '@roopelle/shared/bd';
import type { ProductCardDTO, SessionUserDTO } from '@roopelle/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { LocationPicker } from './location-picker';
import { statusLabel, type OrderDTO } from './order-view';
import { ProductGrid } from './product-card';
import { useStore } from './store-provider';

export function AuthForms() {
  const { refresh, user } = useStore(); const router = useRouter(); const raw = useSearchParams().get('next') ?? ''; const next = /^\/(?![/\\])/.test(raw) ? raw : '/account'; // same-site paths only
  useEffect(() => { if (user) router.replace(next); }, [user, next, router]);
  const done = async () => { await refresh(); };
  return <div className="grid gap-14 md:grid-cols-2"><section><h2 className="mb-5 text-2xl font-semibold">Login</h2><Form submit="Log in" onSubmit={async (v) => { await api('/auth/login', 'POST', { ...(v.identity.includes('@') ? { email: v.identity } : { phone: v.identity }), password: v.password, remember: v.remember === 'on' }); await done(); }}><Field name="identity" label="Email or mobile number" autoComplete="username" /><Field name="password" label="Password" type="password" autoComplete="current-password" /><div className="flex flex-wrap items-center justify-between"><label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="remember" className="size-5 accent-brand" />Remember me</label><Link href="/forgot-password" className="text-brand underline">Lost your password?</Link></div></Form></section>
    <section><h2 className="mb-5 text-2xl font-semibold">Register</h2><Registration onDone={done} /></section></div>;
}
function Registration({ onDone }: { onDone: () => Promise<void> }) {
  const [phone, setPhone] = useState('');
  return <div className="grid gap-6"><Form submit="Send registration code" onSubmit={async (v) => { await api('/auth/request-otp', 'POST', { phone: v.phone, purpose: 'REGISTRATION' }); setPhone(v.phone); }}><Field name="phone" label="Mobile number" type="tel" autoComplete="tel" /><p>We’ll send a six-digit code to verify your phone. If you have ordered with this number before, those orders will appear in your account.</p></Form>{phone && <Form submit="Create account" onSubmit={async (v) => { await api('/auth/register', 'POST', { ...v, phone }); await onDone(); }}><p role="status">Code sent to {phone}. It expires in 5 minutes. Send another code above if needed.</p><Field name="name" label="Full name" autoComplete="name" /><Field name="email" label="Email" type="email" autoComplete="email" optional /><Field name="code" label="SMS code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} /><Field name="password" label="Password" type="password" autoComplete="new-password" minLength={8} hint="At least 8 characters, with letters and numbers." /></Form>}</div>;
}
export function Forgot() {
  const [phone, setPhone] = useState(''); const [ok, setOk] = useState(false); const [message, setMessage] = useState('');
  if (ok) return <p role="status">Your password is changed and other sessions are signed out. <Link href="/my-account" className="text-brand underline">Log in</Link></p>;
  return <div className="grid gap-8"><Form submit="Send reset code" onSubmit={async (v) => { await api('/auth/request-otp', 'POST', { phone: v.phone, purpose: 'PASSWORD_RESET' }); setPhone(v.phone); }}><Field name="phone" label="Mobile number" type="tel" autoComplete="tel" /><p>Use your registered mobile number. If you only ever ordered as a guest, use the number from your order to set a password for the first time.</p></Form>{phone && <Form submit="Change password" onSubmit={async (v) => { await api('/auth/reset-password-otp', 'POST', { ...v, phone }); setOk(true); }}><p role="status">Code sent to {phone}. It expires in 5 minutes. Send another code above if needed.</p><Field name="code" label="SMS code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} /><Field name="password" label="New password" type="password" autoComplete="new-password" minLength={8} hint="At least 8 characters, with letters and numbers." /></Form>}<details><summary className="cursor-pointer text-brand underline">Reset by email instead</summary><div className="mt-4">{message ? <p role="status">{message}</p> : <Form submit="Send reset link" onSubmit={async (v) => setMessage((await api<{ message: string }>('/auth/forgot-password', 'POST', v)).message)}><Field name="email" label="Email" type="email" autoComplete="email" /></Form>}</div></details></div>;
}
export function Reset() { const token = useSearchParams().get('token') ?? ''; const [ok, setOk] = useState(false); return ok ? <p role="status">Your password is changed. <Link href="/my-account" className="text-brand underline">Log in</Link></p> : <Form submit="Change password" onSubmit={async (v) => { await api('/auth/reset-password', 'POST', { token, password: v.password }); setOk(true); }}><Field name="password" label="New password" type="password" autoComplete="new-password" minLength={8} /></Form>; }
export function Verify() { const token = useSearchParams().get('token') ?? ''; const [m, setM] = useState(''); return m ? <p role="status">{m}</p> : <Form submit="Verify my email" onSubmit={async () => { await api('/auth/verify-email', 'POST', { token }); setM('Your email address is verified.'); }}><p>Confirm that this is your email address.</p></Form>; }
export function Track() {
  const [r, setR] = useState<{ orderNumber: string; status: string; history: { toStatus: string; createdAt: string }[]; shipments: { carrier: string; trackingNumber: string | null; trackingUrl: string | null }[] } | null>(null);
  return <div className="grid gap-10"><Form submit="Track order" onSubmit={async (v) => setR(await api('/orders/track', 'POST', { orderNumber: v.orderNumber, ...(v.contact?.includes('@') ? { email: v.contact } : { phone: v.contact }) }))}><Field name="orderNumber" label="Order number" placeholder="RP-100001" /><Field name="contact" label="Email or mobile number used for the order" autoComplete="email" /></Form>{r && <section aria-live="polite" data-testid="tracking"><h2 className="text-xl font-semibold">{r.orderNumber}: {statusLabel(r.status)}</h2><ol className="mt-4 border-l-2 border-brand pl-5">{r.history.map((h) => <li key={h.createdAt + h.toStatus} className="py-2"><b className="text-ink">{statusLabel(h.toStatus)}</b> <span className="text-sm">{new Date(h.createdAt).toLocaleString('en-GB')}</span></li>)}</ol>{r.shipments.map((s, i) => <p key={i} className="mt-4">{s.carrier} {s.trackingUrl && /^https?:/.test(s.trackingUrl) ? <a className="text-brand underline" href={s.trackingUrl} rel="noopener noreferrer">{s.trackingNumber ?? 'Track parcel'}</a> : s.trackingNumber}</p>)}</section>}</div>;
}
export function Contact() { const [ok, setOk] = useState(false); return ok ? <p role="status">Thank you. We’ll reply within one business day.</p> : <Form submit="Send message" onSubmit={async (v) => { await api('/contact', 'POST', v); setOk(true); }}><Field name="name" label="Full name" autoComplete="name" /><Field name="phone" label="Mobile number" type="tel" autoComplete="tel" /><Field name="email" label="Email" type="email" autoComplete="email" /><Field name="subject" label="Subject" /><Field name="message" label="Message" as="textarea" /></Form>; }
export function WishlistView() {
  const { wishlist, ready } = useStore(); const [items, setItems] = useState<ProductCardDTO[] | null>(null);
  useEffect(() => { if (ready) api<{ items: ProductCardDTO[] }>('/wishlist').then((r) => setItems(r.items), () => setItems([])); }, [ready]);
  if (!items) return <div aria-busy className="h-64 animate-pulse bg-soft" />;
  const shown = items.filter((i) => wishlist.has(i.id));
  return shown.length ? <ProductGrid products={shown} /> : <div className="py-12 text-center"><p className="mb-6 text-lg text-ink">This wishlist is empty.</p><Link href="/shop" className="btn">Browse products</Link></div>;
}
interface Addr { id: string; fullName: string; phone: string; line1: string; district: string; isDefaultShipping: boolean }
function AddressForm({ onSaved }: { onSaved: () => Promise<void> }) {
  const [where, setWhere] = useState({ district: '', policeStationId: '' });
  return <Form submit="Save address" onSubmit={async (v, f) => { await api('/account/addresses', 'POST', { fullName: v.fullName, phone: v.phone, line1: v.line1, district: where.district, policeStationId: where.policeStationId || undefined, isDefaultShipping: v.isDefaultShipping === 'on' }); f.reset(); setWhere({ district: '', policeStationId: '' }); await onSaved(); }}><h2 className="text-xl font-semibold">Add an address</h2><Field name="fullName" label="Full name" autoComplete="name" /><Field name="phone" label="Mobile number" type="tel" /><Field name="line1" label="Address" autoComplete="street-address" /><LocationPicker {...where} onChange={setWhere} /><label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="isDefaultShipping" className="size-5 accent-brand" />Use as my default delivery address</label></Form>;
}
function ProfileForm({ user }: { user: SessionUserDTO }) {
  const { refresh, notify } = useStore();
  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone ?? '');
  const [sent, setSent] = useState({ phone: '', count: 0 });
  const needsCode = !user.isStaff && !!phone && normalizeBdPhone(phone) !== user.phone;
  const verifying = needsCode && sent.phone === phone;
  const sendCode = async () => {
    await api('/auth/request-otp', 'POST', { phone, purpose: 'PHONE_CHANGE' });
    setSent((last) => ({ phone, count: last.count + 1 }));
  };
  return <div className="grid gap-4">
    <Form key={sent.count} submit={needsCode && !verifying ? 'Send SMS code' : 'Save details'} onSubmit={async (v) => {
      if (needsCode && !verifying) return sendCode();
      await api('/account/profile', 'PATCH', v);
      await refresh(); notify('Details saved');
    }}>
      <Field name="name" label="Full name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" minLength={2} maxLength={120} />
      <Field name="phone" label="Mobile number" type="tel" autoComplete="tel" optional={!user.phone} value={phone} onChange={(e) => setPhone(e.target.value)} />
      {needsCode && !verifying && <p>We’ll send a six-digit code to verify your new mobile number before saving.</p>}
      {verifying && <>
        <p role="status">Code sent to {sent.phone}. It expires in 5 minutes.</p>
        <Field name="code" label="SMS code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} />
      </>}
    </Form>
    {verifying && <Form onSubmit={async () => { await sendCode(); notify('New code sent. Use the latest SMS.'); }}>
      {({ busy, error }) => <>{error}<button className="min-h-11 text-brand underline" disabled={busy}>Resend SMS code</button></>}
    </Form>}
  </div>;
}
export function Account() {
  const { user, ready, refresh, notify } = useStore(); const router = useRouter(); const [tab, setTab] = useState<'orders' | 'addresses' | 'profile'>('orders'); const [orders, setOrders] = useState<OrderDTO[] | null>(null); const [addrs, setAddrs] = useState<Addr[]>([]);
  const load = useCallback(async () => { setOrders(await api<OrderDTO[]>('/account/orders')); setAddrs(await api<Addr[]>('/account/addresses')); }, []);
  useEffect(() => { if (ready && !user) router.replace('/my-account'); if (user) load().catch((e) => notify(e.message)); }, [ready, user, router, load, notify]);
  if (!user) return <div aria-busy className="h-64 animate-pulse bg-soft" />;
  return (
    <div className="grid gap-10 md:grid-cols-[220px_1fr]"><nav aria-label="Account" className="grid h-fit">{(['orders', 'addresses', 'profile'] as const).map((t) => <button key={t} type="button" aria-current={tab === t} onClick={() => setTab(t)} className={`min-h-11 border-b border-line text-left ${tab === t ? 'font-semibold text-brand' : ''}`}>{t === 'orders' ? 'Orders' : t === 'addresses' ? 'Addresses' : 'Account details'}</button>)}<button type="button" className="min-h-11 text-left" onClick={async () => { await api('/auth/logout', 'POST'); await refresh(); router.replace('/'); }}>Log out</button></nav>
      <div><p className="mb-6">Signed in as <b className="text-ink">{user.email ?? user.phone}</b></p>
        {tab === 'orders' && (!orders ? <div aria-busy className="h-40 animate-pulse bg-soft" /> : orders.length ? <ul className="border-t border-line">{orders.map((o) => <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-4"><Link href={`/order/${o.orderNumber}`} className="font-semibold text-brand underline">{o.orderNumber}</Link><span>{new Date(o.placedAt).toLocaleDateString('en-GB')}</span><span>{statusLabel(o.status)}</span><span className="text-ink tabular-nums">{formatBDT(o.grandTotal)}</span>{o.status === 'PENDING' && <button type="button" className="min-h-11 underline" onClick={async () => { if (!confirm(`Cancel order ${o.orderNumber}?`)) return; try { await api(`/account/orders/${o.orderNumber}/cancel`, 'POST'); await load(); } catch (e) { notify((e as Error).message); } }}>Cancel order</button>}</li>)}</ul> : <p>You haven’t placed any orders yet. <Link href="/shop" className="text-brand underline">Browse products</Link></p>)}
        {tab === 'addresses' && <div className="grid gap-8"><ul>{addrs.map((a) => <li key={a.id} className="flex justify-between gap-4 border-b border-line py-3"><span>{a.fullName}, {a.phone}, {a.line1}, {a.district}</span><button type="button" className="min-h-11 underline" onClick={async () => { if (!confirm(`Delete the address for ${a.fullName}?`)) return; await api(`/account/addresses/${a.id}`, 'DELETE'); await load(); }}>Delete</button></li>)}</ul><AddressForm onSaved={load} /></div>}
        {tab === 'profile' && <div className="grid gap-12"><ProfileForm key={`${user.id}:${user.phone}`} user={user} /><Form submit="Change password" onSubmit={async (v, f) => { await api('/account/password', 'POST', v); f.reset(); notify('Password changed'); }}><Field name="currentPassword" label="Current password" type="password" autoComplete="current-password" /><Field name="newPassword" label="New password" type="password" autoComplete="new-password" minLength={8} /></Form></div>}
      </div></div>
  );
}
