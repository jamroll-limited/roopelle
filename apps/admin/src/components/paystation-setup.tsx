'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import { useState } from 'react';
import { api } from '@/lib/client';
import { useAdmin } from './shell';
import { A, Badge, State, useData } from './ui';

interface Setup {
  configured: boolean;
  mode: 'sandbox' | 'production';
  merchantId: string | null;
  missingConfig: string[];
  returnUrl: string;
  ipnUrl: string;
  awaitingCount: number;
  gatewayWallet: { id: string; name: string; provider: string | null; balance: string } | null;
}

export function PayStationSetup() {
  const { can, notify, reloadOverview, reloadStages } = useAdmin();
  const allowed = can(P.SETTINGS_EDIT);
  const r = useData<Setup>(allowed ? '/admin/payments/paystation/setup' : null);
  const d = r.data;
  const [checkState, setCheckState] = useState<{ message: string } | { error: string } | 'checking' | null>(null);
  const [syncing, setSyncing] = useState(false);

  if (!allowed) return null;

  const check = async () => {
    setCheckState('checking');
    try { setCheckState(await api<{ message: string }>('/admin/payments/paystation/check', 'POST')); }
    catch (e) { setCheckState({ error: (e as Error).message }); }
  };

  const syncAll = async () => {
    setSyncing(true);
    try {
      const res = await api<{ checked: number; confirmed: number; failed: number }>('/admin/payments/paystation/sync', 'POST');
      notify(res.checked ? `Checked ${res.checked} PayStation ${res.checked === 1 ? 'payment' : 'payments'}: ${res.confirmed} confirmed${res.failed ? `, ${res.failed} could not be reached` : ''}.` : 'No open PayStation payments to sync.');
      await r.reload();
      reloadOverview();
      reloadStages();
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setSyncing(false);
    }
  };

  return <section id="paystation" aria-labelledby="paystation-title" className="panel mb-5 grid max-w-5xl scroll-mt-24 gap-4 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="sec-h mb-0" id="paystation-title">PayStation setup</h2>
      {d && <Badge value={!d.configured ? 'Not configured' : d.mode === 'production' ? 'Live' : 'Sandbox'} tone={!d.configured ? 'bad' : d.mode === 'production' ? 'ok' : 'warn'} />}
    </div>
    <State {...r}>{d && <div className="grid gap-4 lg:grid-cols-2">
      <div className="min-w-0 space-y-2">
        <h3 className="font-semibold text-ink">Merchant account{d.merchantId && <> · {d.merchantId}</>}</h3>
        {!d.configured ? <>
          <p className="font-semibold text-warn">PayStation is off at checkout.</p>
          <p>Set these missing values on the server, then reload this page: <code className="text-sm">{d.missingConfig.join(', ')}</code>.</p>
        </> : <>
          <p role="status">
            {!checkState ? `Configured in ${d.mode === 'production' ? 'live' : 'sandbox'} mode. Shown at checkout.`
              : checkState === 'checking' ? 'Checking PayStation API…'
                : 'error' in checkState ? <span className="text-brand-dark">{checkState.error}</span>
                  : <b className="text-ok">{checkState.message}</b>}
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" className="btn btn-outline btn-sm" disabled={checkState === 'checking'} onClick={check}>{checkState === 'checking' ? 'Checking…' : 'Check connection'}</button>
            <button type="button" className="btn btn-outline btn-sm" disabled={syncing} onClick={syncAll}>{syncing ? 'Syncing…' : `Sync open payments${d.awaitingCount ? ` (${d.awaitingCount})` : ''}`}</button>
          </div>
        </>}
        <div className="border-t border-line pt-3 text-sm">
          <p className="font-semibold text-ink">Accounts wallet sync</p>
          {d.gatewayWallet ? <p>Confirmed PayStation payments post automatically to <A href={`/accounts/wallets/${d.gatewayWallet.id}`}>{d.gatewayWallet.name}</A> ({formatBDT(d.gatewayWallet.balance)}).</p>
            : <p className="text-warn">No active Payment gateway wallet yet. Confirmed PayStation payments will wait under <A href="/accounts/unplaced">Not in any wallet</A> until you add a Payment gateway wallet on <A href="/accounts/wallets">Wallets</A>.</p>}
        </div>
      </div>
      <div className="min-w-0 space-y-2">
        <h3 className="font-semibold text-ink">Callback &amp; IPN URLs</h3>
        <div>
          <p className="text-sm">Customer return URL (sent automatically at checkout)</p>
          <code className="mt-1 block select-all rounded-lg bg-tint p-2 text-sm text-ink">{d.returnUrl}</code>
        </div>
        <div>
          <p className="text-sm">Merchant IPN URL (register with PayStation)</p>
          <code className="mt-1 block select-all rounded-lg bg-tint p-2 text-sm text-ink">{d.ipnUrl}</code>
        </div>
        <p className="text-sm">{d.ipnUrl.startsWith('https://') ? 'Ask PayStation to set this IPN URL on your merchant account. Open payments are also checked every 5 minutes automatically.' : <>Set <code>PUBLIC_API_URL</code> to your public HTTPS address in production so PayStation can deliver return callbacks and IPNs.</>}</p>
      </div>
    </div>}</State>
    <nav aria-label="PayStation links" className="flex flex-wrap gap-x-5 border-t border-line pt-3 text-sm [&>a]:inline-flex [&>a]:min-h-11 [&>a]:items-center">
      {can(P.ORDER_VIEW) && <A href="/orders?method=paystation">PayStation orders</A>}
      {can(P.ORDER_VIEW) && <A href="/orders?awaiting=1">Awaiting payment{d?.awaitingCount ? ` (${d.awaitingCount})` : ''}</A>}
      {can(P.ACCOUNT_VIEW) && <A href="/accounts/wallets">Gateway wallets</A>}
      {can(P.ACCOUNT_VIEW) && <A href="/accounts/unplaced">Not in any wallet</A>}
    </nav>
  </section>;
}
