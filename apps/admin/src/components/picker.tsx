'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client';
import { label as words } from './ui';

export interface Option { id: string; label: string }
interface Props { name: string; label: string; noun: string; plural: string; hint?: string; initial: string[]; /** Show move buttons. Only where the store uses the order. */ ordered?: boolean; /** Exactly one record, so it is required and the add control gives way to the chosen one. */ single?: boolean }
interface Found { id: string; name: string; sku: string | null; status: string }
const LIMIT = 20; // rows one search returns
const asOption = (p: Found): Option => ({ id: p.id, label: `${p.name}${p.sku ? ` (${p.sku})` : ''}${p.status === 'ACTIVE' ? '' : `, ${words(p.status)}`}` });

/** The chosen records, in order. The form receives their ids one per line under `name`. */
function Chosen({ name, label, noun, plural, hint, ordered, single, ids, setIds, nameOf, error, children }: Omit<Props, 'initial'> & { ids: string[]; setIds: (v: string[]) => void; nameOf: (id: string) => string; error?: React.ReactNode; children: React.ReactNode }) {
  const box = useRef<HTMLFieldSetElement>(null);
  const was = useRef(ids); useEffect(() => { if (was.current === ids) return; was.current = ids; box.current?.dispatchEvent(new Event('input', { bubbles: true })); /* tells the dialog something changed */ if (single) box.current?.querySelector<HTMLElement>(ids.length ? 'ol button' : '[data-picker-add]')?.focus(); /* the control that had focus is gone */ }, [ids, single]);
  const move = (i: number, d: number) => { const a = [...ids]; [a[i], a[i + d]] = [a[i + d], a[i]]; setIds(a); };
  const remove = (id: string) => { setIds(ids.filter((x) => x !== id)); box.current?.querySelector<HTMLElement>('[data-picker-add]')?.focus(); };
  return <fieldset ref={box} className="min-w-0"><legend className="label">{label}{!single && <span className="font-normal"> (optional)</span>}</legend><input type="hidden" name={name} value={ids.join('\n')} />
    {ids.length > 0 && <ol className="mb-2 max-h-60 overflow-y-auto rounded-xl border border-line" tabIndex={0} aria-label={`Selected: ${label}`}>{ids.map((id, i) => <li key={id} className="flex items-center gap-2 border-b border-line px-3 last:border-b-0"><span className="min-w-0 flex-1 break-words">{nameOf(id)}</span>{ordered && <><button type="button" className="size-9 disabled:opacity-30" disabled={!i} aria-label={`Move ${nameOf(id)} up`} onClick={() => move(i, -1)}>↑</button><button type="button" className="size-9 disabled:opacity-30" disabled={i === ids.length - 1} aria-label={`Move ${nameOf(id)} down`} onClick={() => move(i, 1)}>↓</button></>}<button type="button" className="min-h-9 underline" aria-label={`Remove ${nameOf(id)}`} onClick={() => remove(id)}>Remove</button></li>)}</ol>}
    {(!single || !ids.length) && children}{hint && <p className="mt-1 text-sm">{hint}</p>}{error}<p role="status" className="sr-only">{ids.length} {ids.length === 1 ? noun : plural} selected</p></fieldset>;
}
/** For short lists that are already loaded: categories and banners. Adding needs the button, because arrow keys change a closed select in some browsers. */
export function ListPicker({ initial, options, ...p }: Props & { options: Option[] }) {
  const [ids, setIds] = useState(initial); const [next, setNext] = useState(''); const left = options.filter((o) => !ids.includes(o.id)); const select = useRef<HTMLSelectElement>(null);
  return <Chosen {...p} ids={ids} setIds={setIds} nameOf={(id) => options.find((o) => o.id === id)?.label ?? `Deleted ${p.noun}`}><div className="flex gap-2"><select ref={select} className="field min-w-0" data-picker-add aria-label={`Add a ${p.noun}`} value={next} onChange={(e) => setNext(e.target.value)}><option value="">{left.length ? `Choose a ${p.noun}` : options.length ? `Every ${p.noun} is selected` : `No ${p.plural} yet`}</option>{left.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select><button type="button" className="btn btn-outline" aria-label={`Add chosen ${p.noun}`} disabled={!next} onClick={() => { setIds([...ids, next]); setNext(''); select.current?.focus(); }}>Add</button></div></Chosen>;
}
/** Searches the catalogue, which is too long for a list. */
export function ProductPicker({ initial, ...p }: Props) {
  const [ids, setIds] = useState(initial); const [names, setNames] = useState<Record<string, string>>({}); const [loaded, setLoaded] = useState(!initial.length); const [nameError, setNameError] = useState('');
  const [q, setQ] = useState(''); const [found, setFound] = useState<Option[] | null>(null); const [searchError, setSearchError] = useState(''); const input = useRef<HTMLInputElement>(null); const saved = useRef(initial);
  const learn = (o: Option[]) => setNames((n) => ({ ...n, ...Object.fromEntries(o.map((x) => [x.id, x.label])) }));
  const resolve = useCallback(async () => {
    const list = saved.current; if (!list.length) return; setNameError('');
    const pages = Array.from({ length: Math.ceil(list.length / 100) }, (_, i) => list.slice(i * 100, i * 100 + 100));
    try { learn((await Promise.all(pages.map((x) => api<Found[]>(`/admin/products/lookup?ids=${x.map(encodeURIComponent).join(',')}`)))).flat().map(asOption)); setLoaded(true); } catch (e) { setNameError((e as Error).message); }
  }, []);
  useEffect(() => { void resolve(); }, [resolve]);
  useEffect(() => {
    setFound(null); setSearchError(''); const s = q.trim(); if (!s) return; // never show results of an earlier search
    let on = true; const t = setTimeout(() => api<Found[]>(`/admin/products/lookup?q=${encodeURIComponent(s)}`).then((r) => on && setFound(r.map(asOption)), (e: Error) => on && setSearchError(e.message)), 250);
    return () => { on = false; clearTimeout(t); };
  }, [q]);
  const left = found?.filter((o) => !ids.includes(o.id)); const message = !left ? '' : left.length ? '' : !found!.length ? 'No products match.' : found!.length >= LIMIT ? 'These matches are selected. Type more to find others.' : 'Every match is already selected.';
  return <Chosen {...p} ids={ids} setIds={setIds} nameOf={(id) => names[id] ?? (loaded ? 'Deleted product' : nameError ? `Product ${id}` : 'Loading…')} error={<>{nameError && <p role="alert" className="mt-1 text-sm text-brand">{nameError} <button type="button" className="underline" onClick={() => void resolve()}>Try again</button></p>}{searchError && <p role="alert" className="mt-1 text-sm text-brand">{searchError}</p>}</>}>
    <input ref={input} className="field" data-picker-add aria-label={`Find a ${p.noun} to add`} placeholder="Product name or SKU" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
    {!!left?.length && <ul className="max-h-60 overflow-y-auto rounded-b-xl border border-t-0 border-line" aria-label="Search results">{left.map((o) => <li key={o.id}><button type="button" className="block min-h-9 w-full px-3 py-1.5 text-left hover:bg-tint" aria-label={`Add ${o.label}`} onClick={() => { learn([o]); setIds([...ids, o.id]); input.current?.focus(); }}>{o.label}</button></li>)}</ul>}
    <p role="status" className={message ? 'mt-1 text-sm' : 'sr-only'}>{message || (left ? `${left.length} ${left.length === 1 ? p.noun : p.plural} found` : '')}</p></Chosen>;
}
