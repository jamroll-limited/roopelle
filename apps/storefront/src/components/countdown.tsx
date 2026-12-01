'use client';
import { useRouter } from 'next/navigation';
import { Fragment, useEffect, useRef, useState } from 'react';
const PARTS: [string, number, number][] = [['Days', 86_400, Infinity], ['Hours', 3600, 24], ['Minutes', 60, 60], ['Seconds', 1, 60]];
export function Countdown({ endsAt }: { endsAt: string }) {
  const [left, setLeft] = useState<number | null>(null); const router = useRouter(); const done = useRef(false);
  useEffect(() => {
    const tick = () => { const s = Math.max(0, Math.floor((new Date(endsAt).getTime() - Date.now()) / 1000)); setLeft(s); if (s === 0 && !done.current) { done.current = true; router.refresh(); } };
    tick(); const t = setInterval(tick, 1000); return () => clearInterval(t);
  }, [endsAt, router]);
  return <div role="timer" aria-label="Time left" className="flex items-center gap-2 sm:gap-4">{PARTS.map(([name, size, mod], i) => <Fragment key={name}>{i > 0 && <span aria-hidden className="grid gap-3"><i className="block size-1.5 bg-[#b7b6c7]" /><i className="block size-1.5 bg-[#b7b6c7]" /></span>}<span className="grid size-16 content-center bg-brand text-center text-white sm:size-18"><span className="text-[30px] leading-8 font-medium tabular-nums">{left === null ? '--' : String(mod === Infinity ? Math.floor(left / size) : Math.floor(left / size) % mod).padStart(2, '0')}</span><span className="text-xs">{name}</span></span></Fragment>)}</div>;
}
