'use client';
import type { MerchandiseReportDTO } from '@roopelle/shared';
import { BANNER_LINK_TYPES, BANNER_PLACEMENTS, PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import { ImagePlus } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { ChoiceChips } from './choice-chips';
import { Field, Form } from './form';
import { ListPicker, ProductPicker } from './picker';
import { useAdmin } from './shell';
import { A, Act, Badge, day, dhakaIso, Dialog, Head, label, localDate, State, Table, useData } from './ui';

type Row = Record<string, unknown> & { id: string };
export interface FieldDef { name: string; label: string; kind?: 'text' | 'textarea' | 'number' | 'money' | 'check' | 'date' | 'select' | 'image' | 'lines' | 'features' | 'products' | 'categories' | 'link' | 'part'; options?: [string, string][] | 'categories'; ordered?: boolean; optional?: boolean; hint?: string; initial?: unknown }
export interface Resource { title: string; noun: string; path: string; perm: string; columns: [string, (r: Row) => React.ReactNode][]; fields: FieldDef[]; canDelete?: boolean; deleteNote?: string; /** Rows that show no Edit or Delete, such as built-in ones. */ locked?: (r: Row) => boolean; fromRow?: (r: Row) => Row; toBody?: (b: Record<string, unknown>, row: Row | null) => Record<string, unknown> }

function ImageField({ d, value }: { d: FieldDef; value: string }) {
  const [url, setUrl] = useState(value); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const upload = async (f: File) => { const fd = new FormData(); fd.append('image', f); setBusy(true); try { setUrl((await api<{ url: string }>('/admin/media', 'POST', fd)).url); setErr(''); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } };
  return <div className="grid gap-3"><p className="label mb-0">{d.label}{d.optional && <span className="font-normal"> (optional)</span>}</p>
    <div className="flex flex-wrap items-center gap-4"><span className="grid size-24 shrink-0 place-items-center overflow-hidden rounded-2xl border border-line bg-page">{url ? <img src={url} alt="" className="size-full object-contain" /> : <ImagePlus size={26} strokeWidth={1.5} aria-hidden className="text-body" />}</span>
      <div className="grid gap-2"><div className="flex flex-wrap gap-2"><label className={`btn btn-outline btn-sm cursor-pointer focus-within:ring-2 focus-within:ring-brand ${busy ? 'pointer-events-none opacity-60' : ''}`}>{busy ? 'Uploading…' : url ? 'Replace image' : 'Upload image'}<input type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} /></label>{url && <button type="button" className="btn btn-soft btn-sm" onClick={() => setUrl('')}>Remove</button>}</div>
        <p className="text-sm">JPEG, PNG, WebP or AVIF.{d.hint ? ` ${d.hint}` : ''}</p></div></div>
    <details className="text-sm"><summary className="cursor-pointer text-body hover:text-ink">Or use an image address</summary><div className="mt-2"><Field name={d.name} label="Image address" optional value={url} onChange={(e) => setUrl(e.target.value)} /></div></details>
    {err && <p role="alert" className="text-sm text-brand">{err}</p>}</div>;
}
const SHORT = new Set<FieldDef['kind']>(['text', 'number', 'money', 'date', 'select', 'check']);
const LINK_LABELS: Record<string, string> = { PRODUCT: 'Product', CATEGORY: 'Category', BRAND: 'Brand', OFFER_PAGE: 'Offer page', URL: 'Web address' };
const LINK_HINTS: Record<string, string> = { OFFER_PAGE: 'A page of this store, for example /shop?onSale=true', URL: 'A full web address (https://…) or a page of this store starting with /' };
/** Link type and its target in one control; the target control follows the type. The `part` field after it (linkValue) only collects the target. */
function LinkField({ d, type: saved, value }: { d: FieldDef; type: string; value: string }) {
  const [type, setType] = useState(saved);
  const cats = useData<{ id: string; path: string; isActive: boolean }[]>(type === 'CATEGORY' ? '/admin/categories' : null);
  const brands = useData<{ id: string; name: string; isActive: boolean }[]>(type === 'BRAND' ? '/admin/brands' : null);
  const initial = type === saved && value ? [value] : [];
  let target: React.ReactNode = null;
  if (type === 'PRODUCT') target = <ProductPicker key={type} name="linkValue" label="Product" noun="product" plural="products" single initial={initial} />;
  else if (type === 'CATEGORY' || type === 'BRAND') {
    const list = type === 'CATEGORY' ? cats : brands;
    const options = type === 'CATEGORY' ? (cats.data ?? []).map((c) => ({ id: c.id, label: `${c.path}${c.isActive ? '' : ', inactive'}` })) : (brands.data ?? []).map((b) => ({ id: b.id, label: `${b.name}${b.isActive ? '' : ', inactive'}` }));
    target = !list.data ? <p role={list.error ? 'alert' : 'status'}>{list.error || 'Loading…'}</p> : <ListPicker key={type} name="linkValue" label={LINK_LABELS[type]} noun={type.toLowerCase()} plural={type === 'CATEGORY' ? 'categories' : 'brands'} single initial={initial} options={options} />;
  } else if (type) target = <Field key={type} name="linkValue" label={LINK_LABELS[type]} hint={LINK_HINTS[type]} defaultValue={type === saved ? value : ''} />;
  return <div className="grid gap-4"><Field name={d.name} label={d.label} as="select" optional hint={d.hint} value={type} onChange={(e) => setType(e.target.value)}><option value="">No link</option>{BANNER_LINK_TYPES.map((t) => <option key={t} value={t}>{LINK_LABELS[t]}</option>)}</Field>{target}</div>;
}
/** Fields whose form value is one entry per line. */
const isList = (f: FieldDef) => f.kind === 'lines' || f.kind === 'features' || f.kind === 'products' || f.kind === 'categories';
export function Crud({ r, extra }: { r: Resource; extra?: React.ReactNode }) {
  const q = useData<Row[]>(`/admin/${r.path}`); const { can, notify } = useAdmin(); const [edit, setEdit] = useState<Row | 'new' | null>(null); const needCats = r.fields.some((f) => f.options === 'categories' || f.kind === 'categories'); const cats = useData<{ id: string; name: string; path: string; isActive: boolean }[]>(needCats && edit ? '/admin/categories' : null);
  const wantsNew = useSearchParams().has('new'); const router = useRouter(); const path = usePathname();
  useEffect(() => { if (wantsNew) { setEdit('new'); router.replace(path); } }, [wantsNew, router, path]);
  const write = can(r.perm); const row: Partial<Row> = edit && edit !== 'new' ? (r.fromRow?.(edit) ?? edit) : {}; const isNew = edit === 'new';
  const submit = async (v: Record<string, string>) => {
    let b: Record<string, unknown> = {};
    for (const f of r.fields) { const x = v[f.name]; b[f.name] = f.kind === 'check' ? x === 'on' : x === undefined ? (isList(f) ? [] : f.name === 'slug' ? undefined : f.kind === 'number' ? (f.optional ? null : 0) : null) : f.kind === 'number' ? Number(x) : f.kind === 'date' ? dhakaIso(x) : isList(f) ? x.split('\n').map((s) => s.trim()).filter(Boolean) : x; }
    b = r.toBody?.(b, isNew ? null : (edit as Row)) ?? b;
    await api(isNew ? `/admin/${r.path}` : `/admin/${r.path}/${(edit as Row).id}`, isNew ? 'POST' : 'PUT', b);
    setEdit(null); notify(`${r.noun} saved`); await Promise.all([q.reload(), cats.reload()]);
  };
  return <><Head title={r.title}>{extra}{write && <button type="button" className="btn" onClick={() => setEdit('new')}>Add {r.noun.toLowerCase()}</button>}</Head>
    <State {...q}>{q.data && <Table heads={[...r.columns.map((c) => c[0]), ...(write ? [''] : [])]} empty={`No ${r.title.toLowerCase()} yet.`}>{q.data.map((x) => <tr key={x.id}>{r.columns.map(([h, f]) => <td key={h}>{f(x)}</td>)}{write && <td className="whitespace-nowrap">{r.locked?.(x) ? <Badge value="Built in" tone="muted" /> : <span className="acts"><Act aria-label={`Edit ${String(x.name ?? x.title ?? x.code ?? x.slug ?? r.noun)}`} onClick={() => setEdit(x)}>Edit</Act>{r.canDelete && <Act danger aria-label={`Delete ${String(x.name ?? x.title ?? x.code ?? r.noun)}`} onClick={async () => { if (!confirm(`Delete ${String(x.name ?? x.title ?? x.code ?? `this ${r.noun.toLowerCase()}`)}? ${r.deleteNote ?? 'This cannot be undone.'}`)) return; try { await api(`/admin/${r.path}/${x.id}`, 'DELETE'); notify(r.path === 'coupons' ? 'Coupon removed from use' : `${r.noun} deleted`); await q.reload(); } catch (e) { notify((e as Error).message); } }}>Delete</Act>}</span>}</td>}</tr>)}</Table>}</State>
    <Dialog open={!!edit} onClose={() => setEdit(null)} title={isNew ? `Add ${r.noun.toLowerCase()}` : `Edit ${r.noun.toLowerCase()}`}>{needCats && !cats.data ? <p role={cats.error ? 'alert' : 'status'}>{cats.error || 'Loading categories…'}</p> : <Form className="grid gap-x-4 gap-y-5 sm:grid-cols-2" onSubmit={submit}>{({ busy, error }) => <>{r.fields.map((f) => {
      const cur = row[f.name] ?? f.initial; const opts = f.options === 'categories' ? (cats.data ?? []).filter((c) => c.id !== row.id).map((c): [string, string] => [c.id, c.path]) : f.options;
      const field = (() => {
        if (f.kind === 'check') return <label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-line px-3 text-ink"><input type="checkbox" className="check" name={f.name} defaultChecked={cur === undefined ? false : !!cur} />{f.label}</label>;
        if (f.kind === 'image') return <ImageField d={f} value={String(cur ?? '')} />;
        if (f.kind === 'link') return <LinkField d={f} type={String(row.linkType ?? '')} value={String(row.linkValue ?? '')} />;
        if (f.kind === 'part') return null;
        if (f.kind === 'features') return <ChoiceChips name={f.name} label={f.label} initial={Array.isArray(cur) ? cur : []} maxLength={80} limit={6} hint="Add up to six points in display order." />;
        if (f.kind === 'products') return <ProductPicker name={f.name} label={f.label} noun="product" plural="products" ordered={f.ordered} hint={f.hint} initial={(cur as string[] | undefined) ?? []} />;
        if (f.kind === 'categories') return <ListPicker name={f.name} label={f.label} noun="category" plural="categories" hint={f.hint} initial={(cur as string[] | undefined) ?? []} options={(cats.data ?? []).map((c) => ({ id: c.id, label: `${c.path}${c.isActive ? '' : ', inactive'}` }))} />;
        if (f.kind === 'select') return <Field name={f.name} label={f.label} as="select" optional={f.optional} hint={f.hint} defaultValue={String(cur ?? '')}>{f.optional && <option value="">None</option>}{opts!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Field>;
        return <Field name={f.name} label={f.label} optional={f.optional} hint={f.hint} as={f.kind === 'textarea' || f.kind === 'lines' ? 'textarea' : undefined} type={f.kind === 'number' ? 'number' : f.kind === 'date' ? 'datetime-local' : 'text'} inputMode={f.kind === 'money' ? 'decimal' : undefined} defaultValue={f.kind === 'date' ? localDate(cur) : f.kind === 'lines' ? ((cur as string[] | undefined) ?? []).join('\n') : String(cur ?? '')} />;
      })();
      // Short inputs sit two to a row; text areas, pictures and pickers take the whole width.
      return field && <div key={f.name} className={SHORT.has(f.kind ?? 'text') ? 'min-w-0' : 'min-w-0 sm:col-span-2'}>{field}</div>; })}
      {error && <div className="sm:col-span-2">{error}</div>}
      <div className="sticky bottom-0 -mx-6 -mb-5 flex justify-end gap-2 border-t border-line bg-white px-6 py-4 sm:col-span-2"><button type="button" className="btn btn-outline" onClick={() => setEdit(null)}>Cancel</button><button className="btn" disabled={busy}>{busy ? 'Saving…' : `Save ${r.noun.toLowerCase()}`}</button></div></>}</Form>}</Dialog></>;
}
const yes = (v: unknown) => (v ? 'Yes' : 'No'); const S = (v: unknown) => String(v ?? '—');
const when = (v: unknown) => day(v as string | null); const live = (v: unknown) => <Badge value={v ? 'ACTIVE' : 'DISABLED'} />;
/** Shop name; links to the ledger page for people who may see ledgers. */
function SupplierName({ r }: { r: Row }) { const { can } = useAdmin(); return can(P.LEDGER_VIEW) ? <A href={`/suppliers/${r.id}`}>{S(r.name)}</A> : <>{S(r.name)}</>; }
const ACTIVE: FieldDef = { name: 'isActive', label: 'Active', kind: 'check', initial: true };
const SORT: FieldDef = { name: 'sortOrder', label: 'Sort order', kind: 'number', initial: 0 };
const SEO: FieldDef[] = [{ name: 'seoTitle', label: 'Search title', optional: true }, { name: 'seoDescription', label: 'Search description', kind: 'textarea', optional: true }];
const DATES: FieldDef[] = [{ name: 'startsAt', label: 'Starts', kind: 'date', optional: true }, { name: 'endsAt', label: 'Ends', kind: 'date', optional: true }];
/** Lines are matched to saved values by text. One changed line out of the same number of lines is a rename; anything else adds. */
function attributeBody(b: Record<string, unknown>, row: Row | null) {
  const lines = (b.values as string[]).map((v) => { const m = /^(.*\S)\s+(#[0-9a-f]{6})$/i.exec(v); return { value: m?.[1] ?? v, colorHex: m?.[2] ?? null }; });
  const old = (row?.values ?? []) as { id: string; value: string }[]; const same = (a: string, c: string) => a.toLowerCase() === c.toLowerCase();
  const gone = old.filter((o) => !lines.some((l) => same(l.value, o.value))); const added = lines.filter((l) => !old.some((o) => same(l.value, o.value))); const rename = gone.length === 1 && added.length === 1 && lines.length === old.length;
  return { ...b, values: lines.map((l) => ({ ...l, id: old.find((o) => same(o.value, l.value))?.id ?? (rename && l === added[0] ? gone[0].id : undefined) })) };
}
export const RESOURCES = {
  categories: { title: 'Categories', noun: 'Category', path: 'categories', perm: P.CATALOG_EDIT, canDelete: true, deleteNote: 'Products stay, but lose this category.', columns: [['Name', (r) => <span style={{ paddingLeft: Number(r.depth) * 20 }}>{S(r.name)}</span>], ['Path', (r) => S(r.path)], ['Products', (r) => S(r.productCount)], ['In menu', (r) => yes(r.showInMenu)], ['Status', (r) => live(r.isActive)]], fields: [{ name: 'name', label: 'Name' }, { name: 'slug', label: 'URL slug', optional: true }, { name: 'parentId', label: 'Parent category', kind: 'select', options: 'categories', optional: true }, { name: 'description', label: 'Description', kind: 'textarea', optional: true }, { name: 'imageUrl', label: 'Image', kind: 'image', optional: true }, SORT, ACTIVE, { name: 'showInMenu', label: 'Show in main menu', kind: 'check' }, ...SEO] },
  brands: { title: 'Brands', noun: 'Brand', path: 'brands', perm: P.CATALOG_EDIT, canDelete: true, deleteNote: 'A brand with products cannot be deleted. Deactivate it instead.', columns: [['Logo', (r) => (r.logoUrl ? <img src={String(r.logoUrl)} alt="" className="size-10 rounded-lg object-contain" /> : '—')], ['Name', (r) => <A href={`/inventory?brandId=${r.id}`}>{S(r.name)}</A>], ['Country', (r) => S(r.country)], ['URL slug', (r) => S(r.slug)], ['Products', (r) => S(r.productCount)], ['Stock value', (r) => (r.stockValue == null ? '—' : formatBDT(String(r.stockValue)))], ['Featured', (r) => yes(r.isFeatured)], ['Status', (r) => live(r.isActive)]], fields: [{ name: 'name', label: 'Name' }, { name: 'slug', label: 'URL slug', optional: true }, { name: 'country', label: 'Country', optional: true }, { name: 'logoUrl', label: 'Logo', kind: 'image', optional: true }, { name: 'description', label: 'Description', kind: 'textarea', optional: true }, SORT, { name: 'isFeatured', label: 'Show on homepage', kind: 'check' }, ACTIVE, ...SEO] },
  suppliers: { title: 'Suppliers', noun: 'Supplier', path: 'suppliers', perm: P.SUPPLIER_EDIT, canDelete: true, deleteNote: 'A supplier with an opening balance cannot be deleted. Deactivate it instead.', locked: (r) => !!r.isSystem, columns: [['Shop name', (r) => <SupplierName r={r} />], ['Owner', (r) => S(r.ownerName)], ['Phone', (r) => S(r.phone)], ['Opening balance', (r) => formatBDT(String(r.openingBalance))], ['Status', (r) => live(r.isActive)]], fields: [{ name: 'name', label: 'Shop name' }, { name: 'ownerName', label: 'Owner', optional: true }, { name: 'phone', label: 'Phone', optional: true, hint: 'A Bangladeshi mobile number, for example 01712345678.' }, { name: 'address', label: 'Address', kind: 'textarea', optional: true }, { name: 'openingBalance', label: 'Opening balance', kind: 'money', initial: '0', hint: 'What you already owed this supplier when you started using the system.' }, { name: 'creditDays', label: 'Credit days', kind: 'number', optional: true, hint: 'Days after the invoice date a purchase must be paid. Leave blank if you agreed no term.' }, ACTIVE] },
  attributes: { title: 'Attributes', noun: 'Attribute', path: 'attributes', perm: P.CATALOG_EDIT, columns: [['Name', (r) => S(r.name)], ['Values', (r) => (r.values as { value: string }[]).map((v) => v.value).join(', ')], ['Filter', (r) => yes(r.isFilterable)]], fields: [{ name: 'name', label: 'Name' }, { name: 'type', label: 'Type', kind: 'select', options: [['SELECT', 'List'], ['COLOR', 'Colour'], ['TEXT', 'Text']], initial: 'SELECT' }, { name: 'values', label: 'Values, one per line', kind: 'lines', hint: 'For colours, add a code: Rose #BF1740. Changing one line renames that value on every product. Removing a line keeps the value.' }, { name: 'isFilterable', label: 'Customers can filter by this', kind: 'check', initial: true }, SORT], fromRow: (r) => ({ ...r, values: (r.values as { value: string; colorHex: string | null }[]).map((v) => `${v.value}${v.colorHex ? ` ${v.colorHex}` : ''}`) }), toBody: attributeBody },
  coupons: { title: 'Coupons', noun: 'Coupon', path: 'coupons', perm: P.PROMOTION_EDIT, canDelete: true, deleteNote: 'A coupon that was already used is switched off instead.', columns: [['Code', (r) => <b className="text-ink">{S(r.code)}</b>], ['Discount', (r) => (r.type === 'PERCENT' ? `${Number(r.value)}%` : r.type === 'FIXED' ? formatBDT(String(r.value)) : 'Free delivery')], ['Used', (r) => `${S(r.usedCount)}${r.usageLimit ? ` of ${S(r.usageLimit)}` : ''}`], ['Ends', (r) => when(r.endsAt)], ['Status', (r) => live(r.isActive)]], fields: [{ name: 'code', label: 'Code' }, { name: 'description', label: 'Description', optional: true }, { name: 'type', label: 'Type', kind: 'select', options: [['PERCENT', 'Percentage'], ['FIXED', 'Fixed amount'], ['FREE_SHIPPING', 'Free delivery']], initial: 'PERCENT' }, { name: 'value', label: 'Value', kind: 'money', initial: '0' }, { name: 'minSubtotal', label: 'Minimum subtotal', kind: 'money', optional: true }, { name: 'maxDiscount', label: 'Maximum discount', kind: 'money', optional: true }, { name: 'usageLimit', label: 'Total uses allowed', kind: 'number', optional: true }, { name: 'usageLimitPerCustomer', label: 'Uses per customer', kind: 'number', optional: true }, ...DATES, { name: 'excludeSaleItems', label: 'Exclude products on sale', kind: 'check' }, ACTIVE, { name: 'categoryIds', label: 'Only these categories', kind: 'categories', hint: 'Leave categories and products empty to allow every product.' }, { name: 'productIds', label: 'Only these products', kind: 'products' }] },
  discounts: { title: 'Discounts', noun: 'Discount', path: 'discounts', perm: P.PROMOTION_EDIT, canDelete: true, deleteNote: 'Past orders keep the discount they got.', columns: [['Name', (r) => <b className="text-ink">{S(r.name)}</b>], ['Orders from', (r) => formatBDT(String(r.minSubtotal))], ['Discount', (r) => (r.type === 'PERCENT' ? `${Number(r.value)}%${r.maxDiscount ? `, up to ${formatBDT(String(r.maxDiscount))}` : ''}` : formatBDT(String(r.value)))], ['Status', (r) => live(r.isActive)]], fields: [{ name: 'name', label: 'Name', hint: 'Shown to the customer, for example "Spend ৳2,000, save 5%".' }, { name: 'minSubtotal', label: 'Orders from', kind: 'money', initial: '0', hint: 'The items total (before delivery) at which it applies. An order of exactly this amount gets it.' }, { name: 'type', label: 'Type', kind: 'select', options: [['PERCENT', 'Percentage'], ['FIXED', 'Fixed amount']], initial: 'PERCENT' }, { name: 'value', label: 'Value', kind: 'money', hint: 'A percentage (1 to 100) or an amount in ৳.' }, { name: 'maxDiscount', label: 'Maximum discount', kind: 'money', optional: true, hint: 'Caps a percentage discount. When several discounts apply, the customer gets the one worth most.' }, ACTIVE] },
  promotions: { title: 'Promotions', noun: 'Promotion', path: 'promotions', perm: P.PROMOTION_EDIT, columns: [['Name', (r) => S(r.name)], ['Products', (r) => (r.products as unknown[]).length], ['Starts', (r) => when(r.startsAt)], ['Ends', (r) => when(r.endsAt)], ['Status', (r) => live(r.isActive)]], fields: [{ name: 'name', label: 'Name' }, { name: 'slug', label: 'URL slug' }, { name: 'description', label: 'Description', kind: 'textarea', optional: true }, ...DATES, ACTIVE, { name: 'productIds', label: 'Products', kind: 'products', ordered: true, hint: 'Show the promotion on the homepage with a product collection. Set prices on each product.' }], fromRow: (r) => ({ ...r, productIds: (r.products as { productId: string }[]).map((p) => p.productId) }) },
  packaging: { title: 'Packaging', noun: 'Packaging option', path: 'packaging', perm: P.SETTINGS_EDIT, canDelete: true, deleteNote: 'Past orders keep it.', columns: [['Name', (r) => S(r.name)], ['Price', (r) => (Number(r.price) ? formatBDT(String(r.price)) : 'Free')], ['Free over', (r) => (r.freeOverAmount ? formatBDT(String(r.freeOverAmount)) : '—')], ['Status', (r) => live(r.isActive)]], fields: [{ name: 'name', label: 'Name' }, { name: 'imageUrl', label: 'Image', kind: 'image', optional: true }, { name: 'price', label: 'Price', kind: 'money', initial: '0' }, { name: 'freeOverAmount', label: 'Free for orders over', kind: 'money', optional: true }, { name: 'features', label: 'Packaging points', kind: 'features', optional: true }, { ...SORT, hint: 'The first option is selected by default.' }, ACTIVE] },
  banners: { title: 'Banners', noun: 'Banner', path: 'banners', perm: P.BANNER_MANAGE, canDelete: true, columns: [['Title', (r) => S(r.title)], ['Placement', (r) => label(S(r.placement))], ['Link', (r) => (r.linkType ? LINK_LABELS[String(r.linkType)] : '—')], ['Clicks', (r) => String(r.clickCount ?? 0)], ['Ends', (r) => when(r.endsAt)], ['Status', (r) => live(r.isActive)]], fields: [{ name: 'imageUrl', label: 'Image', kind: 'image' }, { name: 'mobileImageUrl', label: 'Mobile image', kind: 'image', optional: true, hint: 'Shown below 768 px. Leave blank to use the main image.' }, { name: 'title', label: 'Title', optional: true, hint: 'Used as the image description.' }, { name: 'placement', label: 'Placement', kind: 'select', hint: 'Hero, offer, strip and promo banners are picked in the homepage sections. Category banners show at the top of category pages. A popup shows once per visit on any page.', options: BANNER_PLACEMENTS.map((x) => [x, label(x)]), initial: 'OFFER' }, { name: 'linkType', label: 'Link to', kind: 'link', optional: true }, { name: 'linkValue', label: 'Link target', kind: 'part', optional: true }, { name: 'position', label: 'Sort order', kind: 'number', initial: 0 }, ...DATES, ACTIVE] },
  pages: { title: 'Pages', noun: 'Page', path: 'pages', perm: P.CONTENT_EDIT, columns: [['Title', (r) => S(r.title)], ['URL', (r) => `/${S(r.slug)}`], ['Published', (r) => yes(r.isPublished)]], fields: [{ name: 'title', label: 'Title' }, { name: 'slug', label: 'URL slug', hint: 'For example about-us, shipping-delivery, refund-returns, privacy-policy or terms-and-conditions.' }, { name: 'content', label: 'Content (HTML)', kind: 'textarea' }, { name: 'isPublished', label: 'Published', kind: 'check', initial: true }, ...SEO] },
} satisfies Record<string, Resource>;

function Brands() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_VIEW);
  const r = useData<MerchandiseReportDTO>(allowed ? '/admin/reports/merchandise' : null);
  if (!allowed) return <Crud r={RESOURCES.brands} />;
  if (!can(P.PRODUCT_VIEW)) return <><Head title="Brands"><Link href="/reports/merchandise" className="btn btn-outline">Sales report</Link></Head><State {...r}>{r.data &&
    <Table heads={['Brand', 'Units kept', 'Sales this month']} empty="No sales this month.">
      {r.data.brands.map((b) => <tr key={b.id ?? 'none'}><td>{b.name}</td><td>{b.units}</td><td>{formatBDT(b.value)}</td></tr>)}
    </Table>}
  </State></>;
  const sales = new Map(r.data?.brands.map((b) => [b.id, b]));
  const column: Resource['columns'][number] = ['Sales this month', ({ id }) => {
    const b = sales.get(id);
    return r.data ? `${formatBDT(b?.value ?? '0.00')} · ${b?.units ?? 0} units` : '—';
  }];
  return <>{r.error && <p role="alert" className="panel mb-4">Sales: {r.error} <Act className="ml-2" onClick={r.reload}>Try again</Act></p>}
    <Crud r={{ ...RESOURCES.brands, columns: [...RESOURCES.brands.columns, column] }} extra={<><Link href="/inventory" className="btn btn-outline">Inventory</Link><Link href="/reports/merchandise" className="btn btn-outline">Sales report</Link></>} /></>;
}

export function ResourcePage({ name }: { name: keyof typeof RESOURCES }) { return name === 'brands' ? <Brands /> : <Crud r={RESOURCES[name]} />; }
