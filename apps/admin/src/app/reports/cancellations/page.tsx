'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import { Suspense } from 'react';
import { Days, Export } from '@/components/reports';
import { useAdmin } from '@/components/shell';
import { Denied } from '@/components/supplier-payments';
import { A, day, Head, State, Table, useData, useListState } from '@/components/ui';

interface Cancellations {
  from: string; to: string; total: string;
  groups: { source: string; count: number; value: string }[];
  rows: { id: string; orderNumber: string; day: string; source: string; who: string; reason: string; value: string }[];
}

function Report() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_VIEW); const { query } = useListState();
  const r = useData<Cancellations>(allowed ? `/admin/reports/cancellations?${query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Cancellations" what="see reports" />;
  return <><Head title="Cancellations"><Export url={`/api/v1/admin/reports/cancellations/export.csv?${query}`} name="cancellations.csv" /></Head>
    <Days />
    <State {...r}>{d && <>
      <p className="mb-3">Cancelled from {day(d.from)} to {day(d.to)} · {d.rows.length} orders · {formatBDT(d.total)}</p>
      {!!d.groups.length && <div className="mb-5 max-w-3xl"><Table heads={['Source', 'Orders', 'Order value']} empty="No cancellations.">{d.groups.map((g) => <tr key={g.source}><td>{g.source}</td><td>{g.count}</td><td>{formatBDT(g.value)}</td></tr>)}</Table></div>}
      <Table heads={['Cancelled on', 'Order', 'Source', 'Cancelled by', 'Reason', 'Order value']} empty="No orders were cancelled during these days.">{d.rows.map((x) => <tr key={x.id}>
        <td>{day(x.day)}</td><td>{can(P.ORDER_VIEW) ? <A href={`/orders/${x.id}`}>{x.orderNumber}</A> : x.orderNumber}</td><td>{x.source}</td><td>{x.who}</td><td>{x.reason}</td><td>{formatBDT(x.value)}</td>
      </tr>)}</Table>
    </>}</State></>;
}

export default function Page() { return <Suspense><Report /></Suspense>; }
