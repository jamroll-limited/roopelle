'use client';
import { Star } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { Field, Form } from './form';
import { useStore } from './store-provider';
export function ReviewForm({ slug }: { slug: string }) {
  const { user } = useStore(); const [done, setDone] = useState(false); const [rating, setRating] = useState(0); const [over, setOver] = useState(0); const shown = over || rating;
  if (!user) return <p><Link href="/my-account" className="text-brand underline">Sign in</Link> to write a review.</p>;
  if (done) return <p role="status">Thank you. Your review will appear after it is approved.</p>;
  return <Form className="grid justify-items-start gap-4 [&>div]:w-full" submit="Submit" onSubmit={async (v) => { if (!rating) throw new RequestError(400, 'Choose a rating from 1 to 5 stars.'); await api(`/products/${slug}/reviews`, 'POST', { body: v.body, rating }); setDone(true); }}>
    <fieldset className="flex items-center gap-3"><legend className="mark float-left text-ink">Your rating</legend><div className="flex" onPointerLeave={() => setOver(0)}>{[1, 2, 3, 4, 5].map((n) => <label key={n} className="grid size-8 cursor-pointer place-items-center has-focus-visible:outline-2 has-focus-visible:outline-brand" onPointerEnter={() => setOver(n)}><input type="radio" name="stars" value={n} checked={rating === n} onChange={() => setRating(n)} className="sr-only" /><Star size={18} aria-hidden className={n <= shown ? 'fill-star text-star' : 'text-body'} /><span className="sr-only">{n} {n === 1 ? 'star' : 'stars'}</span></label>)}</div></fieldset>
    <Field name="body" label="Your review" mark as="textarea" /></Form>;
}
