'use client';
import type { LocationDivisionDTO } from '@roopelle/shared';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Field } from './form';

const pick = (e: React.ChangeEvent<unknown>) => (e.target as HTMLSelectElement).value;

/**
 * Division, then District, then a Police station. Only active (listed) stations are offered. A district alone is priced by the fallback Zone (fine for a
 * cart estimate or a saved address); with `requireStation` (checkout) the station must be chosen, because its own Zone or charge is the delivery charge.
 * The parent owns the choice, so it can send it to the cart or keep it for a saved address.
 */
export function LocationPicker({ prefix = '', district, policeStationId, onChange, requireStation = false }: { prefix?: string; district: string; policeStationId: string; onChange: (v: { district: string; policeStationId: string }) => void; requireStation?: boolean }) {
  const [tree, setTree] = useState<LocationDivisionDTO[] | null>(null); const [failed, setFailed] = useState(false); const [picked, setPicked] = useState('');
  useEffect(() => { api<LocationDivisionDTO[]>('/locations').then(setTree, () => setFailed(true)); }, []);
  const division = tree?.find((d) => d.id === (picked || tree.find((x) => x.districts.some((y) => y.name === district))?.id));
  const stations = division?.districts.find((d) => d.name === district)?.stations ?? [];
  if (failed) return <p role="alert" className="text-brand sm:col-span-2">We couldn’t load the list of districts. Please reload the page.</p>;
  return <>
    <Field name="division" label="Division" mark as="select" disabled={!tree} value={division?.id ?? ''} onChange={(e) => { setPicked(pick(e)); if (district) onChange({ district: '', policeStationId: '' }); }}><option value="" disabled>{tree ? 'Select division' : 'Loading…'}</option>{tree?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Field>
    <Field prefix={prefix} name="district" label="District" mark as="select" disabled={!division} value={district} onChange={(e) => onChange({ district: pick(e), policeStationId: '' })}><option value="" disabled>{division ? 'Select district' : 'Select a division first'}</option>{division?.districts.map((d) => <option key={d.id}>{d.name}</option>)}</Field>
    <Field prefix={prefix} name="policeStationId" label="Police station" optional={!requireStation} mark={requireStation} as="select" disabled={!district} value={policeStationId} onChange={(e) => onChange({ district, policeStationId: pick(e) })}><option value="">{district ? 'Select Police station' : 'Select a district first'}</option>{stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Field>
  </>;
}
