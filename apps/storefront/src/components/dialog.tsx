'use client';
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
/** Native <dialog>: focus trap, Escape and focus restore come from the browser. */
export function Dialog({ open, onClose, title, side, children }: { open: boolean; onClose: () => void; title: string; side: 'left' | 'right' | 'full'; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); document.documentElement.style.overflow = open ? 'hidden' : ''; return () => { document.documentElement.style.overflow = ''; }; }, [open]);
  const pos = side === 'left' ? 'mr-auto ml-0' : side === 'right' ? 'ml-auto mr-0' : 'm-auto';
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }} className={`${pos} ${side === 'full' ? 'max-h-dvh max-w-[min(1000px,100vw)]' : 'h-dvh max-h-dvh w-[min(400px,92vw)]'} bg-white p-0 backdrop:bg-black/50`}>
      {open && <div className="flex h-full flex-col"><div className="flex items-center justify-between border-b border-line px-5 py-3"><h2 className="text-lg font-semibold">{title}</h2><button type="button" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`} className="grid size-11 place-items-center"><X size={20} aria-hidden /></button></div>{children}</div>}
    </dialog>
  );
}
