'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { AdminMarketingConfigDTO, MarketingTestResultDTO } from '@roopelle/shared';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Badge, State, useData } from './ui';

function Toggle({ name, label, hint, defaultChecked }: { name: string; label: string; hint?: string; defaultChecked: boolean }) {
  return (
    <label className="flex min-h-10 items-start gap-2.5">
      <input type="checkbox" className="check mt-1" name={name} defaultChecked={defaultChecked} />
      <span>
        <b className="text-ink">{label}</b>
        {hint && <span className="block text-sm">{hint}</span>}
      </span>
    </label>
  );
}

export function MarketingSetup() {
  const { can, notify } = useAdmin();
  const allowed = can(P.SETTINGS_EDIT);
  const r = useData<AdminMarketingConfigDTO>(allowed ? '/admin/marketing' : null);
  const d = r.data;
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<MarketingTestResultDTO | null>(null);
  const [testError, setTestError] = useState('');

  if (!allowed) return null;

  const activeBadges: [string, 'ok' | 'info' | 'warn'][] = d
    ? [
        ...(d.gtmEnabled && d.gtmId ? [['GTM', 'ok'] as [string, 'ok']] : []),
        ...(d.ga4Enabled && d.ga4Id ? [['GA4', 'ok'] as [string, 'ok']] : []),
        ...(d.ga4DebugMode ? [['GA4 Debug', 'warn'] as [string, 'warn']] : []),
        ...(d.metaEnabled && d.metaPixelId ? [['Meta Pixel', 'ok'] as [string, 'ok']] : []),
        ...(d.metaCapiEnabled && d.metaPixelId && d.metaAccessTokenSet ? [['Meta CAPI', 'info'] as [string, 'info']] : []),
        ...(d.tiktokEnabled && d.tiktokPixelId ? [['TikTok Pixel', 'ok'] as [string, 'ok']] : []),
        ...(d.tiktokEventsApiEnabled && d.tiktokPixelId && d.tiktokAccessTokenSet ? [['TikTok API', 'info'] as [string, 'info']] : []),
        ...(d.clarityEnabled && d.clarityId ? [['Clarity', 'ok'] as [string, 'ok']] : []),
      ]
    : [];

  const runTest = async (platform: 'meta' | 'tiktok' | 'both') => {
    setTesting(true);
    setTestError('');
    setTestResult(null);
    try {
      const res = await api<MarketingTestResultDTO>('/admin/marketing/test', 'POST', { platform });
      setTestResult(res);
    } catch (e) {
      setTestError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <section id="marketing" aria-labelledby="marketing-title" className="panel mb-5 grid max-w-5xl scroll-mt-24 gap-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 className="sec-h mb-0" id="marketing-title">Marketing &amp; tracking</h2>
        {d && activeBadges.length === 0 && <Badge value="All tracking off" tone="warn" />}
        {activeBadges.map(([name, tone]) => <Badge key={name} value={name} tone={tone} />)}
      </div>
      <p className="text-sm">
        Configure Google Tag Manager (Tag Assistant), GA4 (DebugView), Meta Pixel + Conversions API (Test Events), TikTok Pixel + Events API (Events Manager), and Microsoft Clarity.
        Server-side tokens stay on the backend and are never sent to customer browsers.
      </p>

      <State {...r}>
        {d && (
          <Form
            key={JSON.stringify(d)}
            className="grid gap-5 [&>.btn]:justify-self-start"
            submit="Save marketing settings"
            onSubmit={async (v) => {
              const metaToken = v.clearMetaToken === 'on' ? '' : (v.metaAccessToken?.trim() ? v.metaAccessToken.trim() : undefined);
              const tiktokToken = v.clearTiktokToken === 'on' ? '' : (v.tiktokAccessToken?.trim() ? v.tiktokAccessToken.trim() : undefined);
              await api<AdminMarketingConfigDTO>('/admin/marketing', 'PUT', {
                gtmId: v.gtmId ?? '',
                gtmEnabled: v.gtmEnabled === 'on',
                ga4Id: v.ga4Id ?? '',
                ga4Enabled: v.ga4Enabled === 'on',
                ga4DebugMode: v.ga4DebugMode === 'on',
                metaPixelId: v.metaPixelId ?? '',
                metaEnabled: v.metaEnabled === 'on',
                metaCapiEnabled: v.metaCapiEnabled === 'on',
                ...(metaToken !== undefined ? { metaAccessToken: metaToken } : {}),
                metaTestEventCode: v.metaTestEventCode ?? '',
                tiktokPixelId: v.tiktokPixelId ?? '',
                tiktokEnabled: v.tiktokEnabled === 'on',
                tiktokEventsApiEnabled: v.tiktokEventsApiEnabled === 'on',
                ...(tiktokToken !== undefined ? { tiktokAccessToken: tiktokToken } : {}),
                tiktokTestEventCode: v.tiktokTestEventCode ?? '',
                clarityId: v.clarityId ?? '',
                clarityEnabled: v.clarityEnabled === 'on',
              });
              setTestResult(null);
              notify('Marketing settings saved');
              await r.reload();
            }}
          >
            {/* Google Tag Manager & GA4 */}
            <div className="grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="font-semibold text-ink">Google Tag Manager (Tag Assistant)</h3>
                <Toggle
                  name="gtmEnabled"
                  label="Enable Google Tag Manager"
                  hint="Loads GTM and pushes GA4-standard ecommerce dataLayer events on every page and action."
                  defaultChecked={d.gtmEnabled}
                />
                <Field
                  name="gtmId"
                  label="GTM Container ID"
                  placeholder="GTM-XXXXXXX"
                  optional
                  hint={d.envFallbacks.gtmId ? 'Using GTM_CONTAINER_ID from server .env' : 'Found in GTM Workspace header.'}
                  defaultValue={d.gtmId}
                />
              </div>

              <div className="space-y-3">
                <h3 className="font-semibold text-ink">Google Analytics 4 (GA4 DebugView)</h3>
                <Toggle
                  name="ga4Enabled"
                  label="Enable Direct GA4 (gtag.js)"
                  hint="Turn OFF if you already fire a GA4 tag inside GTM to avoid double counting."
                  defaultChecked={d.ga4Enabled}
                />
                <Field
                  name="ga4Id"
                  label="GA4 Measurement ID"
                  placeholder="G-XXXXXXXXXX"
                  optional
                  hint={d.envFallbacks.ga4Id ? 'Using GA4_MEASUREMENT_ID from server .env' : 'GA4 Admin → Data Streams → Web.'}
                  defaultValue={d.ga4Id}
                />
                <Toggle
                  name="ga4DebugMode"
                  label="Force GA4 DebugView mode"
                  hint="Sends debug_mode=true for all visitors while testing. You can also add ?ga_debug=1 to any storefront URL for your own browser only."
                  defaultChecked={d.ga4DebugMode}
                />
              </div>
            </div>

            {/* Meta Pixel + CAPI */}
            <div className="grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="font-semibold text-ink">Meta Pixel &amp; Conversions API (Test Events)</h3>
                <Toggle
                  name="metaEnabled"
                  label="Enable Meta Browser Pixel (fbq)"
                  hint="Turn OFF if you fire Meta Pixel inside GTM; server CAPI still deduplicates via event_id."
                  defaultChecked={d.metaEnabled}
                />
                <Field
                  name="metaPixelId"
                  label="Meta Pixel / Dataset ID"
                  placeholder="123456789012345"
                  inputMode="numeric"
                  optional
                  hint={d.envFallbacks.metaPixelId ? 'Using META_PIXEL_ID from server .env' : 'Digits only, from Meta Events Manager → Data Sources.'}
                  defaultValue={d.metaPixelId}
                />
                <Toggle
                  name="metaCapiEnabled"
                  label="Enable Server-Side Meta Conversions API (CAPI)"
                  hint="Sends hashed PII + fbp/fbc + event_id from backend for iOS/ad-blocker resilience and deduplication."
                  defaultChecked={d.metaCapiEnabled}
                />
              </div>

              <div className="space-y-3 lg:pt-8">
                <Field
                  name="metaAccessToken"
                  label="Meta CAPI Access Token"
                  type="password"
                  autoComplete="off"
                  optional
                  placeholder={d.metaAccessTokenSet ? `Saved (${d.metaAccessTokenMasked}) — leave blank to keep` : 'Paste Conversions API access token'}
                  hint={d.envFallbacks.metaAccessToken ? 'Currently loaded from META_CAPI_ACCESS_TOKEN in server .env.' : 'Meta Events Manager → Settings → Generate access token.'}
                  defaultValue=""
                />
                {d.metaAccessTokenSet && !d.envFallbacks.metaAccessToken && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" className="check" name="clearMetaToken" />
                    <span>Clear saved Meta access token</span>
                  </label>
                )}
                <Field
                  name="metaTestEventCode"
                  label="Meta Test Event Code (testing only)"
                  placeholder="TEST12345"
                  optional
                  hint="Paste from Meta Events Manager → Test Events. Clear this field before going live in production."
                  defaultValue={d.metaTestEventCode}
                />
              </div>
            </div>

            {/* TikTok Pixel + Events API */}
            <div className="grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="font-semibold text-ink">TikTok Pixel &amp; Events API (Events Manager)</h3>
                <Toggle
                  name="tiktokEnabled"
                  label="Enable TikTok Browser Pixel (ttq)"
                  hint="Loads TikTok Pixel and tracks funnel events with shared event_id."
                  defaultChecked={d.tiktokEnabled}
                />
                <Field
                  name="tiktokPixelId"
                  label="TikTok Pixel ID"
                  placeholder="CXXXXXXXXXXXXXXXXXXX"
                  optional
                  hint={d.envFallbacks.tiktokPixelId ? 'Using TIKTOK_PIXEL_ID from server .env' : 'TikTok Ads Manager → Tools → Events → Web Events.'}
                  defaultValue={d.tiktokPixelId}
                />
                <Toggle
                  name="tiktokEventsApiEnabled"
                  label="Enable Server-Side TikTok Events API"
                  hint="Sends hashed email/phone + ttclid/ttp + event_id directly from backend."
                  defaultChecked={d.tiktokEventsApiEnabled}
                />
              </div>

              <div className="space-y-3 lg:pt-8">
                <Field
                  name="tiktokAccessToken"
                  label="TikTok Events API Access Token"
                  type="password"
                  autoComplete="off"
                  optional
                  placeholder={d.tiktokAccessTokenSet ? `Saved (${d.tiktokAccessTokenMasked}) — leave blank to keep` : 'Paste TikTok Events API access token'}
                  hint={d.envFallbacks.tiktokAccessToken ? 'Currently loaded from TIKTOK_EVENTS_API_ACCESS_TOKEN in server .env.' : 'TikTok Events Manager → Settings → Generate Access Token.'}
                  defaultValue=""
                />
                {d.tiktokAccessTokenSet && !d.envFallbacks.tiktokAccessToken && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" className="check" name="clearTiktokToken" />
                    <span>Clear saved TikTok access token</span>
                  </label>
                )}
                <Field
                  name="tiktokTestEventCode"
                  label="TikTok Test Event Code (testing only)"
                  placeholder="TEST12345"
                  optional
                  hint="Paste from TikTok Events Manager → Test Events. Clear this field before going live."
                  defaultValue={d.tiktokTestEventCode}
                />
              </div>
            </div>

            {/* Microsoft Clarity */}
            <div className="grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="font-semibold text-ink">Microsoft Clarity (Heatmaps &amp; Recordings)</h3>
                <Toggle
                  name="clarityEnabled"
                  label="Enable Microsoft Clarity"
                  hint="Loads Clarity session recordings, heatmaps, and custom checkout/order tags."
                  defaultChecked={d.clarityEnabled}
                />
              </div>
              <div className="lg:pt-8">
                <Field
                  name="clarityId"
                  label="Clarity Project ID"
                  placeholder="e.g. n8x9y0z1ab"
                  optional
                  hint={d.envFallbacks.clarityId ? 'Using CLARITY_PROJECT_ID from server .env' : 'Microsoft Clarity → Settings → Overview → Project ID.'}
                  defaultValue={d.clarityId}
                />
              </div>
            </div>
          </Form>
        )}
      </State>

      {/* Live Server-Side Test Buttons */}
      {d && (
        <div className="space-y-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium text-ink">Verify server-side APIs (saves first):</span>
            <button type="button" className="btn btn-outline btn-sm" disabled={testing} onClick={() => runTest('meta')}>
              {testing ? 'Sending…' : 'Send Meta CAPI test event'}
            </button>
            <button type="button" className="btn btn-outline btn-sm" disabled={testing} onClick={() => runTest('tiktok')}>
              {testing ? 'Sending…' : 'Send TikTok API test event'}
            </button>
            <button type="button" className="btn btn-soft btn-sm" disabled={testing} onClick={() => runTest('both')}>
              {testing ? 'Sending…' : 'Test both'}
            </button>
          </div>
          {testError && <p role="alert" className="text-sm text-brand-dark">{testError}</p>}
          {testResult && (
            <div role="status" className="grid gap-2 rounded-lg bg-tint p-3 text-sm">
              {testResult.meta && (
                <p>
                  <b className={testResult.meta.ok ? 'text-ok' : 'text-brand-dark'}>Meta CAPI:</b> {testResult.meta.message}{' '}
                  <code className="text-xs">event_id={testResult.meta.eventId}</code>
                </p>
              )}
              {testResult.tiktok && (
                <p>
                  <b className={testResult.tiktok.ok ? 'text-ok' : 'text-brand-dark'}>TikTok Events API:</b> {testResult.tiktok.message}{' '}
                  <code className="text-xs">event_id={testResult.tiktok.eventId}</code>
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
