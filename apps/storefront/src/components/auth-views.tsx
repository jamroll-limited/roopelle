'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { trackLogin, trackSignUp } from '@/lib/tracking';
import { Field, Form } from './form';
import { useStore } from './store-provider';

/** Where to go after signing in: `?next=` when it is a path on this site, else the account. Already signed in goes there at once. */
function useSignedIn() {
  const { refresh, user } = useStore(); const router = useRouter(); const raw = useSearchParams().get('next') ?? '';
  const next = /^\/(?![/\\])/.test(raw) ? raw : '/account';
  useEffect(() => { if (user) router.replace(next); }, [user, next, router]);
  return { done: refresh, query: raw ? `?next=${encodeURIComponent(raw)}` : '' };
}

function AuthCard({ title, intro, children, footer }: { title: string; intro: [string, string]; children: React.ReactNode; footer: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-[560px]">
    <h1 className="h-page mb-6 text-ink">{title}</h1>
    <p className="mb-10 text-[17px] leading-7">{intro[0]}<br />{intro[1]}</p>
    {children}
    <p className="mt-8 text-[15px] text-ink">{footer}</p>
  </div>;
}

/** Underlined tabs as in the design; arrow keys move between them. */
function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: [T, string][]; value: T; onChange?: (t: T) => void; label: string }) {
  const id = useId();
  return <div role="tablist" aria-label={label} className="mb-9 flex flex-wrap gap-x-12 gap-y-3" onKeyDown={(e) => {
    if (!onChange || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    const i = tabs.findIndex(([t]) => t === value); const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]![0];
    onChange(n); document.getElementById(`${id}-${n}`)?.focus();
  }}>{tabs.map(([t, text]) => <button key={t} id={`${id}-${t}`} type="button" role="tab" aria-selected={value === t} tabIndex={value === t ? 0 : -1} onClick={() => onChange?.(t)}
    className={`min-h-11 border-b-2 pb-1 text-[17px] font-semibold transition-colors ${value === t ? 'border-brand text-brand' : 'border-transparent text-ink hover:text-brand'}`}>{text}</button>)}</div>;
}

/** Seconds until another code may be sent: one a minute, well inside the server's three per 15 minutes. */
function useCooldown() {
  const [until, setUntil] = useState(0); const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (until <= now) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [until, now]);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return { left, start: () => { setNow(Date.now()); setUntil(Date.now() + 60_000); } };
}
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const digitsOnly = (v: string) => v.replace(/[\s-]/g, '');

/** The code step shared by OTP sign-in and sign-up: the code, Resend after a minute, and a way back to change the number. */
function CodeStep({ phone, submit, onVerify, onResend, onBack, backText }: { phone: string; submit: string; onVerify: (code: string) => Promise<void>; onResend: () => Promise<void>; onBack: () => void; backText: string }) {
  const wait = useCooldown(); const [note, setNote] = useState('');
  useEffect(() => { wait.start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the first code was just sent
  return <Form className="grid gap-6" onSubmit={async (v) => onVerify(v.code ?? '')}>{({ busy, error }) => <>
    <p role="status" className="text-[15px]">We sent a 6-digit code to <b className="text-ink">{phone}</b>. It expires in 5 minutes. <button type="button" className="text-brand underline" onClick={onBack}>{backText}</button></p>
    <Field name="code" label="Verification code" mark inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} placeholder="Enter the 6-digit code" autoFocus />
    {error}
    <button className="btn btn-lg w-full" disabled={busy}>{busy ? 'Please wait…' : submit}</button>
    <p className="text-[15px]">{wait.left ? `Didn’t get it? You can send a new code in ${clock(wait.left)}.` : <>Didn’t get it? <button type="button" className="text-brand underline" onClick={async () => { setNote(''); try { await onResend(); wait.start(); setNote('A new code is on its way.'); } catch (e) { setNote((e as Error).message); } }}>Send a new code</button></>}{note && <span role="status" className="block">{note}</span>}</p>
  </>}</Form>;
}

export function SignIn() {
  const { done, query } = useSignedIn(); const [tab, setTab] = useState<'otp' | 'password'>('otp'); const [phone, setPhone] = useState('');
  const send = (p: string) => api<void>('/auth/request-otp', 'POST', { phone: p, purpose: 'LOGIN' });
  return <AuthCard title="Login" intro={['Welcome back. You’ve been missed!', 'Please log in to your account to continue.']} footer={<>Don’t have an account? <Link href={`/register${query}`} className="font-semibold text-brand hover:underline">Register Now</Link></>}>
    <Tabs label="How to sign in" value={tab} onChange={(t) => { setTab(t); setPhone(''); }} tabs={[['otp', 'Sign in with OTP'], ['password', 'Sign in with Password']]} />
    <div role="tabpanel">
      {tab === 'otp' && (phone
        ? <CodeStep phone={phone} submit="Sign in" backText="Change number" onBack={() => setPhone('')} onResend={() => send(phone)} onVerify={async (code) => { await api('/auth/login-otp', 'POST', { phone, code, remember: true }); trackLogin('otp'); await done(); }} />
        : <Form className="grid gap-9" onSubmit={async (v) => { const p = digitsOnly(v.phone ?? ''); await send(p); setPhone(p); }}>{({ busy, error }) => <>
          <Field name="phone" label="Phone Number" mark lead="+88" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="Enter 11-digit phone number" pattern="01[3-9][0-9]{8}" title="An 11-digit mobile number, e.g. 01712345678" />
          {error}
          <button className="btn btn-lg w-full" disabled={busy}>{busy ? 'Sending…' : 'Send OTP'}</button></>}</Form>)}
      {tab === 'password' && <Form className="grid gap-6" onSubmit={async (v) => { const id = (v.identity ?? '').trim(); await api('/auth/login', 'POST', { ...(id.includes('@') ? { email: id } : { phone: digitsOnly(id) }), password: v.password, remember: true }); trackLogin('password'); await done(); }}>{({ busy, error }) => <>
        <Field name="identity" label="Email Address" mark autoComplete="username" placeholder="Enter email address" />
        <div><Field name="password" label="Password" mark reveal autoComplete="current-password" placeholder="Enter your password" /><p className="mt-3 text-right"><Link href="/forgot-password" className="text-[15px] text-brand hover:underline">Lost your password?</Link></p></div>
        {error}
        <button className="btn btn-lg w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button></>}</Form>}
    </div>
  </AuthCard>;
}

type Details = { name: string; email: string; phone: string; password: string };
export function SignUp() {
  const { done, query } = useSignedIn(); const [details, setDetails] = useState<Details | null>(null); const [verifying, setVerifying] = useState(false);
  const send = (p: string) => api<void>('/auth/request-otp', 'POST', { phone: p, purpose: 'REGISTRATION' });
  return <AuthCard title="Register" intro={['Create your account. Unlock the experience.', 'One step closer to something better.']} footer={<>Already have an account? <Link href={`/my-account${query}`} className="font-semibold text-brand hover:underline">Login</Link></>}>
    <Tabs label="How to sign up" value="password" tabs={[['password', verifying ? 'Verify your phone' : 'Sign up with Password']]} />
    <div role="tabpanel">
      {verifying && details
        ? <CodeStep phone={details.phone} submit="Verify and create account" backText="Edit details" onBack={() => setVerifying(false)} onResend={() => send(details.phone)} onVerify={async (code) => { await api('/auth/register', 'POST', { ...details, code }); trackSignUp('otp_password', { email: details.email, phone: details.phone, name: details.name }); await done(); }} />
        : <Form className="grid gap-6" onSubmit={async (v) => {
          if (v.password !== v.passwordAgain) throw new RequestError(400, 'The passwords do not match.', { passwordAgain: 'Type the same password again' });
          const d = { name: (v.name ?? '').trim(), email: (v.email ?? '').trim(), phone: digitsOnly(v.phone ?? ''), password: v.password ?? '' };
          setDetails(d); await send(d.phone); setVerifying(true);
        }}>{({ busy, error }) => <>
          <Field name="name" label="Name" mark autoComplete="name" placeholder="Enter name" defaultValue={details?.name} minLength={2} maxLength={120} />
          <Field name="email" label="Email Address" mark type="email" autoComplete="email" placeholder="Enter email address" defaultValue={details?.email} />
          <Field name="phone" label="Phone Number" mark type="tel" inputMode="tel" autoComplete="tel-national" placeholder="Enter 11-digit phone number" defaultValue={details?.phone} pattern="(\+?88)?01[3-9][0-9]{8}" title="An 11-digit mobile number, e.g. 01712345678" hint="We’ll text a code to verify it. Orders you placed with this number before will show in your account." />
          <Field name="password" label="Password" mark reveal autoComplete="new-password" placeholder="Enter your password" minLength={8} hint="At least 8 characters, with letters and numbers." />
          <Field name="passwordAgain" label="Retype Password" mark reveal autoComplete="new-password" placeholder="Retype your password" minLength={8} />
          {error}
          <button className="btn btn-lg w-full" disabled={busy}>{busy ? 'Please wait…' : 'Sign up'}</button></>}</Form>}
    </div>
  </AuthCard>;
}
