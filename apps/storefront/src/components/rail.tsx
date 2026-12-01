'use client';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SectionHead } from './section-head';

/** One scrolling row with arrows. `bleed` runs edge to edge (showcase); otherwise it stays inside the page width. */
export function Rail({ eyebrow, title, label, bleed, gap = 'gap-5', action, children }: { eyebrow?: string | null; title?: string | null; label: string; bleed?: boolean; gap?: string; /** Shown at the top right; the arrows then sit beside the row. */ action?: React.ReactNode; children: React.ReactNode }) {
  const ref = useRef<HTMLUListElement>(null); const [at, setAt] = useState({ start: true, end: false });
  // The showcase starts with its first tile partly off screen on wide windows, as designed.
  const offset = useCallback(() => (bleed && window.innerWidth >= 1280 ? 80 : 0), [bleed]);
  const measure = useCallback(() => { const u = ref.current; if (u) setAt({ start: u.scrollLeft <= offset() + 4, end: u.scrollLeft + u.clientWidth >= u.scrollWidth - 4 }); }, [offset]);
  useEffect(() => { const u = ref.current; if (!u) return; u.scrollLeft = offset(); measure(); const o = new ResizeObserver(measure); o.observe(u); return () => o.disconnect(); }, [measure, offset]);
  const go = (d: 1 | -1) => { const u = ref.current; const first = u?.firstElementChild as HTMLElement | null; if (!u || !first) return; const step = first.offsetWidth + (parseFloat(getComputedStyle(u).columnGap) || 0); u.scrollBy({ left: d * step, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
  const arrow = (d: 1 | -1) => { const off = d < 0 ? at.start : at.end; const I = d < 0 ? ArrowLeft : ArrowRight; return <button type="button" aria-label={`${d < 0 ? 'Previous' : 'Next'}: ${label}`} aria-disabled={off} onClick={() => !off && go(d)} className={`grid size-12 place-items-center ${off ? 'bg-soft text-brand' : 'bg-brand text-white hover:bg-brand-dark'}`}><I size={20} strokeWidth={1.75} aria-hidden /></button>; };
  const side = (d: 1 | -1) => { const off = d < 0 ? at.start : at.end; const I = d < 0 ? ChevronLeft : ChevronRight; return <button type="button" aria-label={`${d < 0 ? 'Previous' : 'Next'}: ${label}`} aria-disabled={off} onClick={() => !off && go(d)} className={`absolute top-1/2 grid size-11 -translate-y-1/2 place-items-center ${off ? 'text-ink/30' : 'text-ink hover:text-brand'} ${d < 0 ? '-left-9' : '-right-9'}`}><I size={26} strokeWidth={1.75} aria-hidden /></button>; };
  return <>
    <div className="wrap"><SectionHead eyebrow={eyebrow} title={title}>{action ?? <div className="flex gap-3">{arrow(-1)}{arrow(1)}</div>}</SectionHead></div>
    <div className={bleed ? '' : 'wrap relative'}>{action && <div className="mb-4 flex justify-end gap-3 min-[1400px]:hidden">{arrow(-1)}{arrow(1)}</div>}{action && <div className="max-[1399px]:hidden">{side(-1)}{side(1)}</div>}<ul ref={ref} onScroll={measure} tabIndex={0} aria-label={label} className={`rail relative flex snap-x overflow-x-auto ${bleed ? '' : gap}`}>{children}</ul></div>
  </>;
}
