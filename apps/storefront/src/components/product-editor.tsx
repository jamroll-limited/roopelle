'use client';
/**
 * Staff-only on-page product editor. Loaded by product-edit.tsx only for signed-in staff with product.write,
 * so customers never download it. Every change goes to the admin API, which checks permissions again.
 */
import type { ProductDetailDTO, ProductPatch } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { ArrowLeft, ArrowRight, ExternalLink, ImagePlus, Trash2, Upload } from 'lucide-react';
import Image from 'next/image';
import { useCallback, useEffect, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { refreshAfterStaffEdit } from '@/lib/staff-actions';
import { Dialog } from './dialog';
import { Field, Form } from './form';
import type { EditTarget, ReturnsInfo } from './product-edit';
import { RichText } from './rich-text';
import { useStore } from './store-provider';

interface Img { id: string; url: string; alt: string | null }
interface Variant { id: string; sku: string | null; name: string | null; regularPrice: string; salePrice: string | null; saleStartsAt: string | null; saleEndsAt: string | null; imageId: string | null; isActive: boolean; inventory: { quantity: number; trackInventory: boolean } | null; attributes: { attribute: { slug: string }; value: { slug: string } }[] }
interface Admin { id: string; name: string; sku: string | null; type: 'SIMPLE' | 'VARIABLE'; shortDescription: string | null; description: string | null; brandId: string | null; returnWindow: string | null; returnRules: string | null; images: Img[]; variants: Variant[] }
interface Attr { id: string; slug: string; name: string; values: { id: string; slug: string; value: string }[] }
type Save = (body: ProductPatch, done: string, o?: { keepOpen?: boolean; after?: (saved: Admin) => Promise<void> }) => Promise<Admin>;

const TITLES: Record<EditTarget, string> = { details: 'Edit title and summary', price: 'Edit price and SKU', brand: 'Edit brand', variants: 'Edit variations', images: 'Edit images', description: 'Edit description', returns: 'Edit returns' };
const WIDE = new Set<EditTarget>(['variants', 'images', 'description']);
const ACCEPT = 'image/jpeg,image/png,image/webp,image/avif';
const MONEY = /^\d{1,10}(\.\d{1,2})?$/;
const attrsOf = (v: Variant) => Object.fromEntries(v.attributes.map((a) => [a.attribute.slug, a.value.slug]));
/** The variations a save keeps, as the server and the admin editor count them. */
const kept = (p: Admin) => (p.type === 'SIMPLE' ? [p.variants.find((v) => v.isActive) ?? p.variants[0]].filter((v): v is Variant => !!v) : p.variants.filter((v) => v.attributes.length > 0));
const uploadImage = (productId: string, file: File) => { const fd = new FormData(); fd.append('image', file); return api<Img>(`/admin/products/${productId}/images`, 'POST', fd); };

function useAdminData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState('');
  // Cleared on close too: a reopened dialog must never start from the previous copy and then swap it out.
  useEffect(() => { setData(null); setError(''); if (!path) return; let live = true; api<T>(path).then((d) => { if (live) setData(d); }, (e: Error) => { if (live) setError(e.message); }); return () => { live = false; }; }, [path]);
  return { data, error, setData };
}

export function ProductEditor({ product, returns, on, setOn, open, close, canSettings, canStock }: { product: ProductDetailDTO; returns: ReturnsInfo; on: boolean; setOn: (v: boolean) => void; open: { target: EditTarget; variantId?: string } | null; close: () => void; canSettings: boolean; canStock: boolean }) {
  const { notify } = useStore();
  const p = useAdminData<Admin>(open ? `/admin/products/${product.id}` : null); const setP = p.setData;
  /** Drops the cached data; the action's answer carries the page as it is now, so it updates in place and open dialogs keep their state. */
  const refresh = useCallback(async (tags: string[] = ['products']) => refreshAfterStaffEdit(tags).then(() => true, () => { notify('Saved. Reload the page to see the change.'); return false; }), [notify]);
  const save: Save = async (body, done, o = {}) => {
    const saved = await api<Admin>(`/admin/products/${product.id}`, 'PATCH', body); setP(saved);
    await o.after?.(saved); if (await refresh()) notify(done); if (!o.keepOpen) close();
    return saved;
  };
  const admin = process.env.NEXT_PUBLIC_ADMIN_URL; const t = open?.target;
  const body = !t ? null : p.error ? <p role="alert" className="border border-brand bg-soft p-3 text-ink">{p.error}</p> : !p.data ? <p role="status">Loading the product…</p>
    : t === 'details' ? <Details p={p.data} save={save} />
    : t === 'price' ? <Price p={p.data} variantId={open.variantId} save={save} />
    : t === 'brand' ? <Brand p={p.data} save={save} />
    : t === 'images' ? <Images p={p.data} setP={setP} save={save} refresh={refresh} />
    : t === 'variants' ? <Variants p={p.data} setP={setP} save={save} refresh={refresh} canStock={canStock} />
    : t === 'description' ? <Description p={p.data} save={save} />
    : <Returns p={p.data} info={returns} canSettings={canSettings} save={save} refresh={refresh} close={close} />;
  return <>
    <div role="region" aria-label="Product editing" className="fixed bottom-[132px] left-3 z-40 flex items-center gap-1 rounded-full bg-ink py-1 pr-1.5 pl-4 text-sm text-white shadow-lg md:bottom-[88px] md:left-5">
      <span className="mr-1 font-semibold">Staff</span>
      <button type="button" aria-pressed={on} onClick={() => setOn(!on)} className="flex min-h-10 items-center gap-2 rounded-full px-2.5 hover:bg-white/10"><span aria-hidden className={`relative h-5 w-9 rounded-full transition-colors ${on ? 'bg-brand' : 'bg-white/35'}`}><span className={`absolute top-0.5 size-4 rounded-full bg-white transition-[left] ${on ? 'left-[18px]' : 'left-0.5'}`} /></span>Edit mode</button>
      {admin && <a href={`${admin}/products/${product.id}`} target="_blank" rel="noopener" className="flex min-h-10 items-center gap-1.5 rounded-full px-2.5 hover:bg-white/10">Open in admin<ExternalLink size={14} aria-hidden /><span className="sr-only">(opens in a new tab)</span></a>}
    </div>
    <Dialog open={!!open} onClose={close} title={t ? TITLES[t] : 'Edit product'} side={t && WIDE.has(t) ? 'full' : 'right'}>
      <div className={`grow overflow-y-auto p-5 ${t && WIDE.has(t) ? 'w-[min(900px,100vw)]' : ''}`}>{body}</div>
    </Dialog>
  </>;
}

function Details({ p, save }: { p: Admin; save: Save }) {
  return <Form submit="Save" onSubmit={async (v) => { await save({ name: v.name ?? '', sku: v.sku ?? null, shortDescription: v.shortDescription ?? null }, 'Title saved'); }}>
    <Field name="name" label="Product name" defaultValue={p.name} />
    <Field name="sku" label="Product SKU" optional defaultValue={p.sku ?? ''} hint="The SKU customers see under the price belongs to the variation: change it with the price." />
    <RichText name="shortDescription" label="Short description" optional initial={p.shortDescription ?? ''} />
  </Form>;
}

function Price({ p, variantId, save }: { p: Admin; variantId?: string; save: Save }) {
  const list = kept(p); const i = p.type === 'SIMPLE' ? 0 : list.findIndex((v) => v.id === variantId); const v = list[i];
  const [reg, setReg] = useState(v?.regularPrice ?? ''); const [sale, setSale] = useState(v?.salePrice ?? ''); const [sku, setSku] = useState(v?.sku ?? '');
  if (!v) return <p>Choose an option on the page first, then edit its price. To change every variation at once, use <b>Edit variations</b>.</p>;
  const now = Date.now(); const inWindow = (!v.saleStartsAt || new Date(v.saleStartsAt).getTime() <= now) && (!v.saleEndsAt || new Date(v.saleEndsAt).getTime() > now);
  const valid = MONEY.test(reg) && (!sale || MONEY.test(sale)); const onSale = valid && !!sale && Number(sale) < Number(reg) && inWindow;
  const date = (s: string) => new Date(s).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' });
  const n = `variants.${i}.`;
  return <Form submit="Save price" onSubmit={async () => { await save({ variants: list.map((x, k) => (k === i ? { id: x.id, regularPrice: reg, salePrice: sale || null, sku: sku || null } : { id: x.id })) }, 'Price saved'); }}>
    {p.type === 'VARIABLE' && <p className="font-semibold text-ink">{v.name ?? 'This variation'}</p>}
    <Field name={`${n}regularPrice`} label="Regular price" inputMode="decimal" value={reg} onChange={(e) => setReg(e.target.value)} />
    <Field name={`${n}salePrice`} label="Sale price" optional inputMode="decimal" value={sale} onChange={(e) => setSale(e.target.value)} hint="Leave empty for no sale. It must be lower than the regular price." />
    <Field name={`${n}sku`} label="SKU" optional value={sku} onChange={(e) => setSku(e.target.value)} />
    {(v.saleStartsAt || v.saleEndsAt) && <p className="text-sm">This sale is scheduled{v.saleStartsAt && ` from ${date(v.saleStartsAt)}`}{v.saleEndsAt && ` until ${date(v.saleEndsAt)}`}. Change the dates in the admin.</p>}
    <p role="status" className="bg-mist p-3 text-sm">{valid ? <>Customers will see <b className="text-brand">{formatBDT(onSale ? sale : reg)}</b>{onSale && <> instead of <del>{formatBDT(reg)}</del></>}</> : 'Enter amounts like 1250 or 1250.50.'}</p>
  </Form>;
}

function Brand({ p, save }: { p: Admin; save: Save }) {
  const brands = useAdminData<{ id: string; name: string }[]>('/admin/brands');
  if (brands.error) return <p role="alert">{brands.error}</p>; if (!brands.data) return <p role="status">Loading brands…</p>;
  return <Form submit="Save brand" onSubmit={async (v) => { await save({ brandId: v.brandId ?? null }, 'Brand saved'); }}>
    <Field name="brandId" label="Brand" as="select" optional defaultValue={p.brandId ?? ''}><option value="">No brand</option>{brands.data.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Field>
  </Form>;
}

/** Drop or choose files: each is uploaded at once. Order changes wait for "Save order", so uploads never lose them. */
function DropZone({ onFiles, label, hint }: { onFiles: (f: File[]) => void; label: string; hint?: string }) {
  const [over, setOver] = useState(false);
  return <label onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); onFiles([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'))); }} className={`grid cursor-pointer place-items-center gap-1.5 border-2 border-dashed p-6 text-center transition-colors focus-within:border-brand hover:border-brand hover:bg-soft ${over ? 'border-brand bg-soft' : 'border-line'}`}>
    <ImagePlus size={28} strokeWidth={1.5} aria-hidden className="text-brand" /><span className="font-semibold text-ink">{label}</span><span className="text-sm">{hint ?? 'Drop images here or choose them. JPEG, PNG, WebP or AVIF, up to 10 MB.'}</span>
    <input type="file" multiple accept={ACCEPT} aria-label={label} className="sr-only" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; onFiles(f); }} />
  </label>;
}

function Images({ p, setP, save, refresh }: { p: Admin; setP: (a: Admin) => void; save: Save; refresh: () => Promise<boolean> }) {
  const { notify } = useStore(); const [order, setOrder] = useState(p.images); const [busy, setBusy] = useState(0);
  const changed = order.map((m) => m.id).join() !== p.images.map((m) => m.id).join();
  const add = async (files: File[]) => {
    if (!files.length) return; setBusy((n) => n + files.length); const failed: string[] = []; let next = p; let why = '';
    for (const f of files) { try { const img = await uploadImage(p.id, f); next = { ...next, images: [...next.images, img] }; setP(next); setOrder((o) => [...o, img]); } catch (e) { failed.push(f.name); why = (e as Error).message; } finally { setBusy((n) => n - 1); } }
    if (!(await refresh()) && !failed.length) return; notify(failed.length ? `${failed.join(', ')} not uploaded: ${why}` : `${files.length === 1 ? 'Image' : `${files.length} images`} uploaded`);
  };
  const remove = async (m: Img, i: number) => {
    if (!confirm(`Delete image ${i + 1}? Variations using it will show the main image instead.`)) return;
    try { await api(`/admin/products/${p.id}/images/${m.id}`, 'DELETE'); setOrder((o) => o.filter((x) => x.id !== m.id)); setP({ ...p, images: p.images.filter((x) => x.id !== m.id), variants: p.variants.map((v) => (v.imageId === m.id ? { ...v, imageId: null } : v)) }); await refresh(); notify('Image deleted'); } catch (e) { notify((e as Error).message); }
  };
  const move = (i: number, d: number) => { const a = [...order]; [a[i], a[i + d]] = [a[i + d], a[i]]; setOrder(a); };
  const btn = 'grid size-10 place-items-center hover:bg-soft hover:text-brand disabled:opacity-30';
  return <Form onSubmit={async () => { await save({ imageIds: order.map((m) => m.id) }, 'Image order saved', { keepOpen: true }); }}>{({ busy: saving, error }) => <>
    {order.length > 0 ? <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4" aria-label="Product images">{order.map((m, i) => <li key={m.id} data-testid="edit-image">
      <span className="relative block aspect-square overflow-hidden bg-mist"><Image src={m.url} alt={m.alt ?? ''} fill sizes="200px" className="object-contain" />{i === 0 && <span className="absolute bottom-1 left-1 bg-ink px-1.5 text-xs text-white">Main</span>}</span>
      <div className="flex justify-between"><button type="button" className={btn} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move image ${i + 1} earlier`}><ArrowLeft size={16} aria-hidden /></button><button type="button" className={btn} disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label={`Move image ${i + 1} later`}><ArrowRight size={16} aria-hidden /></button><button type="button" className={btn} onClick={() => remove(m, i)} aria-label={`Delete image ${i + 1}`}><Trash2 size={16} aria-hidden /></button></div>
    </li>)}</ul> : <p>This product has no images yet.</p>}
    <DropZone label="Add images" onFiles={add} />{busy > 0 && <p role="status">Uploading {busy} {busy === 1 ? 'image' : 'images'}…</p>}
    {error}<div className="flex flex-wrap items-center gap-3"><button className="btn" disabled={!changed || saving}>Save order</button><span className="text-sm">{changed ? 'The new order is not saved yet.' : 'The first image is the main one.'}</span></div>
  </>}</Form>;
}

interface Draft { key: string; id?: string; sku: string; regularPrice: string; salePrice: string; isActive: boolean; imageId: string; attributes: Record<string, string>; stock: string; quantity: number | null; tracked: boolean }
let seq = 0;
const toDraft = (v: Variant): Draft => ({ key: v.id, id: v.id, sku: v.sku ?? '', regularPrice: v.regularPrice, salePrice: v.salePrice ?? '', isActive: v.isActive, imageId: v.imageId ?? '', attributes: attrsOf(v), stock: String(v.inventory?.quantity ?? 0), quantity: v.inventory?.quantity ?? null, tracked: v.inventory?.trackInventory ?? true });
const blank = (): Draft => ({ key: `new-${seq++}`, sku: '', regularPrice: '', salePrice: '', isActive: true, imageId: '', attributes: {}, stock: '0', quantity: null, tracked: true });

function Variants({ p, setP, save, refresh, canStock }: { p: Admin; setP: (a: Admin) => void; save: Save; refresh: () => Promise<boolean>; canStock: boolean }) {
  const { notify } = useStore(); const attrs = useAdminData<Attr[]>('/admin/attributes');
  const [type, setType] = useState(p.type); const [vs, setVs] = useState(() => kept(p).map(toDraft)); const [images, setImages] = useState(p.images);
  const [varAttrs, setVarAttrs] = useState(() => [...new Set(kept(p).flatMap((v) => v.attributes.map((a) => a.attribute.slug)))]);
  const shown = type === 'SIMPLE' ? vs.slice(0, 1) : vs;
  const set = (key: string, d: Partial<Draft>) => setVs((x) => x.map((v) => (v.key === key ? { ...v, ...d } : v)));
  const uploadFor = async (key: string, files: File[]) => {
    const f = files[0]; if (!f) return;
    try { const img = await uploadImage(p.id, f); setImages((x) => [...x, img]); setP({ ...p, images: [...p.images, img] }); set(key, { imageId: img.id }); await refresh(); notify('Image uploaded. Save the variations to use it for this one.'); } catch (e) { notify((e as Error).message); }
  };
  const submit = async () => {
    if (type === 'VARIABLE' && !varAttrs.length) throw new RequestError(400, 'Choose at least one attribute for the variations.');
    if (type === 'VARIABLE' && shown.some((d) => varAttrs.some((a) => !d.attributes[a]))) throw new RequestError(400, 'Choose a value for every variation attribute.');
    const variants = shown.map((d) => ({ ...(d.id ? { id: d.id } : { stockQuantity: Number(d.stock || 0), trackInventory: true }), sku: d.sku || null, regularPrice: d.regularPrice, salePrice: d.salePrice || null, isActive: d.isActive, imageId: d.imageId || null, attributes: type === 'VARIABLE' ? Object.fromEntries(varAttrs.map((a) => [a, d.attributes[a]])) : {} }));
    // Saved stock changes through an inventory adjustment, so the change is recorded like one made in the admin.
    const stock = canStock ? shown.filter((d) => d.id && d.tracked && d.quantity !== null && d.stock !== '' && Number(d.stock) !== d.quantity) : [];
    await save({ type, variants }, 'Variations saved', { after: async () => { for (const d of stock) await api('/admin/inventory/adjust', 'POST', { variantId: d.id, mode: 'set', quantity: Number(d.stock), note: 'Changed on the product page' }); } });
  };
  const box = 'rounded-none border border-line p-4';
  return <Form onSubmit={submit}>{({ busy, error }) => <>
    <div className="flex flex-wrap items-end gap-4">
      <div className="w-56"><label className="label" htmlFor="ed-type">Product type</label><select id="ed-type" className="field" value={type} onChange={(e) => setType(e.target.value as Admin['type'])}><option value="SIMPLE">Simple</option><option value="VARIABLE">With variations</option></select></div>
      {type === 'VARIABLE' && (attrs.data ? <fieldset><legend className="label">Variation attributes</legend><div className="flex flex-wrap gap-x-4">{attrs.data.map((a) => <label key={a.id} className="flex min-h-10 items-center gap-2"><input type="checkbox" className="tick mt-0" checked={varAttrs.includes(a.slug)} onChange={(e) => setVarAttrs(e.target.checked ? [...varAttrs, a.slug] : varAttrs.filter((x) => x !== a.slug))} />{a.name}</label>)}</div></fieldset> : <p role="status">{attrs.error || 'Loading attributes…'}</p>)}
    </div>
    {type === 'SIMPLE' && vs.length > 1 && <p className="bg-soft p-3 text-ink">A simple product has one price: only the first variation is kept, the others stop being sold.</p>}
    {shown.map((d, i) => { const n = `variants.${i}.`; return <fieldset key={d.key} className={box} data-testid="edit-variant"><legend className="px-1 font-semibold text-ink">{type === 'SIMPLE' ? 'Price and stock' : `Variation ${i + 1}`}{!d.id && ' (new)'}</legend>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {type === 'VARIABLE' && attrs.data && varAttrs.map((a) => { const at = attrs.data!.find((x) => x.slug === a); if (!at) return null; return <div key={a}><label className="label" htmlFor={`${d.key}-${a}`}>{at.name}</label><select id={`${d.key}-${a}`} className="field" value={d.attributes[a] ?? ''} onChange={(e) => set(d.key, { attributes: { ...d.attributes, [a]: e.target.value } })}><option value="">Choose</option>{at.values.map((x) => <option key={x.id} value={x.slug}>{x.value}</option>)}</select></div>; })}
        <Field name={`${n}sku`} label="SKU" optional value={d.sku} onChange={(e) => set(d.key, { sku: e.target.value })} />
        <Field name={`${n}regularPrice`} label="Regular price" inputMode="decimal" value={d.regularPrice} onChange={(e) => set(d.key, { regularPrice: e.target.value })} />
        <Field name={`${n}salePrice`} label="Sale price" optional inputMode="decimal" value={d.salePrice} onChange={(e) => set(d.key, { salePrice: e.target.value })} />
        {!d.id ? <Field name={`${n}stockQuantity`} label="Opening stock" type="number" min={0} step={1} value={d.stock} onChange={(e) => set(d.key, { stock: e.target.value })} />
          : d.tracked && d.quantity !== null && (canStock ? <Field name={`${n}stock`} label="In stock" optional type="number" min={0} step={1} value={d.stock} onChange={(e) => set(d.key, { stock: e.target.value })} /> : <div><p className="label">In stock</p><p className="flex min-h-11 items-center">{d.quantity}</p></div>)}
      </div>
      <fieldset className="mt-4"><legend className="label">Image for this variation</legend><div className="flex flex-wrap items-center gap-2">
        <label className={`flex min-h-16 cursor-pointer items-center border px-3 text-sm has-focus-visible:outline-2 has-focus-visible:outline-brand ${d.imageId ? 'border-line' : 'border-brand bg-soft text-ink'}`}><input type="radio" className="sr-only" name={`${d.key}-img`} checked={!d.imageId} onChange={() => set(d.key, { imageId: '' })} />Main image</label>
        {images.map((m, k) => <label key={m.id} className={`relative size-16 cursor-pointer overflow-hidden border-2 bg-mist has-focus-visible:outline-2 has-focus-visible:outline-brand ${d.imageId === m.id ? 'border-brand' : 'border-transparent'}`}><input type="radio" className="sr-only" name={`${d.key}-img`} aria-label={`Image ${k + 1}`} checked={d.imageId === m.id} onChange={() => set(d.key, { imageId: m.id })} /><Image src={m.url} alt="" fill sizes="64px" className="object-contain" /></label>)}
        <label className="flex min-h-16 cursor-pointer items-center gap-2 border border-dashed border-brand px-3 text-sm font-semibold text-brand focus-within:outline-2 focus-within:outline-brand hover:bg-soft"><Upload size={16} aria-hidden />Upload image<input type="file" accept={ACCEPT} aria-label={`Upload an image for ${type === 'SIMPLE' ? 'the product' : `variation ${i + 1}`}`} className="sr-only" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void uploadFor(d.key, f); }} /></label>
      </div></fieldset>
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2"><label className="flex min-h-10 items-center gap-2.5"><input type="checkbox" className="tick mt-0" checked={d.isActive} onChange={(e) => set(d.key, { isActive: e.target.checked })} />Available for sale</label>{type === 'VARIABLE' && vs.length > 1 && <button type="button" className="min-h-10 underline hover:text-brand" onClick={() => setVs((x) => x.filter((y) => y.key !== d.key))}>Remove variation{d.id && <span className="sr-only"> {i + 1}</span>}</button>}</div>
    </fieldset>; })}
    {type === 'VARIABLE' && <button type="button" className="btn btn-outline w-fit" onClick={() => setVs((x) => [...x, blank()])}>Add variation</button>}
    <p className="text-sm">Removed variations stop being sold; past orders keep them.</p>
    {error}<button className="btn w-fit" disabled={busy}>Save variations</button>
  </>}</Form>;
}

function Description({ p, save }: { p: Admin; save: Save }) {
  return <Form submit="Save description" onSubmit={async (v) => { await save({ description: v.description ?? null }, 'Description saved'); }}>
    <RichText name="description" label="Product description" optional initial={p.description ?? ''} />
  </Form>;
}

/** Returns text for this product only, or the store's own text that every product without its own shows. */
function Returns({ p, info, canSettings, save, refresh, close }: { p: Admin; info: ReturnsInfo; canSettings: boolean; save: Save; refresh: (tags?: string[]) => Promise<boolean>; close: () => void }) {
  const { notify } = useStore(); const [scope, setScope] = useState<'product' | 'store'>('product'); const own = !!(p.returnWindow || p.returnRules);
  const radio = (v: 'product' | 'store', label: string, hint: string, disabled?: boolean) => <label className={`flex gap-3 border p-3 ${scope === v ? 'border-brand bg-soft' : 'border-line'} ${disabled ? 'opacity-60' : 'cursor-pointer'}`}><input type="radio" className="radio mt-0.5" name="scope" checked={scope === v} disabled={disabled} onChange={() => setScope(v)} /><span><b className="text-ink">{label}</b><span className="block text-sm">{hint}</span></span></label>;
  return <div className="grid gap-5">
    <fieldset className="grid gap-2"><legend className="label">Apply to</legend>{radio('product', 'This product only', own ? 'This product has its own text.' : 'This product uses the store’s text now.')}{radio('store', 'Every product', canSettings ? 'Changes the store setting. Products with their own text keep it.' : 'You need permission to change store settings.', !canSettings)}</fieldset>
    <Form key={scope} onSubmit={async (v) => {
      if (scope === 'product') { await save({ returnWindow: v.returnWindow ?? null, returnRules: v.returnRules ?? null }, 'Returns saved for this product'); return; }
      await api('/admin/settings/store.returnWindow', 'PUT', { value: v.returnWindow ?? '' }); await api('/admin/settings/store.returnRules', 'PUT', { value: v.returnRules ?? '' });
      if (await refresh(['content'])) notify('Returns saved for every product'); close();
    }}>{({ busy, error }) => <>
      <Field name="returnWindow" label="Product returns" optional={scope === 'product'} defaultValue={scope === 'product' ? (p.returnWindow ?? '') : info.storeWindow} placeholder={scope === 'product' ? info.storeWindow : undefined} hint={scope === 'product' ? 'Shown next to “Product Returns:”. Leave empty to use the store’s text.' : 'Shown next to “Product Returns:”.'} />
      <Field name="returnRules" label="Return rules, one per line" as="textarea" optional defaultValue={scope === 'product' ? (p.returnRules ?? '') : info.storeRules} placeholder={scope === 'product' ? info.storeRules : undefined} hint="Listed under Returns in “Shipping and Returns”." />
      <p className="text-sm">Delivery charges in that section come from the shipping zones in the admin.</p>
      {error}<div className="flex flex-wrap gap-3"><button className="btn" disabled={busy}>Save returns</button>{scope === 'product' && own && <button type="button" className="btn btn-outline" disabled={busy} onClick={async () => { try { await save({ returnWindow: null, returnRules: null }, 'This product now uses the store’s returns text'); } catch (e) { notify((e as Error).message); } }}>Use the store’s text</button>}</div>
    </>}</Form>
  </div>;
}
