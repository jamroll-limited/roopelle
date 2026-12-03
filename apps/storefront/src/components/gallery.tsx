'use client';
import type { ImageDTO } from '@roopelle/shared';
import { ArrowLeft, ArrowRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Expand, Maximize, Share2, X } from 'lucide-react';
import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from './store-provider';

/** Shares with the phone's own sheet where there is one, otherwise copies the link. */
export async function shareLink(title: string, notify: (m: string) => void) {
  const url = window.location.href.split('#')[0];
  try { if (navigator.share) await navigator.share({ title, url }); else { await navigator.clipboard.writeText(url); notify('Link copied'); } } catch (e) { if ((e as Error).name !== 'AbortError') notify('The link could not be shared'); }
}
/** Full-screen viewer. Native <dialog>: focus trap, Escape and focus restore come from the browser. */
function Lightbox({ images, index, setIndex, open, onClose, name }: { images: ImageDTO[]; index: number; setIndex: (i: number) => void; open: boolean; onClose: () => void; name: string }) {
  const ref = useRef<HTMLDialogElement>(null); const { notify } = useStore(); const m = images[index]; const btn = 'grid size-11 place-items-center text-white/80 hover:text-white disabled:opacity-30';
  useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); document.documentElement.style.overflow = open ? 'hidden' : ''; return () => { document.documentElement.style.overflow = ''; }; }, [open]);
  const full = () => { if (document.fullscreenElement) void document.exitFullscreen(); else void ref.current?.requestFullscreen?.().catch(() => undefined); };
  return <dialog ref={ref} aria-label={`Images of ${name}`} onClose={onClose} onKeyDown={(e) => { if (e.key === 'ArrowLeft' && index > 0) setIndex(index - 1); if (e.key === 'ArrowRight' && index < images.length - 1) setIndex(index + 1); }} className="m-0 h-dvh max-h-none w-screen max-w-none bg-black p-0 text-white">
    {open && m && <div className="relative grid h-full place-items-center" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}><p className="absolute top-3 left-4 text-sm text-white/80" aria-live="polite">{index + 1} / {images.length}</p>
      <div className="absolute top-0 right-1 flex"><button type="button" className={btn} aria-label="Full screen" onClick={full}><Maximize size={18} aria-hidden /></button><button type="button" className={btn} aria-label="Share" onClick={() => shareLink(name, notify)}><Share2 size={18} aria-hidden /></button><button type="button" className={btn} aria-label="Close images" onClick={onClose}><X size={22} aria-hidden /></button></div>
      <div className="relative aspect-square w-[min(92vw,calc(100dvh-110px))] rounded bg-white"><Image key={m.id} src={m.url} alt={m.alt ?? name} fill sizes="(min-width:1024px) 900px, 92vw" className="rounded object-contain" /></div>
      {images.length > 1 && <><button type="button" className={`${btn} absolute top-1/2 left-1 -translate-y-1/2 bg-black/50`} aria-label="Previous image" disabled={index === 0} onClick={() => setIndex(index - 1)}><ArrowLeft size={20} aria-hidden /></button><button type="button" className={`${btn} absolute top-1/2 right-1 -translate-y-1/2 bg-black/50`} aria-label="Next image" disabled={index === images.length - 1} onClick={() => setIndex(index + 1)}><ArrowRight size={20} aria-hidden /></button></>}</div>}
  </dialog>;
}
/** Three thumbnails at a time (a column on wide screens, a row on phones). With more, it slides: arrows, swipe or wheel. */
function Thumbs({ images, index, setIndex }: { images: ImageDTO[]; index: number; setIndex: (i: number) => void }) {
  const ref = useRef<HTMLUListElement>(null); const [at, setAt] = useState({ more: false, start: true, end: true });
  const goal = useRef<number | null>(null); // where a running slide will stop, so quick taps add up
  const column = (u: HTMLElement) => getComputedStyle(u).flexDirection === 'column';
  const measure = useCallback(() => { const u = ref.current; if (!u) return; const c = column(u); const pos = c ? u.scrollTop : u.scrollLeft; const view = c ? u.clientHeight : u.clientWidth; const full = c ? u.scrollHeight : u.scrollWidth; if (goal.current !== null && Math.abs(pos - goal.current) < 2) goal.current = null; const p = goal.current ?? pos; setAt({ more: full > view + 4, start: p <= 4, end: p + view >= full - 4 }); }, []);
  const slide = useCallback((to: number) => { const u = ref.current; if (!u) return; const c = column(u); const max = c ? u.scrollHeight - u.clientHeight : u.scrollWidth - u.clientWidth; goal.current = Math.max(0, Math.min(to, max)); u.scrollTo({ [column(u) ? 'top' : 'left']: to, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, []);
  useEffect(() => { const u = ref.current; if (!u) return; measure(); const o = new ResizeObserver(measure); o.observe(u); return () => o.disconnect(); }, [measure]);
  // Keep the selected thumbnail visible. Only this list scrolls, never the page.
  useEffect(() => { const u = ref.current; const li = u?.children[index] as HTMLElement | undefined; if (!u || !li) return; const c = column(u); const from = c ? li.offsetTop : li.offsetLeft; const size = c ? li.offsetHeight : li.offsetWidth; const pos = c ? u.scrollTop : u.scrollLeft; const view = c ? u.clientHeight : u.clientWidth; if (from < pos) slide(from); else if (from + size > pos + view) slide(from + size - view); }, [index, slide]);
  const go = (d: 1 | -1) => { const u = ref.current; const [a, b] = [u?.children[0], u?.children[1]] as (HTMLElement | undefined)[]; if (!u || !a || !b) return; const c = column(u); const step = c ? b.offsetTop - a.offsetTop : b.offsetLeft - a.offsetLeft; slide((goal.current ?? (c ? u.scrollTop : u.scrollLeft)) + d * step); measure(); };
  const arrow = (d: 1 | -1) => { const off = d < 0 ? at.start : at.end; const [Up, Side] = d < 0 ? [ChevronUp, ChevronLeft] : [ChevronDown, ChevronRight]; return <button type="button" aria-label={d < 0 ? 'Earlier thumbnails' : 'More thumbnails'} aria-disabled={off} onClick={() => !off && go(d)} className={`absolute z-10 grid size-9 place-items-center rounded-full bg-white text-ink shadow-md transition-opacity max-md:top-1/2 max-md:-translate-y-1/2 md:left-1/2 md:-translate-x-1/2 ${off ? 'opacity-40' : 'hover:text-brand'} ${d < 0 ? 'max-md:-left-2 md:-top-4' : 'max-md:-right-2 md:-bottom-4'}`}><Up size={18} aria-hidden className="max-md:hidden" /><Side size={18} aria-hidden className="md:hidden" /></button>; };
  return <div className="relative order-2 min-w-0 [container-type:inline-size] md:order-1 md:self-start">
    <ul ref={ref} onScroll={measure} onWheel={() => { goal.current = null; }} onTouchStart={() => { goal.current = null; }} tabIndex={at.more ? 0 : undefined} aria-label="Product thumbnails" className="rail relative flex snap-x gap-3 overflow-x-auto md:max-h-[calc(365.85cqw+40px)] md:snap-y md:flex-col md:gap-5 md:overflow-x-hidden md:overflow-y-auto">{images.map((m, i) => <li key={m.id} className="md:w-full"><button type="button" onClick={() => setIndex(i)} aria-label={`Show image ${i + 1}`} aria-current={i === index} className="relative block aspect-[82/100] w-18 overflow-hidden rounded bg-mist focus-visible:-outline-offset-2 md:w-full"><Image src={m.url} alt="" fill sizes="104px" className={`object-cover transition-opacity ${i === index ? 'opacity-50' : 'hover:opacity-80'}`} /></button></li>)}</ul>
    {at.more && <>{arrow(-1)}{arrow(1)}</>}
  </div>;
}
/** `edit` is the staff-only edit button; it renders nothing for customers. */
export function Gallery({ images, name, index, setIndex, edit }: { images: ImageDTO[]; name: string; index: number; setIndex: (i: number) => void; edit?: React.ReactNode }) {
  const [open, setOpen] = useState(false); const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null); const [touch, setTouch] = useState<number | null>(null); const main = images[index]; const many = images.length > 1;
  const arrow = (d: 1 | -1) => { const off = d < 0 ? index === 0 : index === images.length - 1; const I = d < 0 ? ChevronLeft : ChevronRight; return <button type="button" disabled={off} aria-label={`${d < 0 ? 'Previous' : 'Next'} image`} onClick={() => { setZoom(null); setIndex(index + d); }} className={`absolute top-1/2 z-10 grid size-11 -translate-y-1/2 place-items-center text-ink transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:text-brand disabled:text-ink/30 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 ${d < 0 ? 'left-0' : 'right-0'}`}><I size={26} strokeWidth={1.75} aria-hidden /></button>; };
  return <section aria-label="Product images" className={`grid h-fit gap-4 ${many ? 'md:grid-cols-[minmax(64px,104px)_minmax(0,1fr)] md:gap-5' : ''}`}>
    {many && <Thumbs images={images} index={index} setIndex={setIndex} />}
    <div className="group relative order-1 md:order-2">
      <div className={`relative aspect-square overflow-hidden rounded ${main ? 'bg-white [@media(hover:hover)]:cursor-zoom-in' : 'bg-mist'}`} onClick={() => main && setOpen(true)} onPointerMove={(e) => { if (e.pointerType !== 'mouse') return; const r = e.currentTarget.getBoundingClientRect(); setZoom({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 }); }} onPointerLeave={() => setZoom(null)} onTouchStart={(e) => setTouch(e.touches[0].clientX)} onTouchEnd={(e) => { if (touch === null || !many) return; const d = e.changedTouches[0].clientX - touch; if (d < -45 && index < images.length - 1) setIndex(index + 1); if (d > 45 && index > 0) setIndex(index - 1); setTouch(null); }}>
        {main ? <Image key={main.id} data-testid="main-image" src={main.url} alt={main.alt ?? name} fill priority={index === 0} sizes="(min-width:1024px) 520px, 100vw" quality={75} className="object-contain transition-transform duration-150 ease-out motion-reduce:transition-none" style={zoom ? { transform: 'scale(2)', transformOrigin: `${zoom.x}% ${zoom.y}%` } : undefined} /> : <span className="grid h-full place-items-center">No image</span>}
      </div>
      {many && <>{arrow(-1)}{arrow(1)}</>}
      {edit}
      {main && <button type="button" onClick={() => setOpen(true)} className="group/e absolute bottom-3 left-3 z-10 flex min-h-11 items-center gap-2 rounded-full bg-white/90 px-3 text-sm text-ink shadow-sm"><Expand size={18} aria-hidden /><span className="sr-only group-hover/e:not-sr-only group-focus-visible/e:not-sr-only">Click to enlarge</span></button>}
    </div>
    <Lightbox images={images} index={index} setIndex={setIndex} open={open} onClose={() => setOpen(false)} name={name} />
  </section>;
}
