'use client';
import { useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { trackLead } from '@/lib/tracking';
export function ProductRequestForm() {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle'); const [err, setErr] = useState<RequestError | null>(null);
  if (state === 'done') return <p role="status" className="bg-white p-8 text-ink">Thank you. We’ll contact you when we find it.</p>;
  const f = (name: string, label: string, required = true, type = 'text') => <div><label className="label" htmlFor={`pr-${name}`}>{label}{required ? '' : ' (optional)'}</label><input id={`pr-${name}`} name={name} type={type} required={required} className="field" aria-invalid={!!err?.fields[name]} />{err?.fields[name] && <p className="mt-1 text-sm text-brand">{err.fields[name]}</p>}</div>;
  return (
    <form className="grid gap-4 bg-white p-6 md:p-8" onSubmit={async (e) => { e.preventDefault(); setErr(null); setState('busy'); const fd = new FormData(e.currentTarget); const file = fd.get('image'); if (file instanceof File && !file.size) fd.delete('image'); try { await api('/product-requests', 'POST', fd); const contact = String(fd.get('contact') ?? ''); trackLead('product_request', { label: `${String(fd.get('productName') ?? '')} (${String(fd.get('brandName') ?? '')})`, ...(contact.includes('@') ? { email: contact } : { phone: contact }) }); setState('done'); } catch (x) { setErr(x as RequestError); setState('idle'); } }}>
      {f('productName', 'Product name')}{f('brandName', 'Brand name')}{f('contact', 'Email or phone number')}{f('referenceUrl', 'Link to the product', false, 'url')}
      <div><label className="label" htmlFor="pr-image">Reference image (optional)</label><input id="pr-image" name="image" type="file" accept="image/jpeg,image/png,image/webp" className="field" /><p className="mt-1 text-sm">JPEG, PNG or WebP, up to 10 MB. Add a link or an image.</p></div>
      {err && <p role="alert" className="text-brand">{err.message}</p>}<button className="btn" disabled={state === 'busy'}>Request product</button>
    </form>
  );
}
