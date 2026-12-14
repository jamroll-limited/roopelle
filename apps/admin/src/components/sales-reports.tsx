'use client';
import type { HandoverReportDTO, MerchandiseReportDTO, ShipmentAmountsDTO, ShipmentReportDTO } from '@roopelle/shared';
import { PERMISSIONS as P, SHIPMENT_STATUSES } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import { Days, Export } from './reports';
import { useAdmin } from './shell';
import { Denied } from './supplier-payments';
import { A, date, day, Head, label, State, Table, useData, useListState } from './ui';

export function MerchandiseReport() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_VIEW); const s = useListState();
  const r = useData<MerchandiseReportDTO>(allowed ? `/admin/reports/merchandise?${s.query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Category and brand sales" what="see reports" />;
  return <><Head title="Category and brand sales" /><Days />
    <State {...r}>{d && <>
      <p className="mb-2 text-sm">Delivered {d.from} to {d.to}, Bangladesh time. Sales exclude returns, discounts, delivery, packaging and tax. Partial deliveries count only recorded kept quantities.</p>
      <p className="mb-5 font-semibold text-ink">Total: {d.totals.units} units · {formatBDT(d.totals.value)}</p>
      <div className="grid gap-6 xl:grid-cols-2">{(['categories', 'brands'] as const).map((key) => <section key={key} className="min-w-0">
        <Table heads={[key === 'categories' ? 'Category' : 'Brand', 'Units kept', 'Sales']} empty="No sales in these days.">{d[key].map((x) => <tr key={x.id ?? 'none'}><td>{x.name}</td><td>{x.units}</td><td>{formatBDT(x.value)}</td></tr>)}</Table>
        {key === 'categories' && !!d.categories.length && <p className="mt-2 text-sm">Each primary category also counts towards its parents. The total counts each sale once.</p>}
      </section>)}</div>
    </>}</State></>;
}

export function HandoverReport() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_VIEW); const s = useListState(); const partner = s.get('partnerId');
  const r = useData<HandoverReportDTO>(allowed ? `/admin/reports/handovers?${s.query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Delivery man handover report" what="see reports" />;
  const link = (id: string) => { const q = new URLSearchParams(s.query); if (id) q.set('partnerId', id); else q.delete('partnerId'); return `/reports/handovers?${q}`; };
  return <><Head title="Delivery man handover report" />
    <Days><div><label htmlFor="partner" className="label">Delivery man</label>
      <select id="partner" className="field" value={partner} onChange={(e) => s.set({ partnerId: e.target.value })}><option value="">All</option>{d?.partners.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div></Days>
    <State {...r}>{d && <>
      <p className="mb-4 text-sm">Delivery dates {d.from} to {d.to}. Flagged parcels are excluded. Delivered and returned show merchandise after discounts.</p>
      <Table heads={['Delivery man', 'Customers', 'Invoices', 'Discounts', 'Delivery charges', 'Delivered', 'Returned']} empty="No handovers in these days.">{d.rows.map((x) => <tr key={x.partnerId}>
        <td>{partner ? x.name : <A href={link(x.partnerId)}>{x.name}</A>}</td><td>{x.customers}</td><td>{x.invoices}</td><td>{formatBDT(x.discount)}</td><td>{formatBDT(x.deliveryCharge)}</td><td>{formatBDT(x.delivered)}</td><td>{formatBDT(x.returned)}</td>
      </tr>)}</Table>
      {partner && <section className="mt-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold text-ink">Handovers</h2><A href={link('')}>All Delivery men</A></div>
        <p className="mb-3 text-sm">Expected COD covers all scans. Accepted COD excludes parcels the Delivery man did not receive. The difference is unaccepted COD, not cash owed.</p>
        <Table heads={['Delivery date', 'Status', 'Accepted at', 'Scanned', 'Flagged', 'Expected COD', 'Accepted COD', 'Difference']} empty="No handovers for this Delivery man.">{d.handovers.map((x) => <tr key={x.id}>
          <td>{can(P.HANDOVER_MANAGE) ? <A href={`/handovers/${x.id}`}>{day(x.deliveryDate)}</A> : day(x.deliveryDate)}</td><td>{label(x.status)}</td><td className="whitespace-nowrap">{date(x.acceptedAt)}</td><td>{x.scanned}</td><td>{x.flagged}</td>
          <td>{formatBDT(x.expected)}</td><td>{formatBDT(x.accepted)}</td><td>{formatBDT(x.difference)}</td>
        </tr>)}</Table>
      </section>}
    </>}</State></>;
}

const amounts = ['COD', 'Collected', 'Returned', 'Known fees', 'Expected net', 'Payout', 'Difference'];
function ShipmentAmounts({ x }: { x: ShipmentAmountsDTO }) {
  return <>{[x.cod, x.collected, x.returned, x.fees, x.expectedNet, x.payout, x.difference].map((v, i) => <td key={amounts[i]} className="whitespace-nowrap">{v === null ? '—' : formatBDT(v)}</td>)}</>;
}

export function ShipmentReport() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_VIEW); const s = useListState(); const selected = s.get('day');
  const r = useData<ShipmentReportDTO>(allowed ? `/admin/reports/pathao?${s.query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Pathao shipments" what="see reports" />;
  const link = (value: string) => { const q = new URLSearchParams(s.query); if (value) q.set('day', value); else q.delete('day'); return `/reports/pathao?${q}`; };
  const filter = <div><label className="label" htmlFor="shipment-status">Status</label><select id="shipment-status" className="field" value={s.status} onChange={(e) => s.set({ status: e.target.value })}>
    <option value="">All</option>{SHIPMENT_STATUSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></div>;
  return <><Head title="Pathao shipments"><Export url={`/api/v1/admin/reports/pathao/export.csv?${s.query}`} name={`pathao-shipments${selected ? `-${selected}` : ''}.csv`} /></Head>
    {selected ? <div className="panel mb-4 flex flex-wrap items-end gap-4"><A href={link('')}>All delivery dates</A><h2 className="font-semibold text-ink">Consignments for {day(selected)}</h2>{filter}</div> : <Days>{filter}</Days>}
    <State {...r}>{d && <>
      {!selected && <p className="mb-2 text-sm">Delivery dates {d.from} to {d.to}. Open a day to see its consignments. Daily totals include all known collections, returns and fees. Expected net, payout and difference total only reconciled consignments.</p>}
      <p className="mb-4 text-sm">Fees come from the posted payout, or from Pathao’s reported total until then. Expected net is the amount due for the delivered portion minus fees. Difference is payout minus expected net. A negative difference means underpayment. A dash means unknown. Incomplete invoices lack payment or delivery details.</p>
      {!selected ? <Table heads={['Delivery date', 'Shipments', 'Reconciled', 'Unsettled', 'Incomplete', ...amounts]} empty="No matching shipments.">{d.rows.map((x) => <tr key={x.day}>
        <td className="whitespace-nowrap"><A href={link(x.day)}>{day(x.day)}</A></td><td>{x.shipments}</td><td>{x.reconciled}</td><td>{x.unsettled}</td><td>{x.incomplete}</td><ShipmentAmounts x={x} />
      </tr>)}</Table> : <Table heads={['Consignment', 'Order', 'Status', 'Settlement', 'Invoice', ...amounts]} empty="No matching consignments on this day.">{d.consignments.map((x) => <tr key={x.orderId}>
        <td>{x.consignmentId}</td><td>{can(P.ORDER_VIEW) ? <A href={`/orders/${x.orderId}`}>{x.orderNumber}</A> : x.orderNumber}</td><td>{label(x.status)}{x.pathaoStatus && <span className="block text-sm">{x.pathaoStatus}</span>}</td>
        <td>{label(x.settlement)}</td><td>{x.invoiceId ?? '—'}</td><ShipmentAmounts x={x} />
      </tr>)}</Table>}
    </>}</State></>;
}
