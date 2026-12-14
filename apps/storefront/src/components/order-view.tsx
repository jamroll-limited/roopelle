'use client';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
export const statusLabel = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
export interface OrderDTO { id: string; orderNumber: string; status: string; paymentStatus: string; paymentMethod: string; placedAt: string; subtotal: string; discountTotal: string; autoDiscountName: string | null; autoDiscountTotal: string | null; shippingTotal: string; packagingName: string | null; packagingTotal: string; grandTotal: string; items: { id: string; productName: string; variantName: string | null; quantity: number; lineTotal: string }[]; addresses: { type: string; fullName: string; phone: string; line1: string; area: string | null; district: string }[] }
export function OrderView({ number }: { number: string }) {
  const [o, setO] = useState<OrderDTO | null>(null); const [err, setErr] = useState('');
  useEffect(() => { const t = sessionStorage.getItem(`order:${number}`); api<OrderDTO>(`/orders/${encodeURIComponent(number)}${t ? `?token=${encodeURIComponent(t)}` : ''}`).then(setO, (e) => setErr(e.message)); }, [number]);
  if (err) return <div className="py-12 text-center"><h1 className="h-page mb-4">We can’t show this order</h1><p className="mb-6">{err}. Sign in to the account that placed it, or track it with your order number and the email or mobile number you used.</p><Link href="/track-order" className="btn">Track order</Link></div>;
  if (!o) return <div aria-busy className="h-64 animate-pulse bg-soft" />;
  const a = o.addresses.find((x) => x.type === 'SHIPPING'); const pay = o.paymentMethod === 'cod' ? 'Cash on delivery' : o.paymentStatus === 'PAID' ? 'Paid online' : 'Online payment not completed';
  return (
    <div className="mx-auto max-w-3xl"><h1 className="h-page" data-testid="order-heading">{o.paymentMethod !== 'cod' && o.paymentStatus !== 'PAID' ? 'Payment not completed' : 'Thank you for your order'}</h1><p className="mt-2 mb-8">Order <b className="text-ink" data-testid="order-number">{o.orderNumber}</b>, placed {new Date(o.placedAt).toLocaleDateString('en-GB', { dateStyle: 'long' })}. Status: <b className="text-ink">{statusLabel(o.status)}</b></p>
      <ul className="border-t border-line">{o.items.map((i) => <li key={i.id} className="flex justify-between gap-4 border-b border-line py-3"><span>{i.productName}{i.variantName && ` (${i.variantName})`} × {i.quantity}</span><span className="text-ink tabular-nums">{formatBDT(i.lineTotal)}</span></li>)}</ul>
      <dl className="mt-4 ml-auto max-w-sm">{[['Subtotal', o.subtotal], ...(o.autoDiscountTotal ? [[`Discount: ${o.autoDiscountName}`, o.autoDiscountTotal]] : []), ...(!o.autoDiscountTotal || toMinor(o.discountTotal) > toMinor(o.autoDiscountTotal) ? [[o.autoDiscountTotal ? 'Coupon' : 'Discount', fromMinor(toMinor(o.discountTotal) - toMinor(o.autoDiscountTotal ?? '0'))]] : []), ['Delivery', o.shippingTotal], ...(o.packagingName ? [[`Packaging: ${o.packagingName}`, o.packagingTotal]] : []), ['Total', o.grandTotal]].map(([l, v]) => <div key={l} className="flex justify-between py-1"><dt>{l}</dt><dd className="font-semibold text-ink tabular-nums">{formatBDT(v)}</dd></div>)}</dl>
      <div className="mt-8 grid gap-6 sm:grid-cols-2">{a && <div><h2 className="mb-2 font-semibold">Delivering to</h2><p>{a.fullName}<br />{a.phone}<br />{[a.line1, a.area, a.district].filter(Boolean).join(', ')}</p></div>}<div><h2 className="mb-2 font-semibold">Payment</h2><p>{pay}</p></div></div></div>
  );
}
