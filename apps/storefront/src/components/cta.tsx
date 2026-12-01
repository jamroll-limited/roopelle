import Link from 'next/link';
import type { Section } from '@/lib/api';
export function Cta({ s }: { s: Section }) {
  return <div className="wrap"><div className="bg-brand bg-[url(/design/cta-leaves.svg)] bg-cover bg-center bg-no-repeat px-6 py-12 text-center text-white">{s.eyebrow && <p>{s.eyebrow}</p>}<h2 className="font-display text-[clamp(34px,4.2vw,60px)] leading-[1.15] text-white">{s.title}</h2>{s.subtitle && <p className="mx-auto mt-1 max-w-[820px] text-lg leading-7 lg:text-xl">{s.subtitle}</p>}{s.config.ctaUrl && <Link href={s.config.ctaUrl} className="btn btn-lg btn-white mt-9 min-w-39">{s.config.ctaLabel ?? 'Shop now'}</Link>}</div></div>;
}
/** The pink lower half joins the footer behind the box. */
export const CTA_BAND = 'bg-linear-to-b from-white from-50% to-soft to-50%';
