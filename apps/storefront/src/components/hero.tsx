'use client';
import { ArrowUpRight, Pause, Play } from 'lucide-react';
import { BannerArtwork } from '@/components/banner';
import Link from 'next/link';
import { useEffect, useState } from 'react';

interface Slide { id: string; imageUrl: string; mobileImageUrl?: string | null }
export function Hero({ slides, eyebrow, title, subtitle, cta }: { slides: Slide[]; eyebrow: string | null; title: string | null; subtitle: string | null; cta: { label: string; url: string } | null }) {
  const [i, setI] = useState(0); const [playing, setPlaying] = useState(true); const many = slides.length > 1;
  useEffect(() => { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(false); }, []);
  useEffect(() => { if (!many || !playing) return; const t = setInterval(() => setI((n) => (n + 1) % slides.length), 6000); return () => clearInterval(t); }, [many, playing, slides.length]);
  // Slides after the first load only once they are about to be shown.
  const [seen, setSeen] = useState(1); useEffect(() => { if (!many) return; const t = setTimeout(() => setSeen(slides.length), 2500); return () => clearTimeout(t); }, [many, slides.length]);
  return (
    <section className="relative overflow-hidden bg-soft" aria-label={title?.replace(/\n/g, ' ') || 'Welcome'}>
      {slides.map((s, n) => (n < seen || n === i) && <BannerArtwork key={s.id} src={s.imageUrl} mobileImageUrl={s.mobileImageUrl} alt="" fill priority={n === 0 && !s.mobileImageUrl} loading={n === 0 ? 'eager' : 'lazy'} sizes="100vw" className={`object-cover object-[78%_50%] transition-opacity duration-700 ${n === i ? 'opacity-100' : 'opacity-0'}`} />)}
      <div className="absolute inset-0 bg-linear-to-r from-white/95 via-white/85 to-white/40 lg:hidden" aria-hidden />
      <div className="wrap relative grid min-h-[480px] content-center py-16 lg:min-h-[clamp(560px,48.6vw,860px)]">
        {eyebrow && <p className="mb-5 text-base font-semibold tracking-[.125em] text-brand uppercase lg:mb-6">{eyebrow}</p>}
        <h1 className="font-display text-[clamp(44px,5.6vw,80px)] leading-[1.05] whitespace-pre-line text-ink">{title}</h1>
        {subtitle && <p className="mt-4 max-w-[600px] text-lg leading-7 text-ink lg:mt-3 lg:text-xl lg:text-body">{subtitle}</p>}
        {cta && <div className="mt-8"><Link href={cta.url} className="btn btn-lg gap-3.5">{cta.label}<ArrowUpRight size={20} strokeWidth={1.75} aria-hidden /></Link></div>}
      </div>
      {many && <div className="absolute inset-x-0 bottom-3"><div className="wrap flex items-center gap-1">
        {slides.map((s, n) => <button key={s.id} type="button" aria-label={`Show slide ${n + 1} of ${slides.length}`} aria-current={n === i} onClick={() => { setI(n); setPlaying(false); }} className="grid size-8 place-items-center"><span className={`block h-1 w-6 ${n === i ? 'bg-brand' : 'bg-ink/25'}`} /></button>)}
        <button type="button" aria-label={playing ? 'Pause slides' : 'Play slides'} onClick={() => setPlaying(!playing)} className="grid size-8 place-items-center text-ink">{playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}</button>
      </div></div>}
    </section>
  );
}
