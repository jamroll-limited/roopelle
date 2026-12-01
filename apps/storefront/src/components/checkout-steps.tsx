import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
const STEPS = ['Shopping cart', 'Delivery', 'Order complete'] as const;
export function CheckoutSteps({ current }: { current: 0 | 1 | 2 }) {
  return <nav aria-label="Checkout steps" className="mb-8 lg:mb-12"><ol className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base font-medium sm:gap-x-4 sm:text-lg">{STEPS.map((s, i) => <li key={s} aria-current={i === current ? 'step' : undefined} className="flex items-center gap-x-3 sm:gap-x-4">{i > 0 && <ArrowRight size={18} strokeWidth={1.5} aria-hidden className="shrink-0" />}{i === 0 && current === 1 ? <Link href="/cart" className="hover:text-brand">{s}</Link> : <span className={i === current ? 'border-b-2 border-brand text-ink' : ''}>{s}</span>}</li>)}</ol></nav>;
}
