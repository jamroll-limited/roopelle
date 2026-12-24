'use client';
import { formatBDT } from '@roopelle/shared/money';
import { CUSTOMER_TAGS, PERMISSIONS as P } from '@roopelle/shared/enums';
import type { LocationDivisionDTO, Paginated } from '@roopelle/shared';
import { X } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Act, Badge, date, Dialog, Filters, Head, label, Pager, State, Table, useData, useListState } from './ui';

interface CustRow { id: string; name: string; email: string | null; phone: string | null; status: string; createdAt: string; tag: string; ordersCount: number; deliveredCount: number; returnedCount: number; rejectedCount: number; totalSpent: string; lastOrderAt: string | null; successRate: number | null; returnRate: number | null }
interface ListedCustomer extends CustRow { registered: boolean; policeStation: string | null; district: string | null }
interface Addr { id: string; fullName: string; phone: string; line1: string; district: string; policeStationId: string | null; isDefaultShipping: boolean; policeStation: { name: string; district: { id: string; divisionId: string } } | null }
interface Cust extends CustRow { extraPhones: { id: string; phoneKey: string }[]; lastLoginAt: string | null; smsOptOut: boolean; addresses: Addr[]; orders: { id: string; number: number; status: string; grandTotal: string; placedAt: string }[] }
interface Dup { phone: string; customers: { id: string; name: string; email: string | null; status: string; ordersCount: number }[] }

const percent = (n: number | null) => (n === null ? '' : `${n}%`);

function Sort({ k, children }: { k: string; children: string }) {
  const s = useListState(); const on = (s.get('sort') || 'createdAt') === k; const dir = s.get('dir') || 'desc';
  return <button type="button" className="font-semibold hover:underline" aria-label={`Sort by ${children.toLowerCase()}${on ? `, now ${dir === 'asc' ? 'ascending' : 'descending'}` : ''}`} onClick={() => s.set({ sort: k, dir: on ? (dir === 'desc' ? 'asc' : 'desc') : k === 'name' ? 'asc' : 'desc' })}>{children}{on && (dir === 'asc' ? ' ↑' : ' ↓')}</button>;
}

function Duplicates({ list, id }: { list: Dup[]; id?: string }) {
  const shown = id ? list.filter((d) => d.customers.some((c) => c.id === id)) : list;
  if (!shown.length) return null;
  return <div className="panel mb-4" role="status"><p className="text-ink">{id ? 'Another customer has the same phone number.' : `${shown.length} phone ${shown.length === 1 ? 'number is' : 'numbers are'} shared by more than one customer.`} They date from before a phone number could belong to only one customer, so they were not merged. Change or disable all but one so that person owns the number.</p>
    <ul className="mt-2 grid gap-1">{shown.map((d) => <li key={d.phone}>{d.phone}: {d.customers.map((c, i) => <span key={c.id}>{i > 0 && ', '}{c.id === id ? c.name : <A href={`/customers/${c.id}`}>{c.name}</A>} ({c.ordersCount} orders{c.status === 'DISABLED' && ', disabled'})</span>)}</li>)}</ul></div>;
}

export function Customers() {
  const s = useListState(); const tree = useData<LocationDivisionDTO[]>('/locations'); const dups = useData<Dup[]>('/admin/customers/duplicates');
  const q = new URLSearchParams(s.query);
  // A division change must not leave a District or Police station from another division filtering the list.
  const division = tree.data?.find((d) => d.id === q.get('divisionId'));
  const districts = (division ? division.districts : tree.data?.flatMap((d) => d.districts)) ?? [];
  const district = districts.find((d) => d.id === q.get('districtId'));
  const stations = (district ? district.stations : districts.flatMap((d) => d.stations));
  if (tree.data && !division) q.delete('divisionId'); if (tree.data && !district) q.delete('districtId'); if (tree.data && !stations.some((x) => x.id === q.get('policeStationId'))) q.delete('policeStationId');
  const r = useData<Paginated<ListedCustomer>>(tree.data ? `/admin/customers?${q}` : null);
  return <><Head title="Customers" />{dups.data && <Duplicates list={dups.data} />}
    <Filters placeholder="Name, email or phone" statuses={['ACTIVE', 'DISABLED']} more={[['tag', 'Tag', CUSTOMER_TAGS.map((t): [string, string] => [t, label(t)])], ['divisionId', 'Division', (tree.data ?? []).map((d): [string, string] => [d.id, d.name])], ['districtId', 'District', districts.map((d): [string, string] => [d.id, d.name])], ['policeStationId', 'Police station', stations.map((x): [string, string] => [x.id, x.name])]]} />
    <State {...(tree.data ? r : tree)}>{r.data && <><Table heads={[<Sort key="n" k="name">Customer</Sort>, 'Phone', 'Police station', 'District', 'Tag', <Sort key="s" k="successRate">Success rate</Sort>, <Sort key="rr" k="returnRate">Return rate</Sort>, <Sort key="o" k="orders">Orders</Sort>, <Sort key="d" k="delivered">Delivered</Sort>, <Sort key="r" k="returned">Returned</Sort>, <Sort key="j" k="rejected">Rejected</Sort>, <Sort key="t" k="totalSpent">Spent</Sort>, <Sort key="l" k="lastOrderAt">Last order</Sort>, 'Status']} empty="No customers match.">{r.data.items.map((c) => <tr key={c.id}>
      <td><A href={`/customers/${c.id}`}>{c.name}</A><span className="block text-sm">{c.registered ? 'Registered' : 'Guest'}</span>{c.email && <span className="block text-sm">{c.email}</span>}</td><td className="whitespace-nowrap">{c.phone ?? '—'}</td>
      <td>{c.policeStation ?? '—'}</td><td>{c.district ?? '—'}</td><td><Badge value={c.tag} /></td><td>{percent(c.successRate)}</td><td>{percent(c.returnRate)}</td>
      <td>{c.ordersCount}</td><td>{c.deliveredCount}</td><td>{c.returnedCount}</td><td>{c.rejectedCount}</td><td className="whitespace-nowrap">{formatBDT(c.totalSpent)}</td><td>{date(c.lastOrderAt)}</td><td><Badge value={c.status} /></td></tr>)}</Table><Pager {...r.data} /></>}</State></>;
}

/** Division, District, then an optional Police station, from the public location tree. */
function AddressForm({ tree, cur, onSubmit }: { tree: LocationDivisionDTO[]; cur: Addr | null; onSubmit: (v: Record<string, string>, area: { district: string; policeStationId: string }) => Promise<void> }) {
  const home = cur && tree.find((d) => d.districts.some((x) => x.name === cur.district));
  const [divisionId, setDivisionId] = useState(home?.id ?? ''); const [district, setDistrict] = useState(cur?.district ?? ''); const [stationId, setStationId] = useState(cur?.policeStationId ?? '');
  const districts = tree.find((d) => d.id === divisionId)?.districts ?? []; const stations = districts.find((d) => d.name === district)?.stations ?? [];
  return <Form submit="Save address" onSubmit={(v) => onSubmit(v, { district, policeStationId: stationId })}>
    <Field name="fullName" label="Full name" defaultValue={cur?.fullName} /><Field name="phone" label="Mobile number" type="tel" defaultValue={cur?.phone} /><Field name="line1" label="Address" defaultValue={cur?.line1} />
    <Field name="division" label="Division" as="select" value={divisionId} onChange={(e) => { setDivisionId(e.target.value); setDistrict(''); setStationId(''); }}><option value="" disabled>Select division</option>{tree.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Field>
    <Field name="district" label="District" as="select" value={district} disabled={!divisionId} onChange={(e) => { setDistrict(e.target.value); setStationId(''); }}><option value="" disabled>Select district</option>{districts.map((d) => <option key={d.id}>{d.name}</option>)}</Field>
    <Field name="policeStationId" label="Police station" as="select" optional value={stationId} disabled={!district} onChange={(e) => setStationId(e.target.value)}><option value="">No Police station</option>{stations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Field>
    <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="isDefaultShipping" className="check" defaultChecked={cur?.isDefaultShipping} />Default delivery address</label></Form>;
}

/** Other numbers the same person orders from: an order on any of them counts for this Customer. */
function OtherNumbers({ id, phones, canEdit, onChange }: { id: string; phones: { id: string; phoneKey: string }[]; canEdit: boolean; onChange: () => Promise<unknown> }) {
  const { notify } = useAdmin(); const [phone, setPhone] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const run = async (f: () => Promise<unknown>, done: string) => { setBusy(true); setError(''); try { await f(); await onChange(); notify(done); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); } };
  if (!phones.length && !canEdit) return null;
  return <div className="panel mb-4"><p className="mb-2 font-semibold text-ink">Other phone numbers</p>
    {phones.length ? <ul className="mb-3 flex flex-wrap gap-2">{phones.map((p) => <li key={p.id} className="inline-flex min-h-8 items-center gap-1 rounded-full bg-tint pr-1 pl-3 text-sm tabular-nums text-ink">{p.phoneKey}{canEdit && <button type="button" className="icon-btn size-7" aria-label={`Remove ${p.phoneKey}`} title="Remove" disabled={busy} onClick={() => confirm(`Remove ${p.phoneKey} from this customer? Past orders stay with them; a new order on it makes a new customer.`) && void run(() => api(`/admin/customers/${id}/phones/${p.id}`, 'DELETE'), `${p.phoneKey} removed`)}><X size={14} aria-hidden /></button>}</li>)}</ul> : <p className="mb-3 text-sm">None. Add a number when this customer also orders from another one.</p>}
    {canEdit && <form className="flex flex-wrap items-start gap-2" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/admin/customers/${id}/phones`, 'POST', { phone }), `${phone.trim()} added`)) setPhone(''); }}>
      <label className="sr-only" htmlFor="extra-phone">Another phone number</label><input id="extra-phone" className="field max-w-56" inputMode="tel" autoComplete="off" placeholder="01XXXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} aria-invalid={!!error} aria-describedby={error ? 'extra-phone-error' : undefined} />
      <button type="submit" className="btn btn-outline" disabled={busy || !phone.trim()}>Add number</button>
      {error && <p id="extra-phone-error" role="alert" className="w-full text-sm text-brand-dark">{error}</p>}</form>}</div>;
}
export function Customer({ id }: { id: string }) {
  const r = useData<Cust>(`/admin/customers/${id}`); const tree = useData<LocationDivisionDTO[]>('/locations'); const dups = useData<Dup[]>('/admin/customers/duplicates'); const c = r.data; const { can, notify } = useAdmin();
  const [edit, setEdit] = useState<'details' | 'new' | Addr | null>(null); const addr = edit && typeof edit === 'object' ? edit : null; const canEdit = can(P.CUSTOMER_EDIT);
  const patch = async (body: object, done: string) => { await api(`/admin/customers/${id}`, 'PATCH', body); notify(done); await Promise.all([r.reload(), dups.reload()]); };
  const stats: [string, React.ReactNode][] = c ? [['Tag', <Badge key="t" value={c.tag} />], ['Orders', c.ordersCount], ['Delivered', c.deliveredCount], ['Returned', c.returnedCount], ['Rejected', c.rejectedCount], ['Total spent', formatBDT(c.totalSpent)], ['Success rate', percent(c.successRate)], ['Return rate', percent(c.returnRate)], ['Last order', date(c.lastOrderAt)], ['Last login', date(c.lastLoginAt)], ['Joined', date(c.createdAt)]] : [];
  return <State {...r}>{c && <><Head title={c.name}>{canEdit && <><button type="button" className="btn" onClick={() => setEdit('details')}>Edit details</button><button type="button" className="btn btn-outline" onClick={async () => { try { await patch({ smsOptOut: !c.smsOptOut }, c.smsOptOut ? 'SMS campaigns turned on' : 'SMS campaigns turned off'); } catch (e) { notify((e as Error).message); } }}>{c.smsOptOut ? 'Allow SMS campaigns' : 'Stop SMS campaigns'}</button><button type="button" className="btn btn-outline" onClick={async () => { const next = c.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'; if (next === 'DISABLED' && !confirm(`Disable ${c.name}? They will be signed out and cannot log in.`)) return; try { await patch({ status: next }, 'Customer updated'); } catch (e) { notify((e as Error).message); } }}>{c.status === 'ACTIVE' ? 'Disable account' : 'Enable account'}</button></>}</Head>
    {dups.data && <Duplicates list={dups.data} id={id} />}
    <p className="mb-4">{c.phone ?? 'No phone'}{c.email && `, ${c.email}`}. <Badge value={c.status} />{c.smsOptOut && <> <span className="inline-flex min-h-7 items-center rounded-full bg-soft px-3 text-sm font-semibold text-brand-dark">No SMS campaigns</span></>}</p>
    <OtherNumbers id={id} phones={c.extraPhones} canEdit={canEdit} onChange={r.reload} />
    <dl className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{stats.map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="text-lg font-semibold text-ink">{v}</dd></div>)}</dl>
    <h2 className="sec-h">Orders</h2><Table heads={['Order', 'Placed', 'Status', 'Total']} empty="No orders yet.">{c.orders.map((o) => <tr key={o.id}><td><A href={`/orders/${o.id}`}>RP-{o.number}</A></td><td>{date(o.placedAt)}</td><td><Badge value={o.status} /></td><td>{formatBDT(o.grandTotal)}</td></tr>)}</Table>
    <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-3"><h2 className="sec-h mb-0">Addresses</h2>{canEdit && <button type="button" className="btn btn-outline" onClick={() => setEdit('new')}>Add address</button>}</div>
    <Table heads={['Name', 'Address', 'Police station', 'District', '']} empty="No saved addresses.">{c.addresses.map((a) => <tr key={a.id}><td>{a.fullName}<span className="block text-sm">{a.phone}{a.isDefaultShipping && ', default'}</span></td><td>{a.line1}</td><td>{a.policeStation?.name ?? '—'}</td><td>{a.district}</td><td className="whitespace-nowrap">{canEdit && <span className="acts"><Act aria-label={`Edit address for ${a.fullName}`} onClick={() => setEdit(a)}>Edit</Act><Act danger aria-label={`Delete address for ${a.fullName}`} onClick={async () => { if (!confirm(`Delete the address for ${a.fullName}?`)) return; try { await api(`/admin/customers/${id}/addresses/${a.id}`, 'DELETE'); notify('Address deleted'); await r.reload(); } catch (e) { notify((e as Error).message); } }}>Delete</Act></span>}</td></tr>)}</Table>
    <Dialog open={edit === 'details'} onClose={() => setEdit(null)} title="Edit details"><Form submit="Save details" onSubmit={async (v) => { const body = { ...(v.name !== c.name && { name: v.name }), ...(v.phone && v.phone !== c.phone && { phone: v.phone }) }; if (Object.keys(body).length) await patch(body, 'Details saved'); setEdit(null); }}><Field name="name" label="Full name" defaultValue={c.name} /><Field name="phone" label="Mobile number" type="tel" optional defaultValue={c.phone ?? ''} hint="Another customer cannot have this number. A changed number is unverified until the customer verifies it by SMS." /></Form></Dialog>
    <Dialog open={!!edit && edit !== 'details'} onClose={() => setEdit(null)} title={addr ? 'Edit address' : 'Add address'}>{edit && edit !== 'details' && (tree.data ? <AddressForm key={addr?.id ?? 'new'} tree={tree.data} cur={addr} onSubmit={async (v, area) => { await api(addr ? `/admin/customers/${id}/addresses/${addr.id}` : `/admin/customers/${id}/addresses`, addr ? 'PUT' : 'POST', { fullName: v.fullName, phone: v.phone, line1: v.line1, district: area.district, policeStationId: area.policeStationId || null, isDefaultShipping: v.isDefaultShipping === 'on' }); notify('Address saved'); setEdit(null); await r.reload(); }} /> : <p role={tree.error ? 'alert' : 'status'}>{tree.error || 'Loading…'}</p>)}</Dialog></>}</State>;
}
