'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { EmployeeDTO, Paginated } from '@roopelle/shared';
import { useAdmin } from './shell';
import { A, Badge, date, day, Head, Pager, State, Table, useData, useListState } from './ui';
interface Login { id: string; email: string; success: boolean; reason: string | null; ip: string | null; userAgent: string | null; createdAt: string }
interface Action { id: string; action: string; entityType: string; entityId: string | null; ip: string | null; createdAt: string }
export function Employee({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.EMPLOYEE_MANAGE); const audit = can(P.AUDIT_VIEW); const s = useListState();
  const employee = useData<EmployeeDTO>(allowed ? `/admin/staff/${id}` : null);
  const logins = useData<Paginated<Login>>(allowed ? `/admin/staff/${id}/login-history?${s.query}` : null);
  const actions = useData<Paginated<Action>>(allowed && audit ? `/admin/staff/${id}/audit?${s.query}` : null);
  if (!allowed) return <><Head title="Employee" /><p className="panel">You do not have permission to view Employees.</p></>;
  return <><Head title={employee.data?.name ?? 'Employee'}><A href="/staff">All Employees</A></Head><State {...employee}>{employee.data && <div className="panel mb-6 break-words">
    <p>{employee.data.email} · {employee.data.roles.map((r) => r.role.name).join(', ')} · <Badge value={employee.data.status} /></p>
    <dl className="mt-3 flex flex-wrap gap-x-10 gap-y-2"><div><dt className="text-sm">Contact phone</dt><dd className="text-ink">{employee.data.phone ?? '—'}</dd></div><div><dt className="text-sm">Joining date</dt><dd className="text-ink">{day(employee.data.joiningDate)}</dd></div></dl>
  </div>}</State>
    <h2 className="mb-3 text-lg">Login history</h2><State {...logins}>{logins.data && <><Table heads={['When', 'Email tried', 'Result', 'Reason', 'IP address', 'Browser']} empty="No sign-in attempts recorded.">{logins.data.items.map((l) => <tr key={l.id}><td className="whitespace-nowrap">{date(l.createdAt)}</td><td>{l.email}</td><td><Badge value={l.success ? 'SUCCESS' : 'FAILED'} /></td><td>{l.reason ?? '—'}</td><td>{l.ip ?? '—'}</td><td className="max-w-sm break-words">{l.userAgent ?? '—'}</td></tr>)}</Table><Pager {...logins.data} /></>}</State>
    {audit && <section className="mt-6"><h2 className="mb-3 text-lg">Employee actions</h2><State {...actions}>{actions.data && <><Table heads={['When', 'Action', 'Record', 'IP address']} empty="No actions recorded.">{actions.data.items.map((a) => <tr key={a.id}><td className="whitespace-nowrap">{date(a.createdAt)}</td><td>{a.action}</td><td>{a.entityType} <code>{a.entityId}</code></td><td>{a.ip ?? '—'}</td></tr>)}</Table><Pager {...actions.data} /></>}</State></section>}
  </>;
}
