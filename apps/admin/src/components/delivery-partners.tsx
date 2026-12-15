'use client';
import { PERMISSIONS as P, type PartnerKind } from '@roopelle/shared/enums';
import type { DeliveryPartnerDTO } from '@roopelle/shared';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Act, Badge, Dialog, Head, State, Table, useData } from './ui';

interface EmployeeOption { id: string; name: string; email: string }

export function DeliveryPartners() {
  const { can, notify } = useAdmin(); const allowed = can(P.PARTNER_MANAGE);
  const r = useData<DeliveryPartnerDTO[]>(allowed ? '/admin/delivery-partners' : null); const employees = useData<EmployeeOption[]>(allowed ? '/admin/delivery-partners/employees' : null);
  const [edit, setEdit] = useState<DeliveryPartnerDTO | 'new' | null>(null); const [kind, setKind] = useState<PartnerKind>('IN_HOUSE'); const cur = edit && edit !== 'new' ? edit : null;
  if (!allowed) return <><Head title="Delivery partners" /><p role="alert" className="panel">You do not have permission to manage Delivery partners.</p></>;
  const saved = async (m: string) => { setEdit(null); notify(m); await Promise.all([r.reload(), employees.reload()]); };
  return <><Head title="Delivery partners"><button type="button" className="btn" onClick={() => { setKind('IN_HOUSE'); setEdit('new'); }}>Add Delivery partner</button></Head>
    <p className="mb-4">In-house Delivery men are Employees with the Delivery man Role. Couriers such as Pathao are outside companies. Set each Zone's default partner, and any Police station override, under Locations.</p>
    <State {...r}>{r.data && <Table heads={['Delivery partner', 'Type', 'Employee', 'Phone', 'Courier code', 'Default for', 'Status', '']} empty="There are no Delivery partners yet.">{r.data.map((p) => <tr key={p.id}>
      <td>{p.name}</td><td>{p.kind === 'COURIER' ? 'Courier' : 'In-house'}</td>
      <td>{p.employee ? <span>{p.employee.name}<span className="block text-sm">{p.employee.email}{p.employee.status !== 'ACTIVE' && ' · not active'}</span></span> : '—'}</td>
      <td>{p.phone ?? '—'}</td><td>{p.courierCode ?? '—'}</td><td>{p.zones} Zones, {p.stations} Police stations</td>
      <td><Badge value={p.isActive ? 'ACTIVE' : 'DISABLED'} /></td>
      <td><span className="acts"><Act aria-label={`Edit ${p.name}`} onClick={() => setEdit(p)}>Edit</Act></span></td></tr>)}</Table>}</State>
    <Dialog open={!!edit} onClose={() => setEdit(null)} title={cur ? `Edit ${cur.name}` : 'Add Delivery partner'}><Form submit="Save Delivery partner" onSubmit={async (v) => {
      if (cur) await api(`/admin/delivery-partners/${cur.id}`, 'PUT', { name: v.name, phone: v.phone ?? null, courierCode: v.courierCode ?? null, isActive: v.isActive === 'on' });
      else await api('/admin/delivery-partners', 'POST', { kind, name: v.name, phone: v.phone ?? null, employeeId: kind === 'IN_HOUSE' ? v.employeeId : null, courierCode: kind === 'COURIER' ? v.courierCode ?? null : null, isActive: v.isActive === 'on' });
      await saved('Delivery partner saved'); }}>
      {!cur && <Field name="kind" label="Type" as="select" value={kind} onChange={(e) => setKind(e.target.value as PartnerKind)}><option value="IN_HOUSE">In-house Delivery man</option><option value="COURIER">Courier</option></Field>}
      {!cur && kind === 'IN_HOUSE' && <Field name="employeeId" label="Employee" as="select" defaultValue="" hint={employees.data?.length === 0 ? 'No active Employee with the Delivery man Role is free. Create the Employee under Employees first.' : 'Only active Employees with the Delivery man Role who are not a Delivery partner yet.'}><option value="" disabled>Choose an Employee</option>{employees.data?.map((e) => <option key={e.id} value={e.id}>{e.name}, {e.email}</option>)}</Field>}
      <Field name="name" label="Name" defaultValue={cur?.name} /><Field name="phone" label="Phone" type="tel" optional defaultValue={cur?.phone ?? ''} />
      {(cur ? cur.kind === 'COURIER' : kind === 'COURIER') && <>
        <Field name="courierCode" label="Courier code" list="courier-codes" maxLength={30} optional defaultValue={cur?.courierCode ?? ''} hint="Choose PATHAO for Pathao booking, or enter another code using letters, numbers, _ or -." />
        <datalist id="courier-codes"><option value="PATHAO">Pathao</option></datalist>
      </>}
      <label className="flex min-h-10 items-center gap-2"><input type="checkbox" className="check" name="isActive" defaultChecked={cur?.isActive ?? true} />Can receive new deliveries. Turning this off keeps past records.</label>
    </Form></Dialog></>;
}
