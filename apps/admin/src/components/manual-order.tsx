'use client';
import { ORDER_SOURCES, PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { LockNote, useCutoffLock } from './cutoff';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Head, label, useData } from './ui';

export interface Hit { id: string; sku: string | null; label: string; price: string; onHand: number; trackInventory: boolean; allowBackorder: boolean }
interface Line extends Hit { quantity: string }
interface Division { id: string; name: string; districts: { id: string; name: string; stations: { id: string; name: string }[] }[] }
interface Known { phone: string; linked?: boolean; customer: null | { id: string; name: string; phone: string | null; tag: string; extraPhones?: { id: string; phoneKey: string }[]; ordersCount: number; deliveredCount: number; returnedCount: number; rejectedCount: number; addresses: { id: string; label: string | null; line1: string; district: string; policeStationId: string | null; policeStation: { name: string } | null }[] } }
/** A registered Customer from the search: name, main number and the other numbers linked to them. */
interface Found { id: string; name: string; phone: string | null; tag: string; ordersCount: number; deliveredCount: number; returnedCount: number; extraPhones: { id: string; phoneKey: string }[] }
function CustomerList({ items, onPick, label: heading }: { items: Found[]; onPick: (c: Found) => void; label: string }) {
  return <div><p className="label">{heading}</p><ul className="grid gap-1.5 rounded-2xl border border-line p-1.5">{items.map((c) => <li key={c.id}><button type="button" className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left hover:bg-tint focus-visible:bg-tint" onClick={() => onPick(c)}>
    <span className="min-w-0"><span className="block truncate font-semibold text-ink">{c.name}</span><span className="block truncate text-sm tabular-nums">{[c.phone, ...c.extraPhones.map((x) => x.phoneKey)].filter(Boolean).join(' · ')}</span></span>
    <span className="shrink-0 text-right text-xs"><span className="block font-semibold">{label(c.tag)}</span>{c.ordersCount} orders · {c.deliveredCount} delivered</span></button></li>)}</ul></div>;
}
interface Short { needed: number; available: number; message: string }
interface Saved { id: string; orderNumber: string }

const Denied = ({ title, what }: { title: string; what: string }) => <><Head title={title} /><p role="alert" className="panel">You do not have permission to {what}.</p></>;
export const money = (s: string) => { try { return toMinor(s.trim() || '0'); } catch { return 0; } };
export const stock = (l: Hit) => `${l.onHand} in stock${l.allowBackorder ? ', backorder allowed' : ''}`;

/** Search-as-you-type over products with their price and stock; picking one adds it to the order. */
export function ProductSearch({ onPick }: { onPick: (v: Hit) => void }) {
  const [term, setTerm] = useState(''); const [ask, setAsk] = useState(''); const [open, setOpen] = useState(false); const id = useId();
  useEffect(() => { const t = setTimeout(() => setAsk(term.trim()), 250); return () => clearTimeout(t); }, [term]);
  const r = useData<Hit[]>(open ? `/admin/orders/variants?q=${encodeURIComponent(ask)}` : null);
  return <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
    <label className="label" htmlFor={id}>Add a product</label>
    <input id={id} className="field" autoComplete="off" placeholder="Search by product name or SKU" value={term} onChange={(e) => { setTerm(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); } else if (e.key === 'Enter') e.preventDefault(); /* Enter must not save the order */ }} />
    {open && <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-line bg-white shadow-lg" onMouseDown={(e) => e.preventDefault()}>
      <p role="status" className="sr-only">{r.data ? `${r.data.length} products found` : 'Searching'}</p>
      {r.error && <p role="alert" className="px-3 py-2">{r.error}</p>}
      <ul className="max-h-72 overflow-auto">{(r.data ?? []).map((v) => <li key={v.id}><button type="button" className="block w-full px-3 py-2 text-left hover:bg-tint focus:bg-tint" onClick={() => { onPick(v); setOpen(false); setTerm(''); }}><span className="block font-semibold text-ink">{v.label}</span><span className="block text-sm">{[v.sku && `SKU ${v.sku}`, formatBDT(v.price), stock(v)].filter(Boolean).join(' · ')}</span></button></li>)}</ul>
      {r.data?.length === 0 && <p className="px-3 py-2">No product matches.</p>}
    </div>}
  </div>;
}

/** An order taken by phone or Facebook: find the customer by phone, enter the address and products, save it Pending or save and confirm. */
export function ManualOrderForm() {
  const { can, notify } = useAdmin(); const router = useRouter(); const allowed = can(P.ORDER_CREATE); const confirmer = can(P.ORDER_CONFIRM); const confirmLocked = useCutoffLock().locked('confirm');
  const [phone, setPhone] = useState(''); const [name, setName] = useState(''); const [districtId, setDistrictId] = useState(''); const [stationId, setStationId] = useState(''); const [line1, setLine1] = useState('');
  const [lines, setLines] = useState<Line[]>([]); const [discount, setDiscount] = useState(''); const [charge, setCharge] = useState(''); const [edited, setEdited] = useState(false); const [source, setSource] = useState('PHONE');
  const [saved, setSaved] = useState<Saved | null>(null); const confirming = useRef(false);
  const key = phone.replace(/[\s-]/g, ''); const valid = /^(\+?88)?01\d{9}$/.test(key);
  const known = useData<Known>(allowed && valid ? `/admin/orders/customer-lookup?phone=${encodeURIComponent(key)}` : null);
  const tree = useData<Division[]>(allowed ? '/locations' : null);
  const districts = (tree.data ?? []).flatMap((d) => d.districts.map((x) => ({ ...x, division: d.name })));
  // A number nobody has: a new Customer, or one more number of a Customer staff pick (it is saved as theirs with the order).
  const [mode, setMode] = useState<'new' | 'existing'>('new'); const [pick, setPick] = useState(''); const [chosen, setChosen] = useState<Found | null>(null); const [ask, setAsk] = useState('');
  useEffect(() => { setMode('new'); setChosen(null); setPick(''); }, [key]);
  const digits = key.replace(/\D/g, '').replace(/^88(?=01)/, '');
  const term = valid ? (mode === 'existing' && !chosen ? pick.trim() : '') : digits.length >= 3 ? digits : '';
  useEffect(() => { const t = setTimeout(() => setAsk(term), 250); return () => clearTimeout(t); }, [term]);
  const found = useData<Found[]>(allowed && ask.length >= 2 ? `/admin/orders/customer-search?q=${encodeURIComponent(ask)}` : null);
  const unknown = valid && !!known.data && !known.data.customer;
  const chosenFull = useData<Known>(allowed && unknown && mode === 'existing' && chosen?.phone ? `/admin/orders/customer-lookup?phone=${encodeURIComponent(chosen.phone)}` : null);
  const customer = valid ? (known.data?.customer ?? (unknown && mode === 'existing' && chosen ? chosenFull.data?.customer : null)) : null;
  useEffect(() => { if (customer) setName((n) => n || customer.name); }, [customer]);

  const sub = lines.reduce((n, l) => n + money(l.price) * (Number(l.quantity) || 0), 0); const off = Math.min(money(discount), sub); const after = sub - off;
  const rate = useData<{ deliveryCharge: string | null; zoneName: string | null }>(allowed && stationId ? `/admin/orders/delivery-charge?policeStationId=${stationId}&subtotal=${fromMinor(after)}` : null);
  useEffect(() => { if (!edited && rate.data) setCharge(rate.data.deliveryCharge ?? ''); }, [rate.data, edited]);
  if (!allowed) return <Denied title="New order" what="enter orders" />;

  const add = (v: Hit) => setLines((x) => (x.some((l) => l.id === v.id) ? x.map((l) => (l.id === v.id ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l)) : [...x, { ...v, quantity: '1' }]));
  const pickAddress = (a: NonNullable<typeof customer>['addresses'][number]) => { const d = districts.find((x) => x.stations.some((s) => s.id === a.policeStationId)); if (!d || !a.policeStationId) return; setDistrictId(d.id); setStationId(a.policeStationId); setLine1(a.line1); setEdited(false); }
  const save = async () => {
    if (!lines.length) throw new RequestError(400, 'Add at least one product');
    if (unknown && mode === 'existing' && !chosen) throw new RequestError(400, 'Choose the customer this number belongs to, or choose New customer');
    const confirm = confirming.current;
    try {
      const o = await api<{ id: string; orderNumber: string; confirmLocked?: string }>('/admin/orders/manual', 'POST', { phone: key, name: name.trim(), policeStationId: stationId, line1: line1.trim(), items: lines.map((l) => ({ variantId: l.id, quantity: Number(l.quantity) })), discount: discount.trim() || '0', ...(charge.trim() ? { deliveryCharge: charge.trim() } : {}), source, confirm, ...(unknown && mode === 'existing' && chosen ? { customerId: chosen.id } : {}) });
      notify(o.confirmLocked ? `${o.orderNumber} saved as Pending. Confirming is locked until the next cycle.` : confirm ? `${o.orderNumber} saved and confirmed` : `${o.orderNumber} saved as Pending`); router.push(`/orders/${o.id}`);
    } catch (e) {
      const b = (e as RequestError).body as { saved?: Saved; short?: Short[] } | undefined;
      if (!b?.saved) throw e;
      setSaved(b.saved);
      // Confirm's own message names item ids; say it in words (a short line's message is "<product>: n ordered, m in stock").
      const names = (b.short ?? []).map((s) => `${s.message.slice(0, s.message.lastIndexOf(': '))} (need ${s.needed}, have ${s.available})`);
      throw new RequestError(409, names.length ? `${b.saved.orderNumber} is saved as Pending. Not enough stock for: ${names.join('; ')}.` : `${b.saved.orderNumber} is saved as Pending, but it could not be confirmed.`);
    }
  };
  const station = districts.find((d) => d.id === districtId)?.stations ?? [];

  return <>
    <Head title="New order"><Link className="btn btn-outline" href="/orders">All orders</Link></Head>
    {saved && <div role="status" className="panel mb-4 border border-brand"><p className="font-semibold text-ink">{saved.orderNumber} is saved as Pending, but it could not be confirmed.</p><p className="mt-2"><A href={`/orders/${saved.id}`}>Open {saved.orderNumber}</A> to confirm it once the stock is in.</p></div>}
    <Form onSubmit={save} className="grid gap-4">{({ busy, error }) => <fieldset disabled={!!saved} className="grid min-w-0 gap-4">
      <legend className="sr-only">New order</legend>
      <section className="panel grid gap-4 sm:grid-cols-2">
        <div><Field name="phone" label="Customer phone" inputMode="tel" autoComplete="off" placeholder="01XXXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <p className="mt-1 text-sm" role="status">{!valid ? 'Enter the phone number to find the customer.' : known.error ? known.error : !known.data ? 'Looking up…' : known.data.customer ? `Existing customer: ${known.data.customer.name}${known.data.linked ? ` (other number of ${known.data.customer.phone})` : ''} · ${known.data.customer.ordersCount} orders, ${known.data.customer.deliveredCount} delivered, ${known.data.customer.returnedCount} returned, ${known.data.customer.rejectedCount} rejected` : 'This number is not registered.'}</p></div>
        <Field name="name" label="Customer name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        {!valid && found.data && found.data.length > 0 && <div className="sm:col-span-2"><CustomerList label="Registered customers with this number" items={found.data} onPick={(c) => c.phone && setPhone(c.phone)} /></div>}
        {unknown && <div className="grid gap-3 sm:col-span-2">
          <div role="radiogroup" aria-label="Who is this number for?" className="flex flex-wrap gap-2">{([['new', 'New customer'], ['existing', 'Add to existing customer']] as const).map(([v, t]) => <button key={v} type="button" role="radio" aria-checked={mode === v} className={`btn btn-sm ${mode === v ? '' : 'btn-soft'}`} onClick={() => { setMode(v); setChosen(null); setPick(''); }}>{t}</button>)}</div>
          {mode === 'new' ? <p className="text-sm">A new customer is added with this number when the order is saved.</p>
            : chosen ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-tint p-3"><p className="text-sm"><b className="text-ink">{chosen.name}</b> ({chosen.phone}). {digits} is saved as their other number, and this order counts for them.</p><button type="button" className="btn btn-outline btn-sm" onClick={() => setChosen(null)}>Change</button></div>
            : <><Field name="customerSearch" label="Find the customer" autoComplete="off" placeholder="Name or their other phone number" value={pick} onChange={(e) => setPick(e.target.value)} />
              {found.data && (found.data.length ? <CustomerList label="Choose the customer" items={found.data} onPick={setChosen} /> : ask && <p className="text-sm" role="status">No customer matches “{ask}”.</p>)}</>}
        </div>}
        <Field name="source" label="Order came from" as="select" value={source} onChange={(e) => setSource(e.target.value)}>{ORDER_SOURCES.filter((s) => s !== 'WEBSITE').map((s) => <option key={s} value={s}>{label(s)}</option>)}</Field>
      </section>
      <section className="panel grid gap-4 sm:grid-cols-2">
        <h2 className="text-lg sm:col-span-2">Delivery address</h2>
        {customer && customer.addresses.length > 0 && <div className="sm:col-span-2"><p className="label">Saved addresses</p><ul className="flex flex-wrap gap-2">{customer.addresses.map((a) => <li key={a.id}><button type="button" className="btn btn-soft btn-sm" onClick={() => pickAddress(a)}>{[a.line1, a.policeStation?.name, a.district].filter(Boolean).join(', ')}</button></li>)}</ul></div>}
        <Field name="district" label="District" as="select" value={districtId} onChange={(e) => { setDistrictId(e.target.value); setStationId(''); setEdited(false); }}><option value="" disabled>Choose a district</option>{[...new Set(districts.map((d) => d.division))].map((v) => <optgroup key={v} label={v}>{districts.filter((d) => d.division === v).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</optgroup>)}</Field>
        <Field name="policeStationId" label="Police station" as="select" value={stationId} onChange={(e) => { setStationId(e.target.value); setEdited(false); }}><option value="" disabled>{districtId ? 'Choose a Police station' : 'Choose a district first'}</option>{station.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Field>
        <div className="sm:col-span-2"><Field name="line1" label="Street address" maxLength={200} placeholder="House, road, area" value={line1} onChange={(e) => setLine1(e.target.value)} /></div>
      </section>
      <section className="panel grid gap-4">
        <h2 className="text-lg">Products</h2>
        <ProductSearch onPick={add} />
        {lines.length > 0 && <ol className="grid gap-3">{lines.map((l, i) => { const over = l.trackInventory && !l.allowBackorder && (Number(l.quantity) || 0) > l.onHand; return <li key={l.id} className="grid gap-3 rounded-2xl border border-line p-4 sm:grid-cols-[minmax(0,1fr)_6rem_8rem_auto] sm:items-end">
          <div className="min-w-0"><p className="break-words font-semibold text-ink">{l.label}</p><p className="text-sm">{[l.sku && `SKU ${l.sku}`, formatBDT(l.price), stock(l)].filter(Boolean).join(' · ')}</p>{over && <p className="text-sm text-brand">More than the stock. Saving works, but confirming will be refused until stock arrives.</p>}</div>
          <Field prefix={`items.${i}.`} name="quantity" label="Quantity" type="number" min={1} step={1} inputMode="numeric" value={l.quantity} onChange={(e) => setLines((x) => x.map((y) => (y.id === l.id ? { ...y, quantity: e.target.value } : y)))} />
          <p><span className="label">Line total</span><span className="block min-h-10.5 py-2 font-semibold text-ink">{formatBDT(money(l.price) * (Number(l.quantity) || 0), { isMinor: true })}</span></p>
          <button type="button" className="btn btn-outline btn-sm" aria-label={`Remove ${l.label}`} onClick={() => setLines((x) => x.filter((y) => y.id !== l.id))}>Remove</button>
        </li>; })}</ol>}
      </section>
      <section className="panel grid gap-4 sm:grid-cols-2">
        <Field name="discount" label="Discount" optional inputMode="decimal" placeholder="0.00" value={discount} onChange={(e) => { setDiscount(e.target.value); setEdited(false); }} />
        <div><Field name="deliveryCharge" label="Delivery charge" inputMode="decimal" placeholder="0.00" value={charge} onChange={(e) => { setCharge(e.target.value); setEdited(true); }} />
          <p className="mt-1 text-sm">{!stationId ? 'Choose a Police station to fill this in.' : rate.data?.deliveryCharge ? `The station’s charge is ${formatBDT(rate.data.deliveryCharge)}${rate.data.zoneName ? ` (${rate.data.zoneName})` : ''}. Change it if you agreed another price.` : rate.data ? 'No delivery zone covers this station. Enter the charge.' : 'Looking up…'}{edited && rate.data?.deliveryCharge && <> <button type="button" className="font-semibold text-brand hover:underline" onClick={() => { setEdited(false); setCharge(rate.data?.deliveryCharge ?? ''); }}>Use the station’s charge</button></>}</p></div>
      </section>
      <section className="panel flex flex-wrap items-end justify-between gap-4">
        <dl className="flex flex-wrap gap-x-8 gap-y-2">{([['Items', formatBDT(sub, { isMinor: true })], ['Discount', formatBDT(off, { isMinor: true })], ['Delivery', formatBDT(money(charge), { isMinor: true })], ['Total, cash on delivery', formatBDT(after + money(charge), { isMinor: true })]] as const).map(([k, v]) => <div key={k}><dt className="text-sm">{k}</dt><dd className="text-xl font-semibold text-ink">{v}</dd></div>)}</dl>
        <div className="grid gap-3">{error}<div className="flex flex-wrap gap-2"><button className="btn" disabled={busy || !!saved} onClick={() => { confirming.current = false; }}>Save order</button>{confirmer && <button className="btn btn-outline" disabled={busy || !!saved || confirmLocked} onClick={() => { confirming.current = true; }}>Save and confirm</button>}</div>{confirmer && <LockNote scope="confirm" />}</div>
      </section>
    </fieldset>}</Form>
  </>;
}
