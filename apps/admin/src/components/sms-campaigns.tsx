'use client';
import { PERMISSIONS as P, smsParts, type LocationDivisionDTO, type Paginated, type SmsCampaignFilter } from '@roopelle/shared';
import { CUSTOMER_TAGS } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Badge, date, Dialog, Head, label, Pager, State, Table, useData, useListState } from './ui';

interface Campaign { id: string; message: string; filter: SmsCampaignFilter; status: string; totalCount: number; sentCount: number; failedCount: number; skippedCount: number; parts: number; pricePerPart: string; cost: string; createdAt: string; finishedAt: string | null; createdBy?: { id: string; name: string } }
interface Preview { count: number; optedOut: number; recipients: number; encoding: string; length: number; parts: number; pricePerPart: string; estimatedCost: string }
interface Msg { id: string; phone: string; result: string; gatewayResult: string | null; error: string | null; createdAt: string }
type Body = { message: string; filter: SmsCampaignFilter };

const FILTER_KEYS = ['tag', 'divisionId', 'districtId', 'policeStationId', 'lastOrderFrom', 'lastOrderTo'] as const;
const denied = <p role="alert" className="panel">You do not have permission to run SMS campaigns.</p>;
const plural = (n: number, one: string) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : 's'}`;

export function SmsCampaigns() {
  const { can } = useAdmin(); const s = useListState(); const allowed = can(P.SMS_CAMPAIGN);
  const r = useData<Paginated<Campaign>>(allowed ? `/admin/sms-campaigns?${s.query}` : null);
  if (!allowed) return <><Head title="SMS campaigns" />{denied}</>;
  return <><Head title="SMS campaigns"><Link href="/sms-campaigns/new" className="btn">New campaign</Link></Head>
    <State {...r}>{r.data && <><Table heads={['Sent on', 'Message', 'Status', 'Customers', 'Sent', 'Failed', 'Skipped', 'Cost', 'By']} empty="No campaigns yet. Write the first one with New campaign.">{r.data.items.map((c) => <tr key={c.id}>
      <td className="whitespace-nowrap">{date(c.createdAt)}</td><td className="min-w-56 max-w-sm"><span className="line-clamp-2 break-words"><A href={`/sms-campaigns/${c.id}`}>{c.message}</A></span></td><td><Badge value={c.status} /></td>
      <td>{c.totalCount}</td><td>{c.sentCount}</td><td>{c.failedCount}</td><td>{c.skippedCount}</td><td className="whitespace-nowrap">{formatBDT(c.cost)}</td><td>{c.createdBy?.name ?? '—'}</td></tr>)}</Table><Pager {...r.data} /></>}</State></>;
}

export function NewSmsCampaign() {
  const { can, notify } = useAdmin(); const router = useRouter(); const allowed = can(P.SMS_CAMPAIGN); const tree = useData<LocationDivisionDTO[]>(allowed ? '/locations' : null);
  const [message, setMessage] = useState(''); const [divisionId, setDivisionId] = useState(''); const [districtId, setDistrictId] = useState(''); const [stationId, setStationId] = useState('');
  const [ask, setAsk] = useState<{ body: Body; preview: Preview } | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  if (!allowed) return <><Head title="New SMS campaign" />{denied}</>;
  const districts = tree.data?.find((d) => d.id === divisionId)?.districts ?? []; const stations = districts.find((d) => d.id === districtId)?.stations ?? [];
  const p = smsParts(message);
  const send = async () => {
    if (!ask) return; setBusy(true); setError('');
    try { const c = await api<{ id: string }>('/admin/sms-campaigns', 'POST', ask.body); notify('Campaign started'); router.push(`/sms-campaigns/${c.id}`); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <><Head title="New SMS campaign"><Link href="/sms-campaigns" className="btn btn-outline">All campaigns</Link></Head>
    <div className="panel max-w-2xl"><State {...tree}><Form submit="Preview recipients" onSubmit={async (v) => {
      const filter = Object.fromEntries(FILTER_KEYS.filter((k) => v[k]).map((k) => [k, v[k]])) as SmsCampaignFilter; const body: Body = { message: v.message, filter };
      setError(''); setAsk({ body, preview: await api<Preview>('/admin/sms-campaigns/preview', 'POST', body) });
    }}>
      <Field name="message" label="Message" as="textarea" maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} hint={message ? `${plural(p.length, 'character')}, ${label(p.encoding)} text: ${plural(p.parts, 'SMS part')} per Customer (${p.perPart} characters each).` : 'Plain English or Bangla. Bangla and emoji use the shorter Unicode parts.'} />
      <h2 className="text-lg">Who receives it</h2><p>Leave everything empty to message every Customer. Customers who turned SMS campaigns off are always skipped.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="tag" label="Customer tag" as="select" optional defaultValue=""><option value="">Any tag</option>{CUSTOMER_TAGS.map((t) => <option key={t} value={t}>{label(t)}</option>)}</Field>
        <Field name="divisionId" label="Division" as="select" optional value={divisionId} onChange={(e) => { setDivisionId(e.target.value); setDistrictId(''); setStationId(''); }}><option value="">Any division</option>{(tree.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Field>
        <Field name="districtId" label="District" as="select" optional value={districtId} disabled={!divisionId} onChange={(e) => { setDistrictId(e.target.value); setStationId(''); }}><option value="">Any district</option>{districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Field>
        <Field name="policeStationId" label="Police station" as="select" optional value={stationId} disabled={!districtId} onChange={(e) => setStationId(e.target.value)}><option value="">Any Police station</option>{stations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Field>
        <Field name="lastOrderFrom" label="Last order from" type="date" optional /><Field name="lastOrderTo" label="Last order to" type="date" optional />
      </div>
    </Form></State></div>
    <Dialog open={!!ask} onClose={() => { setAsk(null); setBusy(false); }} title="Send this campaign?">{ask && <div className="grid gap-4 p-5">
      <p className="whitespace-pre-wrap break-words rounded-xl bg-soft p-3 text-ink">{ask.body.message}</p>
      <dl className="grid grid-cols-2 gap-3">{([['Customers matched', ask.preview.count.toLocaleString('en')], ['Skipped, SMS turned off', ask.preview.optedOut.toLocaleString('en')], ['Will receive it', ask.preview.recipients.toLocaleString('en')], ['SMS parts each', `${ask.preview.parts} (${label(ask.preview.encoding)})`], ['Price per part', formatBDT(ask.preview.pricePerPart)], ['Estimated cost', formatBDT(ask.preview.estimatedCost)]] as [string, string][]).map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="text-lg font-semibold text-ink">{v}</dd></div>)}</dl>
      {Number(ask.preview.pricePerPart) === 0 && <p>No price per SMS part is set, so the cost shows as zero. Set it in Store settings.</p>}
      {ask.preview.recipients === 0 && <p role="alert">Nobody would receive this message. Change the filter first.</p>}
      {error && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-ink">{error}</p>}
      <div className="flex flex-wrap gap-3"><button type="button" className="btn" disabled={busy || ask.preview.recipients === 0} onClick={send}>{busy ? 'Sending…' : `Send to ${plural(ask.preview.recipients, 'Customer')}`}</button><button type="button" className="btn btn-outline" disabled={busy} onClick={() => setAsk(null)}>Cancel</button></div></div>}</Dialog></>;
}

export function SmsCampaign({ id }: { id: string }) {
  const { can } = useAdmin(); const s = useListState(); const allowed = can(P.SMS_CAMPAIGN);
  const r = useData<Campaign>(allowed ? `/admin/sms-campaigns/${id}` : null); const m = useData<Paginated<Msg>>(allowed ? `/admin/sms-campaigns/${id}/messages?${s.query}` : null); const tree = useData<LocationDivisionDTO[]>(allowed ? '/locations' : null);
  const c = r.data; const sending = c?.status === 'SENDING'; const { reload: reloadCampaign } = r; const { reload: reloadMessages } = m;
  // Counts and rows move while the chunks send; stop asking once it is over.
  useEffect(() => { if (!sending) return; const t = setInterval(() => { void reloadCampaign(); void reloadMessages(); }, 3000); return () => clearInterval(t); }, [sending, reloadCampaign, reloadMessages]);
  if (!allowed) return <><Head title="SMS campaign" />{denied}</>;
  const names = new Map<string, string>((tree.data ?? []).flatMap((d) => [[d.id, d.name], ...d.districts.flatMap((x): [string, string][] => [[x.id, x.name], ...x.stations.map((y): [string, string] => [y.id, y.name])])]));
  const f = c?.filter ?? {}; const who = [f.tag && `Tag ${label(f.tag)}`, f.divisionId && `Division ${names.get(f.divisionId) ?? '…'}`, f.districtId && `District ${names.get(f.districtId) ?? '…'}`, f.policeStationId && `Police station ${names.get(f.policeStationId) ?? '…'}`, f.lastOrderFrom && `Last order from ${f.lastOrderFrom}`, f.lastOrderTo && `Last order to ${f.lastOrderTo}`].filter(Boolean).join(', ') || 'Every Customer';
  const stats: [string, React.ReactNode][] = c ? [['Status', <Badge key="s" value={c.status} />], ['Customers matched', c.totalCount], ['Sent', c.sentCount], ['Failed', c.failedCount], ['Skipped, SMS turned off', c.skippedCount], ...(sending ? [['Waiting', Math.max(0, c.totalCount - c.sentCount - c.failedCount - c.skippedCount)] as [string, number]] : []), ['SMS parts each', c.parts], ['Price per part', formatBDT(c.pricePerPart)], ['Cost so far', formatBDT(c.cost)]] : [];
  return <State {...r}>{c && <><Head title="SMS campaign"><Link href="/sms-campaigns" className="btn btn-outline">All campaigns</Link>{can(P.SMS_VIEW) && <Link href={`/sms-log?campaignId=${c.id}`} className="btn btn-outline">Open in SMS log</Link>}</Head>
    <p className="mb-2">Sent {date(c.createdAt)}{c.createdBy && ` by ${c.createdBy.name}`}{c.finishedAt && `, finished ${date(c.finishedAt)}`}. To: {who}.</p>
    <p className="panel mb-4 max-w-2xl whitespace-pre-wrap break-words text-ink">{c.message}</p>
    <dl className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{stats.map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="text-lg font-semibold text-ink">{v}</dd></div>)}</dl>
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3"><h2 className="sec-h mb-0">Messages</h2><div><label className="label" htmlFor="cm-result">Result</label><select id="cm-result" className="field" value={s.get('result')} onChange={(e) => s.set({ result: e.target.value })}><option value="">All results</option><option value="SENT">Sent</option><option value="FAILED">Failed</option><option value="PENDING">Pending</option></select></div></div>
    <State {...m}>{m.data && <><Table heads={['When', 'Number', 'Result', 'Gateway / error']} empty="No messages yet.">{m.data.items.map((x) => <tr key={x.id}><td className="whitespace-nowrap">{date(x.createdAt)}</td><td>{x.phone}</td><td><Badge value={x.result} /></td><td>{x.error ?? x.gatewayResult ?? '—'}</td></tr>)}</Table><Pager {...m.data} /></>}</State></>}</State>;
}
