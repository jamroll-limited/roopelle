'use client';
import { PERMISSIONS as P, type Paginated } from '@roopelle/shared';
import { api } from '@/lib/client';
import { useAdmin } from './shell';
import { A, Badge, date, Head, Pager, Pick, State, SyncInput, Table, useData, useListState } from './ui';

interface Sms { id: string; phone: string; purpose: string; campaignId: string | null; orderId: string | null; message: string; result: string; gatewayResult: string | null; error: string | null; createdAt: string }
export function SmsLog() {
  const { can, notify } = useAdmin(); const s = useListState();
  const r = useData<Paginated<Sms>>(can(P.SMS_VIEW) ? `/admin/sms-log?${s.query}` : null);
  if (!can(P.SMS_VIEW)) return <p role="alert">You do not have permission to view the SMS log.</p>;
  return <><Head title="SMS log" /><form role="search" className="filterbar" onSubmit={(e) => { e.preventDefault(); s.set(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>); }}>
    <Pick id="sms-phone" label="Number" on={!!s.q}><SyncInput id="sms-phone" name="q" value={s.q} placeholder="Mobile number" /></Pick>
    <Pick id="sms-purpose" label="Purpose" on={!!s.get('purpose')}><SyncInput id="sms-purpose" name="purpose" value={s.get('purpose')} placeholder="e.g. REGISTRATION" /></Pick>
    <Pick id="sms-result" label="Result" on={!!s.get('result')}><select id="sms-result" name="result" key={s.get('result')} defaultValue={s.get('result')}><option value="">All results</option><option value="SENT">Sent</option><option value="FAILED">Failed</option><option value="SKIPPED">Skipped</option><option value="PENDING">Pending</option></select></Pick>
    <Pick id="sms-from" label="From" on={!!s.get('from')}><SyncInput id="sms-from" name="from" type="date" value={s.get('from')} /></Pick>
    <Pick id="sms-to" label="To" on={!!s.get('to')}><SyncInput id="sms-to" name="to" type="date" value={s.get('to')} /></Pick>
    <button type="submit" className="btn">Filter</button>
  </form>{s.get('campaignId') && <p className="mb-4">Showing the messages of one campaign. <A href={`/sms-campaigns/${s.get('campaignId')}`}>Open the campaign</A> or <A href="/sms-log">show every message</A>.</p>}{s.get('orderId') && <p className="mb-4">Showing the messages of one order. <A href="/sms-log">Show every message</A>.</p>}<State {...r}>{r.data && <><Table heads={['When', 'Number', 'Purpose', 'Message', 'Result', 'Gateway / error', '']} empty="No SMS messages match these filters.">{r.data.items.map((m) => <tr key={m.id}><td className="whitespace-nowrap">{date(m.createdAt)}</td><td>{m.phone}</td><td>{m.campaignId ? <A href={`/sms-campaigns/${m.campaignId}`}>{m.purpose}</A> : m.orderId ? <A href={`/orders/${m.orderId}`}>{m.purpose}</A> : m.purpose}</td><td className="min-w-56 max-w-md break-words">{m.message}</td><td><Badge value={m.result} /></td><td>{m.error ?? m.gatewayResult ?? '—'}</td><td>{m.result === 'FAILED' && m.orderId && <button type="button" className="btn btn-sm btn-outline" onClick={() => api<{ sent: boolean }>(`/admin/sms-log/${m.id}/resend`, 'POST').then((x) => { notify(x.sent ? 'Message sent again' : 'The gateway did not accept the message again'); return r.reload(); }, (e: Error) => notify(e.message))}>Resend<span className="sr-only"> to {m.phone}</span></button>}</td></tr>)}</Table><Pager {...r.data} /></>}</State></>;
}
