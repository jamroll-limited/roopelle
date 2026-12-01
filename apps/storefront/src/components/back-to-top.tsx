'use client';
import { ChevronUp } from 'lucide-react';
import { useEffect, useState } from 'react';
export function BackToTop() {
  const [on, setOn] = useState(false);
  useEffect(() => { const f = () => setOn(window.scrollY > 700); f(); window.addEventListener('scroll', f, { passive: true }); return () => window.removeEventListener('scroll', f); }, []);
  if (!on) return null;
  return <button type="button" aria-label="Back to top" onClick={() => { window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); document.getElementById('main')?.focus({ preventScroll: true }); }} className="back-to-top fixed right-4 bottom-18 z-30 grid size-11 place-items-center rounded-full bg-white text-ink shadow-md hover:text-brand md:bottom-4"><ChevronUp size={20} aria-hidden /></button>;
}
