'use client';
import { CUSTOMER_TAG_DEFAULTS, DASHBOARD_ALERT_DEFAULTS, HOMEPAGE_SECTION_TYPES, PERMISSIONS as P, PRODUCT_COLLECTION_SOURCES } from '@roopelle/shared/enums';
import { ORDER_SMS_DEFAULTS, ORDER_SMS_EVENTS, ORDER_SMS_PLACEHOLDERS, orderSmsKey, type EmployeeDTO, type OrderSmsEvent, type Paginated } from '@roopelle/shared';
import Image from 'next/image';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/client';
import { ChoiceChips } from './choice-chips';
import { CutoffSettings } from './cutoff';
import { MarketingSetup } from './marketing-setup';
import { PathaoSetup } from './pathao-setup';
import { PayStationSetup } from './paystation-setup';
import { Field, Form } from './form';
import { ListPicker, ProductPicker } from './picker';
import { useAdmin } from './shell';
import { A, Act, Badge, date, day, dhakaIso, localDate, Dialog, Head, label, Pager, State, Table, useData, useListState } from './ui';

/* ---------- homepage ---------- */
interface Sec { id: string; type: string; key: string | null; title: string | null; subtitle: string | null; eyebrow: string | null; position: number; isActive: boolean; startsAt: string | null; endsAt: string | null; config: Record<string, unknown> }
export function Homepage() {
  const r = useData<Sec[]>('/admin/homepage'); const { notify } = useAdmin(); const [edit, setEdit] = useState<Sec | 'new' | null>(null); const [type, setType] = useState('PRODUCT_COLLECTION'); const [source, setSource] = useState('latest'); const cats = useData<{ id: string; path: string; isActive: boolean }[]>(edit ? '/admin/categories' : null); const promos = useData<{ id: string; name: string }[]>(edit ? '/admin/promotions' : null); const banners = useData<{ id: string; title: string | null; placement: string; position: number; isActive: boolean }[]>(edit ? '/admin/banners' : null); const [shown, setShown] = useState<Record<string, boolean>>({});
  const open = (s: Sec | 'new') => { setType(s === 'new' ? 'PRODUCT_COLLECTION' : s.type); setSource(s === 'new' ? 'latest' : String(s.config.source ?? 'latest')); setEdit(s); }; const cur = edit && edit !== 'new' ? edit : null; const c = cur?.config ?? {}; const txt = (k: string) => (Array.isArray(c[k]) ? (c[k] as string[]).join('\n') : String(c[k] ?? ''));
  const list = (k: string) => (c[k] as string[] | undefined) ?? []; const failed = cats.error || promos.error || banners.error; const ready = cats.data && promos.data && banners.data;
  /** A saved choice that no longer exists stays visible, so saving never swaps it for another one. */
  const choices = (all: [string, string][], saved: string, noun: string) => <><option value="">Choose a {noun}</option>{saved && !all.some(([v]) => v === saved) && <option value={saved}>Not found: {saved}</option>}{all.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</>;
  const move = async (i: number, d: number) => { const ids = r.data!.map((s) => s.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; try { await api('/admin/homepage/reorder', 'POST', { ids }); await r.reload(); } catch (e) { notify((e as Error).message); } };
  const put = async (s: Sec, patch: object) => { const { id, ...rest } = { ...s, ...patch }; await api(`/admin/homepage/${id}`, 'PUT', { ...rest, key: rest.key ?? undefined }); await r.reload(); };
  return <><Head title="Homepage"><button type="button" className="btn" onClick={() => open('new')}>Add section</button></Head><State {...r}>{r.data && <Table heads={['Order', 'Section', 'Title', 'Shown', '']} empty="The homepage has no sections.">{r.data.map((s, i) => <tr key={s.id}><td className="whitespace-nowrap"><span className="acts"><Act className="w-8 px-0" disabled={!i} aria-label={`Move ${s.title ?? s.type} up`} onClick={() => move(i, -1)}>↑</Act><Act className="w-8 px-0" disabled={i === r.data!.length - 1} aria-label={`Move ${s.title ?? s.type} down`} onClick={() => move(i, 1)}>↓</Act></span></td><td>{label(s.type)}</td><td>{s.title ?? '—'}</td><td><label className="flex items-center gap-2"><input type="checkbox" className="check" checked={shown[s.id] ?? s.isActive} onChange={(e) => { const v = e.target.checked; setShown((o) => ({ ...o, [s.id]: v })); put(s, { isActive: v }).catch((x: Error) => { notify(x.message); setShown((o) => ({ ...o, [s.id]: s.isActive })); }); }} /><span className="sr-only">Show {s.title ?? s.type}</span></label></td><td className="whitespace-nowrap"><span className="acts"><Act aria-label={`Edit ${s.title ?? s.type}`} onClick={() => open(s)}>Edit</Act><Act danger aria-label={`Delete ${s.title ?? s.type}`} onClick={async () => { if (!confirm(`Delete the section ${s.title ?? label(s.type)}?`)) return; try { await api(`/admin/homepage/${s.id}`, 'DELETE'); notify('Section deleted'); await r.reload(); } catch (e) { notify((e as Error).message); } }}>Delete</Act></span></td></tr>)}</Table>}</State>
    <Dialog open={!!edit} onClose={() => setEdit(null)} title={cur ? 'Edit section' : 'Add section'}>{!ready ? <p role={failed ? 'alert' : 'status'}>{failed || 'Loading…'}</p> : <Form submit="Save section" onSubmit={async (v, f) => {
      // Only inputs shown for this type may change config; everything else is kept as saved.
      const shownKey = (k: string) => !!f.elements.namedItem(k);
      const lines = (k: string) => (v[k] ? v[k].split(/\s*\n\s*/).filter(Boolean) : undefined);
      const next = { source: v.source, limit: v.limit ? Number(v.limit) : undefined, columns: v.columns ? Number(v.columns) : undefined, layout: v.layout, categoryPath: v.categoryPath, promotionId: v.promotionId, viewMoreUrl: v.viewMoreUrl, ctaLabel: v.ctaLabel, ctaUrl: v.ctaUrl, productIds: lines('productIds'), categoryIds: lines('categoryIds'), bannerIds: lines('bannerIds'), items: v.items ? v.items.split('\n').map((l) => { const [title, text, value] = l.split('|').map((x) => x.trim()); const icon = (c.items as { title: string; icon?: string }[] | undefined)?.find((o) => o.title === title)?.icon; return { title, ...(icon ? { icon } : {}), ...(text ? { text } : {}), ...(value ? { value } : {}) }; }).filter((x) => x.title) : undefined };
      const config = Object.fromEntries(Object.entries({ ...c, ...Object.fromEntries(Object.entries(next).filter(([k]) => shownKey(k))) }).filter(([, x]) => x !== undefined));
      const body = { type, title: v.title ?? null, subtitle: v.subtitle ?? null, eyebrow: v.eyebrow ?? null, isActive: cur ? (shown[cur.id] ?? cur.isActive) : true, position: cur?.position ?? Math.max(-1, ...r.data!.map((x) => x.position)) + 1, startsAt: v.startsAt ? dhakaIso(v.startsAt) : null, endsAt: v.endsAt ? dhakaIso(v.endsAt) : null, config };
      await api(cur ? `/admin/homepage/${cur.id}` : '/admin/homepage', cur ? 'PUT' : 'POST', body); setEdit(null); notify('Section saved'); await r.reload(); }}>
      <Field name="type" label="Type" as="select" value={type} onChange={(e) => setType(e.target.value)}>{HOMEPAGE_SECTION_TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}</Field><Field name="eyebrow" label="Small heading" optional defaultValue={cur?.eyebrow ?? ''} /><Field name="title" label="Title" optional defaultValue={cur?.title ?? ''} /><Field name="subtitle" label="Text" as="textarea" optional defaultValue={cur?.subtitle ?? ''} />
      {type === 'PRODUCT_COLLECTION' && <><Field name="source" label="Products" as="select" value={source} onChange={(e) => setSource(e.target.value)}>{PRODUCT_COLLECTION_SOURCES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</Field><div className="grid grid-cols-2 gap-4"><Field name="layout" label="Layout" as="select" defaultValue={String(c.layout ?? 'grid')}><option value="grid">Rows of cards</option><option value="carousel">One scrolling row</option><option value="showcase">Large full-width tiles</option></Field><Field name="limit" label="How many" type="number" min={1} max={60} defaultValue={String(c.limit ?? 10)} /><Field name="columns" label="Columns" type="number" min={2} max={6} defaultValue={String(c.columns ?? 5)} /></div>{source === 'category' && <Field name="categoryPath" label="Category" as="select" defaultValue={txt('categoryPath')}>{choices(cats.data!.map((x) => [x.path, x.path]), txt('categoryPath'), 'category')}</Field>}{source === 'promotion' && <Field name="promotionId" label="Promotion" as="select" defaultValue={txt('promotionId')}>{choices(promos.data!.map((x) => [x.id, x.name]), txt('promotionId'), 'promotion')}</Field>}{source === 'manual' && <ProductPicker name="productIds" label="Chosen products" noun="product" plural="products" ordered initial={list('productIds')} />}<Field name="viewMoreUrl" label="View more link" optional defaultValue={txt('viewMoreUrl')} /></>}
      {type === 'CATEGORY_GRID' && <ListPicker name="categoryIds" label="Categories" noun="category" plural="categories" ordered hint="Leave empty to show the menu categories." initial={list('categoryIds')} options={cats.data!.map((x) => ({ id: x.id, label: `${x.path}${x.isActive ? '' : ', inactive'}` }))} />}{['HERO', 'BANNER_GRID', 'PROMO_BANNER'].includes(type) && <ListPicker name="bannerIds" label="Banners" noun="banner" plural="banners" hint="Banners appear in their own sort order." initial={list('bannerIds')} options={banners.data!.map((x) => ({ id: x.id, label: `${x.title ?? `Untitled, sort order ${x.position}`}, ${label(x.placement)}${x.isActive ? '' : ', inactive'}` }))} />}{['HERO', 'PROMO_BANNER', 'CTA'].includes(type) && <><Field name="ctaLabel" label="Button text" optional defaultValue={txt('ctaLabel')} /><Field name="ctaUrl" label="Button link" optional defaultValue={txt('ctaUrl')} /></>}{['STATS', 'FEATURE_LIST'].includes(type) && <Field name="items" label="Items, one per line: Title | Text | Value" as="textarea" optional defaultValue={((c.items as { title: string; text?: string; value?: string }[] | undefined) ?? []).map((i) => [i.title, i.text ?? '', i.value ?? ''].join(' | ')).join('\n')} />}
      <Field name="startsAt" label="Show from" type="datetime-local" optional defaultValue={localDate(cur?.startsAt)} /><Field name="endsAt" label="Show until" type="datetime-local" optional hint={type === 'PRODUCT_COLLECTION' ? 'The store shows a countdown to this time.' : undefined} defaultValue={localDate(cur?.endsAt)} /></Form>}</Dialog></>;
}

/* ---------- settings, staff, audit ---------- */
const SETTINGS: [string, string][] = [['store.name', 'Store name'], ['store.announcement', 'Announcement bar'], ['store.phone', 'Phone'], ['store.email', 'Email'], ['store.address', 'Address'], ['store.website', 'Website shown on invoices'], ['store.tagline', 'Tagline on invoices'], ['store.company', 'Parent company'], ['store.licence', 'Trade licence number'], ['store.returnWindow', 'Returns line on product pages']];
const RETURN_RULES = 'store.returnRules';
const CHOICES = [
  { name: 'expense.categories', label: 'Expense categories', maxLength: 60, limit: 30, hint: 'Saved expenses keep their original category.' },
  { name: 'adjustment.reasons', label: 'Stock adjustment reasons', maxLength: 80, hint: 'Shown when staff adjust stock.' },
  { name: 'order.rejectReasons', label: 'Order reject reasons', maxLength: 120, hint: 'For rejecting a pending order.' },
  { name: 'order.cancelReasons', label: 'Order cancel reasons', maxLength: 120, hint: 'For cancelling a confirmed or packed order.' },
  { name: 'returns.reasons', label: 'Return reasons', maxLength: 80, hint: 'Shown when staff receive a return.' },
  { name: 'drop.callOutcomes', label: 'Drop call outcomes', maxLength: 80, hint: 'Recorded calls keep their original outcome.' },
];
const NETWORKS = ['Facebook', 'Instagram', 'X', 'LinkedIn', 'YouTube'];
const SMS_PRICE = 'sms.pricePerPart';
const LATE_RETURNS = 'returns.late';
const ORDER_SMS_LABELS: Record<OrderSmsEvent, string> = { placed: 'Order placed', rejected: 'Order rejected', confirmed: 'Order confirmed', handedOver: 'Order handed over', delivered: 'Order delivered' };
const TAG_RULES: [keyof typeof CUSTOMER_TAG_DEFAULTS, string, string][] = [['regularMin', 'Regular: delivered orders needed', 'Customers with this many delivered orders are tagged Regular.'], ['loyalMin', 'Loyal: delivered orders needed', 'Loyal also needs the success rate below.'], ['loyalRate', 'Loyal: success rate, percent', 'Delivered out of delivered plus returned.'], ['riskyRate', 'Risky: success rate below, percent', 'Below this rate a customer is tagged Risky, and Risky wins over Loyal.'], ['riskyMinOrders', 'Risky: delivered plus returned orders needed', 'Fewer finished orders than this never make a customer Risky.']];
const ALERT_RULES: [keyof typeof DASHBOARD_ALERT_DEFAULTS, string, string][] = [['pendingHours', 'Pending orders: older than, hours', 'Pending orders waiting longer than this are listed on the dashboard.'], ['cashDays', 'Cash held: more than, days', 'A Delivery partner whose oldest unpaid delivery is older than this is listed.'], ['pathaoDays', 'Pathao unpaid: more than, days', 'Delivered Pathao parcels with no payout after this many days are listed.'], ['expiryDays', 'Batches expiring within, days', 'Batches with stock left that expire within this many days, or already have, are listed.'], ['belowCostDays', 'Sold below cost: look back, days', 'Order lines placed in this many days and priced under their Batch cost are listed.']];
const serializeRules = (rules: string[]) => rules.map((s) => s.trim()).filter(Boolean).join('\n');
function ReturnRules({ initial }: { initial: string }) {
  const [rules, setRules] = useState(() => initial.split(/\r?\n/).filter((s) => s.trim()));
  return <fieldset className="min-w-0 space-y-2">
    <legend className="label">Return rules on product pages</legend>
    <input type="hidden" name={RETURN_RULES} value={serializeRules(rules)} />
    {rules.map((rule, i) => <div key={i} className="flex items-start gap-2">
      <textarea rows={2} aria-label={`Return rule ${i + 1}`} className="field min-w-0" value={rule}
        onChange={(e) => setRules(rules.with(i, e.target.value.replace(/[\r\n]+/g, ' ')))} />
      <button className="icon-btn" type="button" aria-label={`Remove return rule ${i + 1}`} onClick={() => setRules(rules.filter((_, index) => i !== index))}><X size={16} aria-hidden /></button>
    </div>)}
    <button className="btn btn-outline btn-sm" type="button" onClick={() => setRules([...rules, ''])}><Plus size={16} aria-hidden />Add rule</button>
  </fieldset>;
}

function SmsTemplate({ event, saved }: { event: OrderSmsEvent; saved: unknown }) {
  const name = orderSmsKey(event);
  const [error, setError] = useState('');
  return <div>
    <Field name={name} label={ORDER_SMS_LABELS[event]} as="textarea" optional maxLength={480} onChange={() => setError('')}
      defaultValue={typeof saved === 'string' && saved.trim() ? saved : ORDER_SMS_DEFAULTS[event]} />
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-sm">Insert:
      {ORDER_SMS_PLACEHOLDERS[event].map((key) => <button key={key} className="btn btn-soft btn-sm" type="button" onClick={(e) => {
        const area = e.currentTarget.form?.elements.namedItem(name);
        if (!(area instanceof HTMLTextAreaElement)) return;
        const token = `{${key}}`;
        area.focus();
        if (area.value.length + token.length - (area.selectionEnd - area.selectionStart) > area.maxLength) {
          setError('Not enough room. Messages can have up to 480 characters.'); return;
        }
        area.setRangeText(token, area.selectionStart, area.selectionEnd, 'end');
        setError('');
      }}>{`{${key}}`}</button>)}
    </div>
    {error && <p role="alert" className="mt-1 text-sm text-brand-dark">{error}</p>}
  </div>;
}

export function Settings() {
  const r = useData<{ key: string; value: unknown }[]>('/admin/settings'); const { notify } = useAdmin(); const val = (k: string) => r.data?.find((s) => s.key === k)?.value; const social = (val('store.social') ?? {}) as Record<string, string>;
  return <><Head title="Store settings" /><CutoffSettings /><PayStationSetup /><PathaoSetup /><MarketingSetup /><State {...r}><Form key={JSON.stringify(r.data)} className="grid max-w-5xl gap-5 [&>.btn]:justify-self-start" submit="Save settings" onSubmit={async (v, form) => {
    const patch: Record<string, unknown> = {};
    function change(key: string, value: unknown, fallback: unknown) {
      if (JSON.stringify(value) !== JSON.stringify(val(key) ?? fallback)) patch[key] = value;
    }
    for (const [k] of TAG_RULES) change(`customers.${k}`, Number(v[`customers.${k}`]), CUSTOMER_TAG_DEFAULTS[k]);
    for (const [k] of ALERT_RULES) change(`dashboard.${k}`, Number(v[`dashboard.${k}`]), DASHBOARD_ALERT_DEFAULTS[k]);
    for (const [k] of SETTINGS) change(k, v[k] ?? '', '');
    const initialRules = serializeRules(String(val(RETURN_RULES) ?? '').split(/\r?\n/));
    const rules = v[RETURN_RULES] ?? '';
    if (rules !== initialRules) patch[RETURN_RULES] = rules;
    for (const { name } of CHOICES) change(name, v[name].split('\n'), []);
    for (const e of ORDER_SMS_EVENTS) {
      const key = orderSmsKey(e);
      const value = v[key]?.trim() || ORDER_SMS_DEFAULTS[e];
      change(key, value, ORDER_SMS_DEFAULTS[e]);
      const area = form.elements.namedItem(key);
      if (area instanceof HTMLTextAreaElement) area.value = value;
    }
    change(SMS_PRICE, v[SMS_PRICE]?.trim() || '0', '0');
    change(LATE_RETURNS, v[LATE_RETURNS] === 'on', false);
    const links = { ...social };
    for (const name of NETWORKS) {
      if (v[`s.${name}`]) links[name] = v[`s.${name}`];
      else if (links[name]) delete links[name];
    }
    change('store.social', links, {});
    if (Object.keys(patch).length) await api('/admin/settings', 'PATCH', patch);
    notify('Settings saved'); await r.reload();
  }}>
    <section className="panel grid gap-4 lg:grid-cols-2"><h2 className="sec-h mb-0 lg:col-span-2">Store details</h2>{SETTINGS.map(([k, l]) => <Field key={k} name={k} label={l} type={k === 'store.phone' ? 'tel' : k === 'store.email' ? 'email' : 'text'} optional={k !== 'store.name'} defaultValue={String(val(k) ?? '')} />)}</section>
    <section className="panel grid gap-5 lg:grid-cols-2">
      <div className="lg:col-span-2"><h2 className="sec-h mb-1">Categories, reasons and outcomes</h2><p>Keep at least one choice in each list. Type a choice and select Create or press Enter. Remove a choice with its ×, then save settings.</p></div>
      {CHOICES.map((choice) => {
        const items = val(choice.name);
        return <ChoiceChips key={choice.name} {...choice} required initial={Array.isArray(items) ? items.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []} />;
      })}
    </section>
    <section className="panel grid gap-4 lg:grid-cols-2"><h2 className="sec-h mb-0 lg:col-span-2">Returns</h2>
      <ReturnRules initial={String(val(RETURN_RULES) ?? '')} />
      <label className="flex min-h-10 items-start gap-2"><input type="checkbox" className="check mt-1" name={LATE_RETURNS} defaultChecked={val(LATE_RETURNS) === true} /><span><b className="text-ink">Late returns</b><span className="block text-sm">Let Store receive a Return for an order that is already Delivered, with the same fit / Unfit check. Off: only returned and partly delivered orders take a Return.</span></span></label>
    </section>
    <section className="panel grid gap-4 lg:grid-cols-2"><h2 className="sec-h mb-0 lg:col-span-2">Customer tags</h2><p className="lg:col-span-2">Changing these retags every customer when you save.</p>{TAG_RULES.map(([k, l, h]) => <Field key={k} name={`customers.${k}`} label={l} hint={h} type="number" inputMode="numeric" min={k.endsWith('Rate') ? 0 : 1} max={k.endsWith('Rate') ? 100 : 100000} step={1} defaultValue={String(val(`customers.${k}`) ?? CUSTOMER_TAG_DEFAULTS[k])} />)}</section>
    <section className="panel grid gap-4 lg:grid-cols-2"><h2 className="sec-h mb-0 lg:col-span-2">Dashboard alerts</h2><p className="lg:col-span-2">Whole numbers from 1 to 1000. The dashboard figures refresh as soon as you save.</p>{ALERT_RULES.map(([k, l, h]) => <Field key={k} name={`dashboard.${k}`} label={l} hint={h} type="number" inputMode="numeric" min={1} max={1000} step={1} defaultValue={String(val(`dashboard.${k}`) ?? DASHBOARD_ALERT_DEFAULTS[k])} />)}</section>
    <section className="panel grid gap-4 lg:grid-cols-2"><h2 className="sec-h mb-0 lg:col-span-2">Order SMS</h2>
      <p className="lg:col-span-2">Select a placeholder to insert it at the cursor. Leave a message blank to restore the default.</p>
      {ORDER_SMS_EVENTS.map((event) => <SmsTemplate key={event} event={event} saved={val(orderSmsKey(event))} />)}
    </section>
    <section className="panel grid gap-4 lg:grid-cols-2"><h2 className="sec-h mb-0 lg:col-span-2">SMS campaigns</h2><Field name={SMS_PRICE} label="Price per SMS part, BDT" hint="The gateway charge for one part. Campaign cost estimates multiply it by the parts and the Customers." inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" placeholder="0.35" optional defaultValue={String(val(SMS_PRICE) ?? '')} /></section>
    <section className="panel grid gap-4 lg:grid-cols-2"><h2 className="sec-h mb-0 lg:col-span-2">Social links</h2>{NETWORKS.map((n) => <Field key={n} name={`s.${n}`} label={`${n} link`} type="url" pattern="https://.*" placeholder="https://" optional defaultValue={social[n] ?? ''} />)}</section>
  </Form></State></>;
}
export function Account() {
  const { user, reloadUser, notify } = useAdmin();
  return <><Head title="Your account" /><p className="mb-6">Signed in as <b className="break-all text-ink">{user.email}</b></p>
    <section className="panel mb-6 max-w-2xl"><h2 className="mb-3 text-lg">Your profile</h2>
      <Form key={`${user.name}:${user.phone}`} submit="Save profile" onSubmit={async (v) => { await api('/account/profile', 'PATCH', v); await reloadUser(); notify('Profile saved'); }}>
        <Field name="name" label="Name" defaultValue={user.name} autoComplete="name" minLength={2} maxLength={120} />
        <Field name="phone" label="Contact phone" type="tel" defaultValue={user.phone ?? ''} autoComplete="tel" optional={!user.phone} />
      </Form>
    </section>
    <section className="panel max-w-2xl"><h2 className="mb-3 text-lg">Change password</h2><Form submit="Change password" onSubmit={async (v, f) => { await api('/account/password', 'POST', v); f.reset(); notify('Password changed. Other devices were signed out.'); }}><Field name="currentPassword" label="Current password" type="password" autoComplete="current-password" /><Field name="newPassword" label="New password" type="password" autoComplete="new-password" minLength={8} hint="At least 8 characters, with letters and numbers." /></Form></section></>;
}
export function StaffPage() {
  const { user, notify, can } = useAdmin(); const allowed = can(P.EMPLOYEE_MANAGE); const r = useData<EmployeeDTO[]>(allowed ? '/admin/staff' : null); const roles = useData<{ id: string; name: string; description: string | null }[]>(allowed ? '/admin/roles' : null); const [e, setE] = useState<EmployeeDTO | 'new' | null>(null); const cur = e && e !== 'new' ? e : null;
  if (!allowed) return <><Head title="Employees" /><p className="panel">You do not have permission to manage Employees.</p></>;
  return <><Head title="Employees"><button type="button" className="btn" onClick={() => setE('new')}>Add Employee</button></Head><State {...r}>{r.data && <Table heads={['Name', 'Email', 'Contact phone', 'Joining date', 'Roles', 'Last login', 'Status', '']} empty="No Employees yet.">{r.data.map((s) => <tr key={s.id}><td><A href={`/staff/${s.id}`}>{s.name}</A></td><td>{s.email}</td><td>{s.phone ?? '—'}</td><td className="whitespace-nowrap">{day(s.joiningDate)}</td><td>{s.roles.map((x) => label(x.role.name)).join(', ')}</td><td>{date(s.lastLoginAt)}</td><td><Badge value={s.status} /></td><td>{s.id === user.id ? 'You' : <span className="acts"><Act aria-label={`Edit ${s.name}`} onClick={() => setE(s)}>Edit</Act></span>}</td></tr>)}</Table>}</State>
    <Dialog open={!!e} onClose={() => setE(null)} title={cur ? `Edit ${cur.name}` : 'Add Employee'}><State {...roles}><Form submit={cur ? 'Save access' : 'Add Employee'} onSubmit={async (v, f) => {
      const rs = new FormData(f).getAll('roles'); if (!rs.length) throw new Error('Choose at least one Role');
      if (cur && v.status === 'DISABLED' && cur.status !== 'DISABLED' && !confirm(`Deactivate ${cur.name}? They will be signed out everywhere and cannot sign in.`)) return;
      if (cur) await api(`/admin/staff/${cur.id}`, 'PUT', { ...v, roles: rs }); else await api('/admin/staff', 'POST', { ...v, roles: rs });
      setE(null); notify('Employee saved'); await r.reload();
    }}>
      {!cur && <><Field name="name" label="Name" /><Field name="email" label="Email" type="email" /><Field name="password" label="Temporary password" type="password" autoComplete="new-password" minLength={8} /></>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="phone" label="Contact phone" type="tel" defaultValue={cur?.phone ?? ''} optional={!!cur && !cur.phone} />
        <Field name="joiningDate" label="Joining date" type="date" defaultValue={cur?.joiningDate ?? ''} optional={!!cur && !cur.joiningDate} />
      </div>
      <fieldset><legend className="label">Roles</legend>{roles.data?.map((x) => <label key={x.id} className="flex min-h-11 items-center gap-2"><input type="checkbox" className="check" name="roles" value={x.name} defaultChecked={cur?.roles.some((y) => y.role.name === x.name)} /><span><b className="text-ink">{label(x.name)}</b> {x.description}</span></label>)}</fieldset>
      <Field name="status" label="Status" as="select" defaultValue={cur?.status ?? 'ACTIVE'}><option value="ACTIVE">Active</option><option value="DISABLED">Inactive</option></Field>
    </Form></State></Dialog></>;
}
export function Audit() { const s = useListState(); const r = useData<Paginated<{ id: string; action: string; entityType: string; entityId: string | null; ip: string | null; createdAt: string; actor: { name: string; email: string } | null }>>(`/admin/audit?${s.query}`); return <><Head title="Audit log" /><State {...r}>{r.data && <><Table heads={['When', 'Who', 'Action', 'Record', 'IP address']} empty="Nothing recorded yet.">{r.data.items.map((a) => <tr key={a.id}><td className="whitespace-nowrap">{date(a.createdAt)}</td><td>{a.actor?.email ?? 'System'}</td><td>{a.action}</td><td>{a.entityType} <code className="text-sm">{a.entityId}</code></td><td>{a.ip}</td></tr>)}</Table><Pager {...r.data} /></>}</State></>; }

/* ---------- requests and reviews ---------- */
const RS = ['NEW', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];
interface ProductRequest { id: string; productName: string; brandName: string; contact: string; referenceUrl: string | null; imageUrl: string | null; status: string; createdAt: string; statusChanges: { id: string; fromStatus: string | null; toStatus: string; note: string; createdAt: string; actor: { name: string } | null }[] }
export function Requests() {
  const c = useData<{ id: string; name: string; email: string; phone: string; subject: string; message: string; status: string; createdAt: string }[]>('/admin/requests/contact'); const p = useData<ProductRequest[]>('/admin/requests/products'); const { notify, reloadRequests } = useAdmin(); const [moving, setMoving] = useState<ProductRequest | null>(null);
  const pick = (id: string, v: string, name: string) => <select className="field w-40" aria-label={`Status of ${name}`} value={v} onChange={(e) => api(`/admin/requests/contact/${id}`, 'PATCH', { status: e.target.value }).then(c.reload, (x: Error) => notify(x.message))}>{RS.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>;
  return <><Head title="Requests" /><h2 className="sec-h">Product requests</h2><State {...p}>{p.data && <Table heads={['Product', 'Contact', 'Reference', 'Received', 'Status', 'History']} empty="No product requests.">{p.data.map((x) => <tr key={x.id}><td>{x.productName}, {x.brandName}</td><td>{x.contact}</td><td>{x.imageUrl && <Image unoptimized src={`/api/v1/admin/requests/image/${x.imageUrl.split('/').pop()}`} alt={`Reference for ${x.productName}`} width={72} height={72} />}{x.referenceUrl && /^https?:/.test(x.referenceUrl) && <a className="text-brand underline" href={x.referenceUrl} target="_blank" rel="noopener noreferrer nofollow">Open link</a>}</td><td>{date(x.createdAt)}</td><td className="whitespace-nowrap"><Badge value={x.status} /><span className="acts mt-2"><Act aria-label={`Change status of ${x.productName}`} onClick={() => setMoving(x)}>Change status</Act></span></td><td className="min-w-64">{x.statusChanges.length ? <ul className="grid gap-2 text-sm">{x.statusChanges.map((h) => <li key={h.id}><b className="text-ink">{h.fromStatus ? `${label(h.fromStatus)} to ${label(h.toStatus)}` : label(h.toStatus)}</b>, {h.actor?.name ?? 'Unknown Employee'}, {date(h.createdAt)}<p className="whitespace-pre-wrap">{h.note}</p></li>)}</ul> : 'No changes yet.'}</td></tr>)}</Table>}</State>
    <Dialog open={!!moving} onClose={() => setMoving(null)} title={moving ? `Change status of ${moving.productName}` : 'Change status'}>{moving && <Form key={moving.id} submit="Save status" onSubmit={async (v) => { await api(`/admin/requests/products/${moving.id}`, 'PATCH', { status: v.status, note: v.note }); setMoving(null); notify('Request updated'); await p.reload(); reloadRequests(); }}><Field name="status" label="New status" as="select" defaultValue={RS.find((s) => s !== moving.status)}>{RS.filter((s) => s !== moving.status).map((s) => <option key={s} value={s}>{label(s)}</option>)}</Field><Field name="note" label="Note" as="textarea" maxLength={2000} hint="Say why. Your name and the time are saved with it." /></Form>}</Dialog>
    <h2 className="sec-h mt-8">Contact messages</h2><State {...c}>{c.data && <Table heads={['From', 'Message', 'Received', 'Status']} empty="No messages.">{c.data.map((x) => <tr key={x.id}><td>{x.name}<br />{x.email}<br />{x.phone}</td><td className="max-w-[60ch]"><b className="text-ink">{x.subject}</b><p className="whitespace-pre-wrap">{x.message}</p></td><td>{date(x.createdAt)}</td><td>{pick(x.id, x.status, x.subject)}</td></tr>)}</Table>}</State></>;
}
export function Reviews() {
  const r = useData<{ id: string; name: string; rating: number; title: string | null; body: string; status: string; isVerifiedPurchase: boolean; createdAt: string; product: { name: string } }[]>('/admin/reviews'); const { notify } = useAdmin(); const set = (id: string, status: string) => api(`/admin/reviews/${id}`, 'PATCH', { status }).then(r.reload, (e: Error) => notify(e.message));
  return <><Head title="Reviews" /><State {...r}>{r.data && <Table heads={['Product', 'Review', 'Received', 'Status', '']} empty="No reviews yet.">{r.data.map((x) => <tr key={x.id}><td>{x.product.name}</td><td className="max-w-[60ch]">{x.rating}/5 by {x.name}{x.isVerifiedPurchase && ', verified purchase'}<br />{x.title && <b className="text-ink">{x.title} </b>}{x.body}</td><td>{date(x.createdAt)}</td><td><Badge value={x.status} /></td><td className="whitespace-nowrap"><span className="acts">{x.status !== 'APPROVED' && <Act aria-label={`Approve review by ${x.name}`} onClick={() => set(x.id, 'APPROVED')}>Approve</Act>}{x.status !== 'REJECTED' && <Act danger aria-label={`Reject review by ${x.name}`} onClick={() => set(x.id, 'REJECTED')}>Reject</Act>}</span></td></tr>)}</Table>}</State></>;
}
