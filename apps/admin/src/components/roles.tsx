'use client';
import { ALL_PERMISSIONS, PERMISSIONS as P, type Permission } from '@roopelle/shared/enums';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Dialog, Head, label, State, useData } from './ui';

interface Role { id: string; name: string; description: string | null; permissions: { permission: { key: string } }[] }
const modules = [...new Set(ALL_PERMISSIONS.map((p) => p.split('.')[0]))];
export function Roles() {
  const { can, notify } = useAdmin(); const allowed = can(P.EMPLOYEE_MANAGE);
  const r = useData<Role[]>(allowed ? '/admin/roles' : null); const [create, setCreate] = useState(false); const [busy, setBusy] = useState<string | null>(null);
  const toggle = async (role: Role, key: Permission, checked: boolean) => {
    setBusy(role.id);
    const permissions = role.permissions.map((p) => p.permission.key).filter((p) => p !== key);
    if (checked) permissions.push(key);
    try { await api(`/admin/roles/${role.id}/permissions`, 'PUT', { permissions }); await r.reload(); notify('Role permissions saved'); }
    catch (e) { notify((e as Error).message); } finally { setBusy(null); }
  };
  if (!allowed) return <><Head title="Roles" /><p className="panel">You do not have permission to manage Roles.</p></>;
  return <><Head title="Roles">{allowed && <button type="button" className="btn" onClick={() => setCreate(true)}>Create Role</button>}</Head>
    <p className="mb-4">Tick Permissions to save immediately. Changes apply on the Employee’s next request. Admin always holds every Permission.</p>
    <State {...r}>{r.data && <div role="region" aria-label="Role permission matrix, scrollable" tabIndex={0} className="max-w-full overflow-x-auto rounded-2xl bg-white"><table className="tbl"><thead><tr><th scope="col" className="sticky left-0 z-10 bg-white">Module / Permission</th>{r.data.map((role) => <th scope="col" key={role.id} title={role.description ?? undefined}>{label(role.name)}</th>)}</tr></thead>{modules.map((module) => <tbody key={module}><tr><th scope="rowgroup" colSpan={r.data!.length + 1} className="bg-tint text-left text-xs font-semibold uppercase tracking-wider text-body">{label(module)}</th></tr>{ALL_PERMISSIONS.filter((key) => key.startsWith(`${module}.`)).map((key) => <tr key={key}><th scope="row" title={key} className="sticky left-0 bg-white text-left font-normal"><span className="block text-ink">{label(key.split('.').slice(1).join(' '))}</span><code className="block text-xs text-body">{key}</code></th>{r.data!.map((role) => <td key={role.id}><label className="flex min-h-11 min-w-11 items-center justify-center"><input type="checkbox" className="check" aria-label={`${label(role.name)}: ${key}`} checked={role.name === 'ADMIN' || role.permissions.some((p) => p.permission.key === key)} disabled={!allowed || role.name === 'ADMIN' || busy !== null} onChange={(e) => toggle(role, key, e.target.checked)} /></label></td>)}</tr>)}</tbody>)}</table></div>}</State>
    <Dialog open={allowed && create} onClose={() => setCreate(false)} title="Create Role"><Form submit="Create Role" onSubmit={async (v) => { await api('/admin/roles', 'POST', { name: v.name, description: v.description, permissions: [] }); setCreate(false); await r.reload(); notify('Role created. Tick its Permissions in the matrix.'); }}><Field name="name" label="Role name" pattern="[A-Z][A-Z0-9_]*" minLength={2} maxLength={80} hint="Uppercase letters, numbers and underscores, for example SHOP_ASSISTANT." /><Field name="description" label="Description" optional maxLength={500} /></Form></Dialog>
  </>;
}
