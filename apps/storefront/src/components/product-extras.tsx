'use client';
import { Link2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import type { PaymentMethodDTO } from '@roopelle/shared';
import { shareLink } from './gallery';
import { useStore } from './store-provider';

/** Shown only where online payment can be used (or while the store is being built), so customers are never promised a card payment that fails. */
export function PaymentMarks() {
  const [on, setOn] = useState(false); useEffect(() => { api<PaymentMethodDTO[]>('/checkout/payment-methods').then((m) => setOn(m.some((x) => x.id !== 'cod')), () => undefined); }, []);
  if (!on) return null; const t = { fontFamily: 'Arial, sans-serif', fontWeight: 700, textAnchor: 'middle' as const };
  const mark = (name: string, bg: string, inner: React.ReactNode) => <li key={name}><svg viewBox="0 0 48 31" className="h-[31px] w-12" role="img" aria-label={name}><rect width="48" height="31" rx="2" fill={bg} />{inner}</svg></li>;
  return <ul aria-label="Payment methods" className="mt-3 flex flex-wrap gap-2">
    {mark('Visa', '#1a1f71', <text x="24" y="21" fontSize="15" fontStyle="italic" fill="#fff" {...t}>VISA</text>)}
    {mark('Mastercard', '#000', <><circle cx="19" cy="15.5" r="8.5" fill="#eb001b" /><circle cx="29" cy="15.5" r="8.5" fill="#f79e1b" /><path d="M24 8.6a8.5 8.5 0 0 1 0 13.8 8.5 8.5 0 0 1 0-13.8Z" fill="#ff5f00" /></>)}
    {mark('American Express', '#016fd0', <><text x="24" y="14" fontSize="10" fill="#fff" {...t}>AM</text><text x="24" y="25" fontSize="10" fill="#fff" {...t}>EX</text></>)}
    {mark('bKash', '#d12053', <text x="24" y="20" fontSize="12" fill="#fff" {...t}>bKash</text>)}
    {mark('Nagad', '#fff', <><rect x=".5" y=".5" width="47" height="30" rx="2" fill="none" stroke="#e3dfe0" /><text x="24" y="20" fontSize="12" fill="#c4161c" {...t}>Nagad</text></>)}
    {mark('Rocket', '#8c3494', <text x="24" y="20" fontSize="11" fill="#fff" {...t}>Rocket</text>)}
  </ul>;
}
const ICON: Record<string, string> = {
  Facebook: 'M13.5 21v-8h2.7l.4-3.1h-3.1V7.9c0-.9.3-1.5 1.6-1.5h1.6V3.6c-.3 0-1.3-.1-2.4-.1-2.4 0-4 1.4-4 4.1v2.3H7.6V13h2.7v8h3.2Z',
  X: 'M17.5 3.5h3l-6.6 7.5 7.7 9.5h-6l-4.7-5.8-5.4 5.8h-3l7-8L2 3.5h6.2l4.2 5.3 5.1-5.3Zm-1.1 15.2h1.7L7.1 5.2H5.3l11.1 13.5Z',
  Pinterest: 'M12 2.5a9.5 9.5 0 0 0-3.5 18.3c-.1-.8-.1-1.9.1-2.7l1.1-4.7s-.3-.6-.3-1.4c0-1.3.8-2.3 1.7-2.3.8 0 1.2.6 1.2 1.4 0 .8-.5 2-.8 3.2-.2 1 .5 1.7 1.4 1.7 1.7 0 3-1.8 3-4.4 0-2.3-1.6-3.9-4-3.9-2.7 0-4.3 2-4.3 4.1 0 .8.3 1.7.7 2.2l.1.2-.3 1.1c0 .2-.2.2-.4.1-1.2-.5-1.9-2.2-1.9-3.6 0-2.9 2.1-5.6 6.1-5.6 3.2 0 5.7 2.3 5.7 5.3 0 3.2-2 5.8-4.8 5.8-.9 0-1.8-.5-2.1-1.1l-.6 2.2c-.2.8-.8 1.8-1.2 2.4A9.5 9.5 0 1 0 12 2.5Z',
  Instagram: 'M12 7.2a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6Zm0 7.9a3.1 3.1 0 1 1 0-6.2 3.1 3.1 0 0 1 0 6.2ZM18.1 7a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0ZM16.5 2.5h-9a5 5 0 0 0-5 5v9a5 5 0 0 0 5 5h9a5 5 0 0 0 5-5v-9a5 5 0 0 0-5-5Zm3.3 14a3.3 3.3 0 0 1-3.3 3.3h-9a3.3 3.3 0 0 1-3.3-3.3v-9a3.3 3.3 0 0 1 3.3-3.3h9a3.3 3.3 0 0 1 3.3 3.3v9Z',
  YouTube: 'M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4a2.5 2.5 0 0 0-1.8 1.8A26 26 0 0 0 2 12a26 26 0 0 0 .4 4.8 2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8A26 26 0 0 0 22 12a26 26 0 0 0-.4-4.8ZM10 15V9l5.2 3L10 15Z',
};
/** Facebook, X and Pinterest can be given a link. Instagram and YouTube cannot, so they open the store's own page when one is set. */
export function ShareRow({ url, title, image, social }: { url: string; title: string; image?: string; social: Record<string, string> }) {
  const { notify } = useStore(); const u = encodeURIComponent(url); const t = encodeURIComponent(title); const ring = 'grid size-8 place-items-center rounded-full border border-body/50 text-body hover:border-brand hover:text-brand';
  const links: [string, string, string][] = [['Facebook', 'Share on Facebook', `https://www.facebook.com/sharer/sharer.php?u=${u}`], ['X', 'Share on X', `https://twitter.com/intent/tweet?url=${u}&text=${t}`], ...(['Instagram', 'YouTube'] as const).flatMap((n): [string, string, string][] => (/^https:\/\//.test(social[n] ?? '') ? [[n, `Our ${n}`, social[n]]] : [])), ['Pinterest', 'Share on Pinterest', `https://www.pinterest.com/pin/create/button/?url=${u}&description=${t}${image ? `&media=${encodeURIComponent(image)}` : ''}`]];
  return <div className="mt-5 flex flex-wrap items-center gap-2"><span className="mr-1 font-semibold text-ink">Share:</span>{links.map(([n, l, h]) => <a key={n} href={h} target="_blank" rel="noopener noreferrer nofollow" aria-label={l} className={ring}><svg viewBox="0 0 24 24" className="size-4 fill-current" aria-hidden><path d={ICON[n]} /></svg></a>)}<button type="button" aria-label="Copy or share link" className={ring} onClick={() => shareLink(title, notify)}><Link2 size={16} aria-hidden /></button></div>;
}
