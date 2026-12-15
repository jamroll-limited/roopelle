'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { useState } from 'react';
import { api } from '@/lib/client';
import { useAdmin } from './shell';
import { A, Badge, State, useData } from './ui';

interface Setup { mode: 'fake' | 'sandbox' | 'production' | 'custom'; missingConfig: string[]; storeId: number | null; webhookConfigured: boolean; webhookUrl: string }
const LINKS = [
  ['Delivery partners', '/delivery-partners', P.PARTNER_MANAGE],
  ['Map Police stations', '/locations', P.LOCATION_MANAGE],
  ['Booking queue', '/pathao', P.HANDOVER_MANAGE],
  ['Pathao payouts', '/pathao-payouts', P.LEDGER_VIEW],
  ['Unpaid by Pathao', '/pathao-unpaid', P.LEDGER_VIEW],
  ['Pathao shipments', '/reports/pathao', P.REPORT_VIEW],
] as const;

function Account({ setup }: { setup: Setup }) {
  const [result, setResult] = useState<{ storeName: string } | { error: string } | 'checking' | null>(null);
  const check = async () => {
    setResult('checking');
    try { setResult(await api<{ storeName: string }>('/admin/pathao/check', 'POST')); }
    catch (e) { setResult({ error: (e as Error).message }); }
  };
  if (setup.mode === 'fake' || setup.missingConfig.length) return <>
    {setup.mode === 'fake' ? <p>Bookings stay on this server. To connect to Pathao, set <code>PATHAO_DRIVER=http</code> on the server.</p> : <p className="font-semibold text-warn">Booking is off.</p>}
    {setup.missingConfig.length > 0 && <p>Set these missing values on the server, then reload this page: <code className="text-sm">{setup.missingConfig.join(', ')}</code>.</p>}
  </>;
  return <>
    <p role="status">{!result ? 'Configured on the server. Account not yet verified.' : result === 'checking' ? 'Checking the account and store…' : 'error' in result ? <span className="text-brand-dark">{result.error}</span> : <b className="text-ok">Verified active store: {result.storeName}</b>}</p>
    <p className="text-sm">This check does not book a parcel.</p>
    <button type="button" className="btn btn-outline mt-2" disabled={result === 'checking'} onClick={check}>{result === 'checking' ? 'Checking…' : 'Check connection'}</button>
  </>;
}

export function PathaoSetup() {
  const { can } = useAdmin(); const allowed = can(P.SETTINGS_EDIT);
  const r = useData<Setup>(allowed ? '/admin/pathao/setup' : null); const d = r.data;
  if (!allowed) return null;
  const links = LINKS.filter(([, , permission]) => can(permission));
  return <section id="pathao" aria-labelledby="pathao-title" className="panel mb-5 grid max-w-5xl scroll-mt-24 gap-4 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="sec-h mb-0" id="pathao-title">Pathao setup</h2>
      {d && <Badge value={d.mode === 'fake' ? 'Test mode' : d.mode} tone={d.mode === 'production' ? 'info' : 'warn'} />}
    </div>
    <State {...r}>{d && <div className="grid gap-4 lg:grid-cols-2">
      <div className="min-w-0 space-y-1">
        <h3 className="font-semibold text-ink">Merchant account{d.storeId !== null && <> · Store ID {d.storeId}</>}</h3>
        {d.mode === 'sandbox' && <p>Sandbox bookings are for testing only.</p>}
        <Account setup={d} />
      </div>
      <div className="min-w-0 space-y-1">
        <h3 className="font-semibold text-ink">Delivery updates</h3>
        {d.webhookConfigured ? <p>Webhook secret set on the server.</p> : <p><b className="text-warn">Webhook secret missing.</b> Set <code className="text-sm">PATHAO_WEBHOOK_SECRET</code> on the server.</p>}
        {d.webhookUrl ? <>
          <p>Pathao callback URL</p>
          <code className="block select-all rounded-lg bg-tint p-2 text-sm text-ink">{d.webhookUrl}</code>
        </> : <p className="font-semibold text-warn">Callback URL unavailable.</p>}
        <p className="text-sm">{d.webhookUrl.startsWith('https://') ? 'Make sure this HTTPS address is public, then register it and the same secret in Pathao.' : <>Set <code>PUBLIC_API_URL</code> to a public HTTPS address, then register the new callback URL and the same secret in Pathao.</>}</p>
      </div>
    </div>}</State>
    {links.length > 0 && <nav aria-label="Pathao tools" className="border-t border-line pt-3 text-sm">
      {(can(P.PARTNER_MANAGE) || can(P.LOCATION_MANAGE)) && <p>Use courier code <code>PATHAO</code> for the delivery partner and assign it to a Police station or Zone. Mapping a Pathao area is optional.</p>}
      <div className="flex flex-wrap gap-x-5 [&>a]:inline-flex [&>a]:min-h-11 [&>a]:items-center">{links.map(([label, href]) => <A key={href} href={href}>{label}</A>)}</div>
    </nav>}
  </section>;
}
