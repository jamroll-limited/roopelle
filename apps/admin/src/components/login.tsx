'use client';
import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { Logo } from './logo';

/** Staff sign in with email and password only. Accounts are created under Staff. */
export function Login({ notStaff, expired, onSignedIn }: { notStaff?: string; expired?: boolean; onSignedIn: () => Promise<void> }) {
  const [view, setView] = useState<'login' | 'forgot' | 'sent'>('login'); const [shown, setShown] = useState(false);
  return (
    <main className="login relative grid min-h-dvh overflow-hidden bg-ink p-3 sm:p-4">
      <div aria-hidden className="absolute inset-0 scale-110 bg-[url(/login.webp)] bg-cover bg-center opacity-40 blur-xl" />
      <div className="relative grid overflow-hidden rounded-[28px] bg-white lg:grid-cols-2 lg:rounded-[36px]">
        <div className="relative m-3 flex min-h-56 flex-col justify-between gap-8 overflow-hidden rounded-[20px] bg-brand-dark p-6 text-white lg:rounded-[26px] lg:p-[clamp(40px,5vw,78px)]">
          <div aria-hidden className="absolute inset-0 bg-[url(/login.webp)] bg-cover bg-[50%_20%] lg:bg-center" /><div aria-hidden className="absolute inset-0 bg-linear-to-t from-[#2a0712]/95 via-[#2a0712]/55 to-[#2a0712]/25 lg:via-[#2a0712]/35 lg:to-[#2a0712]/15" />
          <Logo className="relative h-8 w-auto self-start lg:h-10" />
          <div className="relative"><p className="text-[clamp(28px,4.2vw,64px)] leading-[1.05] font-extrabold uppercase">Beauty<br />begins<br className="hidden lg:block" /> with care</p><p className="mt-4 hidden max-w-[46ch] text-lg leading-7 lg:block">Log in to manage products, orders and customers, and pick up where you left off.</p></div>
        </div>
        <div className="grid content-center px-5 py-10 sm:px-10"><div className="mx-auto w-full max-w-[460px]">
          {view === 'login' ? <><h1 className="login-h">Welcome back!</h1><p className="mt-3 mb-8 text-lg">{expired ? 'Your session has ended. Sign in to continue where you were.' : 'Please enter your details.'}</p>{notStaff && <p role="alert" className="mb-5 rounded-xl border border-brand bg-soft p-3 text-ink">{notStaff} is not a staff account. Log in with a staff account.</p>}
            <Form submit="Sign in" className="grid gap-5" onSubmit={async (v) => { await api('/auth/login', 'POST', { email: v.email, password: v.password, remember: v.remember === 'on' }); await onSignedIn(); }}>
              <Field name="email" label="Email" type="email" autoComplete="username" placeholder="Enter your email" />
              <div className="relative"><Field name="password" label="Password" type={shown ? 'text' : 'password'} autoComplete="current-password" placeholder="Enter your password" /><button type="button" aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown} onClick={() => setShown(!shown)} className="absolute top-[36px] right-1 grid size-12 place-items-center hover:text-brand">{shown ? <Eye size={20} aria-hidden /> : <EyeOff size={20} aria-hidden />}</button></div>
              <div className="flex flex-wrap items-center justify-between gap-x-4"><label className="flex min-h-10 items-center gap-2 text-ink"><input type="checkbox" name="remember" className="check" />Remember me</label><button type="button" className="min-h-10 font-semibold text-brand hover:underline" onClick={() => setView('forgot')}>Forgot password</button></div>
            </Form></>
            : view === 'forgot' ? <><h1 className="login-h">Reset password</h1><p className="mt-3 mb-8 text-lg">Enter your email and we’ll send you a link to choose a new password.</p><Form submit="Send reset link" className="grid gap-5" onSubmit={async (v) => { await api('/auth/forgot-password', 'POST', { email: v.email }); setView('sent'); }}><Field name="email" label="Email" type="email" autoComplete="username" placeholder="Enter your email" /></Form><button type="button" className="mt-4 min-h-10 font-semibold text-brand hover:underline" onClick={() => setView('login')}>Back to sign in</button></>
            : <><h1 className="login-h">Check your email</h1><p role="status" className="mt-3 mb-8 text-lg">If an account exists for that address, a reset link is on its way. It works for 1 hour.</p><button type="button" className="btn" onClick={() => setView('login')}>Back to sign in</button></>}
        </div></div>
      </div>
    </main>
  );
}
