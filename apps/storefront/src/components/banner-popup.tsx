'use client';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BannerArtwork, bannerHref } from '@/components/banner';
import type { StoreBanner } from '@/lib/api';

const SEEN = 'banner-popup-seen';

/** Offer popup: fetched in the browser so the banner's start/end window is respected on every visit, and shown once per browser session. */
export function BannerPopup() {
  const [banner, setBanner] = useState<StoreBanner | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const seen = new Set<string>(JSON.parse(sessionStorage.getItem(SEEN) ?? '[]') as string[]);
    fetch('/api/v1/banners?placement=POPUP').then((r) => (r.ok ? (r.json() as Promise<StoreBanner[]>) : [])).then((all) => {
      const next = all.find((b) => !seen.has(b.id));
      if (!next) return;
      sessionStorage.setItem(SEEN, JSON.stringify([...seen, next.id]));
      setBanner(next);
    }).catch(() => undefined);
  }, []);
  useEffect(() => { if (banner && !ref.current?.open) ref.current?.showModal(); }, [banner]);
  if (!banner) return null;
  const href = bannerHref(banner);
  const im = <BannerArtwork src={banner.imageUrl} mobileImageUrl={banner.mobileImageUrl} alt={banner.title ?? 'Special offer'} width={640} height={640} sizes="(min-width:640px) 480px, 92vw" className="h-auto max-h-[80dvh] w-full object-contain" />;
  return (
    <dialog ref={ref} aria-label={banner.title ?? 'Special offer'} onClose={() => setBanner(null)} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }} className="m-auto w-[min(480px,92vw)] overflow-visible bg-white p-0 backdrop:bg-black/50">
      <button type="button" autoFocus onClick={() => ref.current?.close()} aria-label="Close offer" className="absolute -top-3 -right-3 z-10 grid size-11 place-items-center rounded-full bg-white shadow-md"><X size={20} aria-hidden /></button>
      {href ? <a href={href} className="block">{im}</a> : im}
    </dialog>
  );
}
