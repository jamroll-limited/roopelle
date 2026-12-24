'use client';
import type { LocationDivisionDTO } from '@roopelle/shared';
import { areaOptions, districtLabel } from '@roopelle/shared/bd-areas';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Field } from './form';

const pick = (e: React.ChangeEvent<unknown>) => (e.target as HTMLSelectElement).value;

function useLocations() {
  const [tree, setTree] = useState<LocationDivisionDTO[] | null>(null); const [failed, setFailed] = useState(false);
  useEffect(() => { api<LocationDivisionDTO[]>('/locations').then(setTree, () => setFailed(true)); }, []);
  return { tree, failed };
}
const LoadFailed = () => <p role="alert" className="text-brand sm:col-span-2">We couldn’t load the list of districts. Please reload the page.</p>;

/**
 * Division, then District, then a Police station. Only active (listed) stations are offered. A district alone is priced by the fallback Zone (fine for a
 * saved address). The parent owns the choice.
 */
export function LocationPicker({ prefix = '', district, policeStationId, onChange }: { prefix?: string; district: string; policeStationId: string; onChange: (v: { district: string; policeStationId: string }) => void }) {
  const { tree, failed } = useLocations(); const [picked, setPicked] = useState('');
  const division = tree?.find((d) => d.id === (picked || tree.find((x) => x.districts.some((y) => y.name === district))?.id));
  const stations = division?.districts.find((d) => d.name === district)?.stations ?? [];
  if (failed) return <LoadFailed />;
  return <>
    <Field name="division" label="Division" mark as="select" disabled={!tree} value={division?.id ?? ''} onChange={(e) => { setPicked(pick(e)); if (district) onChange({ district: '', policeStationId: '' }); }}><option value="" disabled>{tree ? 'Select division' : 'Loading…'}</option>{tree?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Field>
    <Field prefix={prefix} name="district" label="District" mark as="select" disabled={!division} value={district} onChange={(e) => onChange({ district: pick(e), policeStationId: '' })}><option value="" disabled>{division ? 'Select district' : 'Select a division first'}</option>{division?.districts.map((d) => <option key={d.id}>{d.name}</option>)}</Field>
    <Field prefix={prefix} name="policeStationId" label="Police station" optional as="select" disabled={!district} value={policeStationId} onChange={(e) => onChange({ district, policeStationId: pick(e) })}><option value="">{district ? 'Select Police station' : 'Select a district first'}</option>{stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Field>
  </>;
}

/**
 * District, then Area, for checkout. Each area belongs to a Police station, which decides the delivery charge, so `onChange` gives the station with it.
 * The cart remembers only the station: until an area is picked here, `saved` (the area of a saved address) or the station's first area is shown.
 */
export function AreaPicker({ prefix = '', district, policeStationId, saved, onChange }: { prefix?: string; district: string; policeStationId: string; saved?: string; onChange: (v: { district: string; policeStationId: string }) => void }) {
  const { tree, failed } = useLocations(); const [picked, setPicked] = useState('');
  const districts = (tree ?? []).flatMap((d) => d.districts).sort((a, b) => districtLabel(a.name).localeCompare(districtLabel(b.name)));
  const areas = areaOptions(district, districts.find((d) => d.name === district)?.stations ?? []);
  const here = areas.filter((a) => a.policeStationId === policeStationId); const area = (here.find((a) => a.name === picked) ?? here.find((a) => a.name === saved) ?? here[0])?.name ?? '';
  if (failed) return <LoadFailed />;
  return <>
    <Field prefix={prefix} name="district" label="District" mark as="select" disabled={!tree} value={tree ? district : ''} onChange={(e) => { setPicked(''); onChange({ district: pick(e), policeStationId: '' }); }}><option value="" disabled>{tree ? 'Select district' : 'Loading…'}</option>{districts.map((d) => <option key={d.id} value={d.name}>{districtLabel(d.name)}</option>)}</Field>
    <Field prefix={prefix} name="area" label="Area" mark as="select" disabled={!tree || !district} value={area} onChange={(e) => { const a = areas.find((x) => x.name === pick(e)); if (a) { setPicked(a.name); onChange({ district, policeStationId: a.policeStationId }); } }}><option value="" disabled>{district ? 'Select area' : 'Select a district first'}</option>{areas.map((a) => <option key={a.name}>{a.name}</option>)}</Field>
  </>;
}
