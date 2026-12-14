'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { DeliveryPartnerDTO, Paginated, StationPartnerDTO } from '@roopelle/shared';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Badge, Dialog, Filters, Head, Pager, State, Table, date, useData, useListState } from './ui';

interface ZoneRow { id: string; name: string; charge: string; freeOverAmount: string | null; estimatedDays: string | null; codAllowed: boolean; isFallback: boolean; stationCount: number; deliveryPartnerId: string | null; deliveryPartner: { id: string; name: string; isActive: boolean } | null }
interface DistrictRow { id: string; name: string; division: { id: string; name: string }; stationCount: number }
interface PathaoMap { cityId: number | null; zoneId: number | null; areaId: number | null; cityName: string | null; zoneName: string | null; areaName: string | null }
interface StationRow { id: string; name: string; bnName: string | null; kind: string; isActive: boolean; district: { id: string; name: string; division: { id: string; name: string } }; zone: { id: string; name: string } | null; chargeOverride: string | null; effectiveCharge: string | null; chargeSource: 'station' | 'zone' | 'fallback' | null; pricedBy: string | null; deliveryPartnerId: string | null; deliveryPartner: ZoneRow['deliveryPartner']; assignedPartner: StationPartnerDTO | null; pathao: PathaoMap }
interface PathaoSync { state: 'idle' | 'running' | 'done' | 'failed'; finishedAt?: string; cities?: number; zones?: number; areas?: number; failedZones?: number; error?: string }
interface PathaoLists { status: PathaoSync; cities: { id: number; name: string }[]; zones: { id: number; cityId: number; name: string }[]; areas: { id: number; zoneId: number; name: string; homeDeliveryAvailable: boolean }[] }
const num = (s: string | undefined) => (s ? Number(s) : null);
/** The saved choice stays selectable even before the lists are fetched, or when Pathao dropped it from them. */
const withCurrent = (list: { id: number; name: string }[], id: number | null, name: string | null) => (id && name && !list.some((x) => x.id === id) ? [{ id, name }, ...list] : list);
const SOURCE = { station: "Police station's own charge", zone: 'Zone charge', fallback: 'Fallback Zone charge' };
const PARTNER_SOURCE = { station: "Police station's own partner", zone: 'Zone default', fallback: 'Fallback Zone default' };

/** Lists the partners an Admin may choose. Hidden without Delivery partner permission, so saving then leaves the partner unchanged. */
function PartnerSelect({ partners, current, blank, hint }: { partners: DeliveryPartnerDTO[] | null; current: { id: string } | null; blank: string; hint: string }) {
  if (!partners) return null;
  return <Field name="deliveryPartnerId" label="Delivery partner" as="select" optional defaultValue={current?.id ?? ''} hint={hint}><option value="">{blank}</option>{partners.filter((p) => p.isActive || p.id === current?.id).map((p) => <option key={p.id} value={p.id}>{p.name}{p.kind === 'COURIER' ? ' (courier)' : ''}{p.isActive ? '' : ' (deactivated)'}</option>)}</Field>;
}

export function Locations() {
  const s = useListState(); const tab = s.get('tab') === 'zones' ? 'zones' : 'stations'; const { can } = useAdmin();
  const zones = useData<ZoneRow[]>('/admin/zones'); const districts = useData<DistrictRow[]>('/admin/locations/districts'); const partners = useData<DeliveryPartnerDTO[]>(can(P.PARTNER_MANAGE) ? '/admin/delivery-partners' : null);
  return <><Head title="Locations" /><nav aria-label="Location sections" className="mb-4 flex gap-2">{(['stations', 'zones'] as const).map((t) => <button key={t} type="button" className={`btn ${t === tab ? '' : 'btn-outline'}`} aria-current={t === tab ? 'page' : undefined} onClick={() => s.set({ tab: t === 'stations' ? '' : t })}>{t === 'stations' ? 'Police stations' : 'Zones'}</button>)}</nav>
    <State data={zones.data && districts.data} error={zones.error || districts.error} reload={() => { void zones.reload(); void districts.reload(); }}>{zones.data && districts.data && (tab === 'zones' ? <Zones zones={zones.data} districts={districts.data} partners={partners.data} reload={zones.reload} /> : <Stations zones={zones.data} districts={districts.data} partners={partners.data} reloadZones={zones.reload} reloadDistricts={districts.reload} />)}</State></>;
}

function Stations({ zones, districts, partners, reloadZones, reloadDistricts }: { zones: ZoneRow[]; districts: DistrictRow[]; partners: DeliveryPartnerDTO[] | null; reloadZones: () => Promise<void>; reloadDistricts: () => Promise<void> }) {
  const s = useListState(); const { notify } = useAdmin(); const r = useData<Paginated<StationRow>>(`/admin/locations/stations?${s.query}`);
  const [edit, setEdit] = useState<StationRow | 'new' | null>(null); const [picked, setPicked] = useState<string[]>([]); const cur = edit && edit !== 'new' ? edit : null;
  const divisions = [...new Map(districts.map((d) => [d.division.id, d.division.name])).entries()] as [string, string][];
  const inDivision = districts.filter((d) => !s.get('divisionId') || d.division.id === s.get('divisionId'));
  const assignable = zones.filter((z) => !z.isFallback); const fallback = zones.find((z) => z.isFallback);
  const all = r.data?.items.length ? r.data.items.every((x) => picked.includes(x.id)) : false;
  const done = async (m: string) => { notify(m); await Promise.all([r.reload(), reloadZones(), reloadDistricts()]); };
  return <>
    <div className="mb-4 flex flex-wrap items-center justify-end gap-3"><PathaoFetch /><button type="button" className="btn" onClick={() => setEdit('new')}>Add Police station</button></div>
    <Filters placeholder="Police station or district" more={[['divisionId', 'Division', divisions], ['districtId', 'District', inDivision.map((d) => [d.id, d.name])], ['zoneId', 'Zone', [...zones.filter((z) => !z.isFallback).map((z): [string, string] => [z.id, z.name]), ['none', `No Zone${fallback ? `, priced by ${fallback.name}` : ''}`]]]]} />
    {picked.length > 0 && assignable.length > 0 && <Form className="panel mb-4 flex flex-wrap items-end gap-3" submit={`Move ${picked.length} to Zone`} onSubmit={async (v) => { const m = await api<{ moved: number }>(`/admin/zones/${v.zoneId}/stations`, 'POST', { stationIds: picked }); setPicked([]); await done(`${m.moved} Police stations moved`); }}><div className="min-w-48"><Field name="zoneId" label={`${picked.length} selected, move to Zone`} as="select" defaultValue=""><option value="" disabled>Choose a Zone</option>{assignable.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</Field></div></Form>}
    <State {...r}>{r.data && <><Table heads={[<input key="all" type="checkbox" className="check" aria-label="Select all Police stations on this page" checked={all} onChange={(e) => setPicked((p) => (e.target.checked ? [...new Set([...p, ...r.data!.items.map((x) => x.id)])] : p.filter((id) => !r.data!.items.some((x) => x.id === id))))} />, 'Police station', 'District', 'Zone', 'Delivery partner', 'Delivery charge', 'Status', '']} empty="No Police stations match.">{r.data.items.map((x) => <tr key={x.id}>
      <td><input type="checkbox" className="check" aria-label={`Select ${x.name}, ${x.district.name}`} checked={picked.includes(x.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, x.id] : p.filter((id) => id !== x.id)))} /></td>
      <td>{x.name}{x.bnName && <span className="block text-sm">{x.bnName}</span>}</td><td>{x.district.name}<span className="block text-sm">{x.district.division.name}</span></td>
      <td>{x.zone?.name ?? <span>None{x.pricedBy && <span className="block text-sm">Priced by {x.pricedBy}</span>}</span>}</td>
      <td>{x.assignedPartner ? <span>{x.assignedPartner.partner.name}<span className="block text-sm">{PARTNER_SOURCE[x.assignedPartner.source]}</span></span> : '—'}{x.pathao.zoneName && <span className="block text-sm">Pathao: {[x.pathao.areaName, x.pathao.zoneName, x.pathao.cityName].filter(Boolean).join(', ')}</span>}</td>
      <td>{x.effectiveCharge ? formatBDT(x.effectiveCharge) : '—'}{x.chargeSource && <span className="block text-sm">{SOURCE[x.chargeSource]}</span>}</td>
      <td><Badge value={x.isActive ? 'ACTIVE' : 'DISABLED'} /></td><td><button type="button" className="underline" aria-label={`Edit ${x.name}, ${x.district.name}`} onClick={() => setEdit(x)}>Edit</button></td></tr>)}</Table><Pager {...r.data} /></>}</State>
    <Dialog open={!!edit} onClose={() => setEdit(null)} title={cur ? `Edit ${cur.name}` : 'Add Police station'}><Form submit="Save Police station" onSubmit={async (v) => {
      if (cur) await api(`/admin/locations/stations/${cur.id}`, 'PATCH', { name: v.name, bnName: v.bnName ?? null, zoneId: v.zoneId ?? null, chargeOverride: v.chargeOverride ?? null, isActive: v.isActive === 'on', pathaoCityId: num(v.pathaoCityId), pathaoZoneId: num(v.pathaoZoneId), pathaoAreaId: num(v.pathaoAreaId), ...(partners ? { deliveryPartnerId: v.deliveryPartnerId ?? null } : {}) });
      else await api('/admin/locations/stations', 'POST', { districtId: v.districtId, name: v.name, bnName: v.bnName ?? null });
      setEdit(null); await done('Police station saved'); }}>
      {!cur && <Field name="districtId" label="District" as="select" defaultValue=""><option value="" disabled>Choose a district</option>{districts.map((d) => <option key={d.id} value={d.id}>{d.name}, {d.division.name}</option>)}</Field>}
      <Field name="name" label="Name" defaultValue={cur?.name} /><Field name="bnName" label="Name in Bangla" optional defaultValue={cur?.bnName ?? ''} />
      {cur && <><Field name="zoneId" label="Zone" as="select" optional defaultValue={cur.zone?.id ?? ''} hint="Without a Zone the fallback Zone's charge applies."><option value="">No Zone{fallback ? `, priced by ${fallback.name}` : ''}</option>{assignable.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</Field>
        <PartnerSelect partners={partners} current={cur.deliveryPartner} blank="Zone default" hint="Leave on Zone default to use the Zone's Delivery partner. Choose one to override it for this Police station." />
        <PathaoMapping key={cur.id} station={cur} />
        <Field name="chargeOverride" label="Own delivery charge" inputMode="decimal" optional defaultValue={cur.chargeOverride ?? ''} hint="Leave empty to use the Zone charge. Free-delivery limit, delivery time and cash on delivery still follow the Zone." />
        <label className="flex min-h-10 items-center gap-2"><input type="checkbox" className="check" name="isActive" defaultChecked={cur.isActive} />Customers can choose this Police station</label></>}
    </Form></Dialog></>;
}

/** Fetches Pathao's city, zone and area lists in the background (about a minute) and shows how the last fetch went. */
function PathaoFetch() {
  const { notify } = useAdmin(); const r = useData<PathaoLists>('/admin/pathao/locations'); const st = r.data?.status; const { reload } = r;
  useEffect(() => { if (st?.state !== 'running') return; const t = setTimeout(() => void reload(), 3000); return () => clearTimeout(t); }, [st, reload]); // follows the job until it ends
  const running = st?.state === 'running';
  return <>
    {st && <p className="text-sm" role="status">{running ? 'Fetching Pathao locations…' : st.state === 'done' ? `Pathao locations fetched ${date(st.finishedAt)}: ${st.cities} cities, ${st.zones} zones, ${st.areas} areas${st.failedZones ? `, ${st.failedZones} zones failed` : ''}` : st.state === 'failed' ? `The last fetch of Pathao locations failed: ${st.error}` : 'Pathao locations have not been fetched yet'}</p>}
    <button type="button" className="btn btn-outline" disabled={!st || running} onClick={async () => { try { await api('/admin/pathao/locations/sync', 'POST'); notify('Fetching Pathao locations'); await reload(); } catch (e) { notify((e as Error).message); } }}>{running ? 'Fetching…' : 'Fetch Pathao locations'}</button>
  </>;
}

/** Pathao's city, zone and area for one Police station. Optional: without it Pathao reads the address text. All three are saved together. */
function PathaoMapping({ station }: { station: StationRow }) {
  const p = station.pathao; const [city, setCity] = useState(p.cityId ? String(p.cityId) : ''); const [zone, setZone] = useState(p.zoneId ? String(p.zoneId) : ''); const [area, setArea] = useState(p.areaId ? String(p.areaId) : '');
  const r = useData<PathaoLists>(`/admin/pathao/locations?${new URLSearchParams([...(city ? [['cityId', city]] : []), ...(city && zone ? [['zoneId', zone]] : [])])}`); const d = r.data;
  const cities = withCurrent(d?.cities ?? [], p.cityId, p.cityName); const zones = withCurrent(d?.zones.filter((z) => z.cityId === Number(city)) ?? [], p.zoneId, p.zoneName); const areas = withCurrent(d?.areas.filter((a) => a.zoneId === Number(zone)).map((a) => ({ id: a.id, name: a.homeDeliveryAvailable ? a.name : `${a.name} (no home delivery)` })) ?? [], p.areaId, p.areaName);
  const pick = (set: (v: string) => void, ...reset: ((v: string) => void)[]) => (e: React.ChangeEvent<HTMLInputElement>) => { set((e.target as unknown as HTMLSelectElement).value); reset.forEach((f) => f('')); };
  return <fieldset className="grid gap-4 rounded-2xl border border-line p-4"><legend className="px-2 font-semibold text-ink">Pathao area</legend>
    <Field name="pathaoCityId" label="Pathao city" as="select" optional value={city} onChange={pick(setCity, setZone, setArea)} hint={d && !d.cities.length ? 'No Pathao locations yet. Use Fetch Pathao locations first.' : 'Optional. Without it Pathao works the area out from the address.'}><option value="">No Pathao city</option>{cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Field>
    {city && <Field name="pathaoZoneId" label="Pathao zone" as="select" optional value={zone} onChange={pick(setZone, setArea)}><option value="">Choose a zone</option>{zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</Field>}
    {city && zone && <Field name="pathaoAreaId" label="Pathao area" as="select" optional value={area} onChange={pick(setArea)}><option value="">Any area in the zone</option>{areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Field>}
  </fieldset>;
}

function Zones({ zones, districts, partners, reload }: { zones: ZoneRow[]; districts: DistrictRow[]; partners: DeliveryPartnerDTO[] | null; reload: () => Promise<void> }) {
  const { notify } = useAdmin(); const [edit, setEdit] = useState<ZoneRow | 'new' | null>(null); const [covering, setCovering] = useState<ZoneRow | null>(null); const cur = edit && edit !== 'new' ? edit : null;
  return <>
    <div className="mb-4 flex justify-end"><button type="button" className="btn" onClick={() => setEdit('new')}>Add Zone</button></div>
    <Table heads={['Zone', 'Delivery charge', 'Free for orders over', 'Delivery time', 'Cash on delivery', 'Default Delivery partner', 'Police stations', '']} empty="There are no Zones, so customers cannot check out.">{zones.map((z) => <tr key={z.id}>
      <td>{z.name}{z.isFallback && <span className="block text-sm">Fallback: every Police station without a Zone</span>}</td><td>{formatBDT(z.charge)}</td><td>{z.freeOverAmount ? formatBDT(z.freeOverAmount) : '—'}</td><td>{z.estimatedDays ?? '—'}</td><td>{z.codAllowed ? 'Yes' : 'No'}</td><td>{z.deliveryPartner ? <span>{z.deliveryPartner.name}{!z.deliveryPartner.isActive && <span className="block text-sm">Deactivated</span>}</span> : '—'}</td><td>{z.isFallback ? 'All others' : z.stationCount}</td>
      <td className="whitespace-nowrap"><button type="button" className="mr-4 underline" aria-label={`Edit Zone ${z.name}`} onClick={() => setEdit(z)}>Edit</button>{!z.isFallback && <button type="button" className="mr-4 underline" aria-label={`Police stations in ${z.name}`} onClick={() => setCovering(z)}>Districts</button>}{!z.isFallback && <button type="button" className="underline" aria-label={`Delete Zone ${z.name}`} onClick={async () => { if (!confirm(`Delete ${z.name}? Its ${z.stationCount} Police stations will use the fallback Zone charge.`)) return; try { await api(`/admin/zones/${z.id}`, 'DELETE'); notify('Zone deleted'); await reload(); } catch (e) { notify((e as Error).message); } }}>Delete</button>}</td></tr>)}</Table>
    <Dialog open={!!edit} onClose={() => setEdit(null)} title={cur ? `Edit ${cur.name}` : 'Add Zone'}><Form submit="Save Zone" onSubmit={async (v) => {
      const body = { name: v.name, charge: v.charge, freeOverAmount: v.freeOverAmount ?? null, estimatedDays: v.estimatedDays ?? null, codAllowed: v.codAllowed === 'on', isFallback: cur?.isFallback || v.isFallback === 'on', ...(partners ? { deliveryPartnerId: v.deliveryPartnerId ?? null } : {}) };
      await api(cur ? `/admin/zones/${cur.id}` : '/admin/zones', cur ? 'PUT' : 'POST', body); setEdit(null); notify('Zone saved'); await reload(); }}>
      <Field name="name" label="Name" defaultValue={cur?.name} /><Field name="charge" label="Delivery charge" inputMode="decimal" defaultValue={cur?.charge} /><Field name="freeOverAmount" label="Free for orders over" inputMode="decimal" optional defaultValue={cur?.freeOverAmount ?? ''} /><Field name="estimatedDays" label="Delivery time" optional defaultValue={cur?.estimatedDays ?? ''} hint="For example 1–2 business days." />
      <PartnerSelect partners={partners} current={cur?.deliveryPartner ?? null} blank="None" hint="Delivers to this Zone's Police stations unless a Police station has its own Delivery partner." />
      <label className="flex min-h-10 items-center gap-2"><input type="checkbox" className="check" name="codAllowed" defaultChecked={cur?.codAllowed ?? true} />Allow cash on delivery</label>
      <label className="flex min-h-10 items-center gap-2"><input type="checkbox" className="check" name="isFallback" defaultChecked={cur?.isFallback} disabled={cur?.isFallback} />Fallback Zone: prices every Police station that has no Zone</label>
    </Form></Dialog>
    <Dialog open={!!covering} onClose={() => setCovering(null)} title={covering ? `Districts in ${covering.name}` : 'Districts'}><Form submit="Apply" onSubmit={async (v) => {
      const add = v.mode === 'add'; const r = await api<{ moved?: number; removed?: number }>(`/admin/zones/${covering!.id}/stations`, add ? 'POST' : 'DELETE', { districtId: v.districtId });
      setCovering(null); notify(add ? `${r.moved} Police stations added to ${covering!.name}` : `${r.removed} Police stations removed from ${covering!.name}`); await reload(); }}>
      <Field name="districtId" label="District" as="select" defaultValue=""><option value="" disabled>Choose a district</option>{districts.map((d) => <option key={d.id} value={d.id}>{d.name}, {d.division.name} ({d.stationCount} Police stations)</option>)}</Field>
      <Field name="mode" label="Action" as="select" defaultValue="add"><option value="add">Add every Police station in this district to the Zone</option><option value="remove">Remove this district's Police stations from the Zone</option></Field>
      <p className="text-sm">A Police station is in one Zone at most, so adding moves it out of its current Zone. Use the Police stations tab to move single stations.</p>
    </Form></Dialog></>;
}
