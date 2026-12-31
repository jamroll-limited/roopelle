'use client';
import { formatBDT } from '@roopelle/shared/money';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useStore } from './store-provider';

interface Offer { variantId: string; offeredPrice: string; quantity: number; note: string | null }

/** For a variant that is out of stock: a signed-in Customer says what they would pay and how many they want. A second offer replaces the first. */
export function PriceRequest({ productId, slug, variantId, price }: { productId: string; slug: string; variantId: string; price: string }) {
  const { user, ready, notify } = useStore(); const [open, setOpen] = useState(false); const [offer, setOffer] = useState<Offer | null>(null); const who = user?.id;
  useEffect(() => { if (!who) return; let on = true; api<Offer[]>(`/price-requests/mine?productId=${encodeURIComponent(productId)}`).then((all) => { if (on) setOffer(all.find((o) => o.variantId === variantId) ?? null); }, () => undefined); return () => { on = false; }; }, [who, productId, variantId]);
  if (!ready) return null;
  return <div className="mt-4 border border-line bg-soft p-4" data-testid="price-request">
    <p className="font-semibold text-ink">Want this product?</p>
    {offer && !open ? <p role="status" className="mt-1">You asked for {offer.quantity} at <b className="text-ink">{formatBDT(offer.offeredPrice)}</b> each. We’ll contact you when we have it.</p> : <p className="mt-1">Tell us the price you would pay and we’ll contact you when we have it.</p>}
    {!user ? <Link href={`/my-account?next=${encodeURIComponent(`/product/${slug}`)}`} className="btn mt-3">Sign in to request</Link>
      : !open ? <button type="button" className="btn mt-3" onClick={() => setOpen(true)}>{offer ? 'Change my request' : 'Request this product'}</button>
        : <Form className="mt-3 grid gap-4" onSubmit={async (v) => { const sent = { variantId, offeredPrice: v.offeredPrice, quantity: Number(v.quantity), note: v.note ?? null }; await api('/price-requests', 'POST', sent); setOffer(sent); setOpen(false); notify('Request sent'); }}>{({ busy, error }) => <>
          <div className="grid gap-4 sm:grid-cols-2"><Field name="offeredPrice" label="Your price for one (৳)" inputMode="decimal" autoComplete="off" defaultValue={offer?.offeredPrice} hint={`Current price ${formatBDT(price)}`} /><Field name="quantity" label="Quantity" type="number" min={1} max={100} step={1} defaultValue={offer?.quantity ?? 1} /></div>
          <Field name="note" label="Note" optional maxLength={500} defaultValue={offer?.note ?? ''} />{error}
          <div className="flex flex-wrap gap-3"><button className="btn" disabled={busy}>Send request</button><button type="button" className="min-h-11 px-3 underline" onClick={() => setOpen(false)}>Cancel</button></div></>}</Form>}
  </div>;
}
