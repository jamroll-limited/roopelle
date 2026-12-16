'use client';
import type { BelowCostAlertDTO, ExpiryAlertDTO, HandoverRowDTO, PathaoUnpaidDTO, PendingAlertDTO, ReceivablePartnerDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { A, date, day, Head, State, Table, useData } from './ui';

const hours = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`);
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** One Dashboard alert's live list, exactly the items its count on the Dashboard counts. The rule line states the threshold in force. */
function AlertPage<T>({ route, title, rule, empty, heads, row }: { route: string; title: string; rule: (threshold: number) => string; empty: string; heads: string[]; row: (x: T) => React.ReactNode }) {
  const r = useData<{ threshold: number | null; items: T[] }>(`/admin/dashboard/alerts/${route}`);
  return <><Head title={title} />{r.data && <p className="mb-4">{rule(r.data.threshold ?? 0)} {plural(r.data.items.length, 'item')}.</p>}
    <State {...r}>{r.data && <Table heads={heads} empty={empty}>{r.data.items.map(row)}</Table>}</State></>;
}

const PAGES: Record<string, () => React.ReactNode> = {
  pending: () => <AlertPage<PendingAlertDTO> route="pending" title="Pending too long" heads={['Order', 'Placed', 'Waiting', 'Customer', 'Phone', 'Total']} empty="No Pending order has waited that long."
    rule={(h) => `Pending orders placed more than ${plural(h, 'hour')} ago, oldest first. Online orders still waiting for payment are not counted.`}
    row={(x) => <tr key={x.orderId}><td className="whitespace-nowrap"><A href={`/orders/${x.orderId}`}>{x.orderNumber}</A></td><td className="whitespace-nowrap">{date(x.placedAt)}</td><td className="whitespace-nowrap">{hours(x.ageMinutes)}</td><td>{x.customerName}</td><td className="whitespace-nowrap">{x.phone}</td><td className="whitespace-nowrap font-semibold text-ink">{formatBDT(x.total)}</td></tr>} />,
  handovers: () => <AlertPage<HandoverRowDTO> route="handovers" title="Handovers not accepted" heads={['Delivery partner', 'Delivery date', 'Opened', 'Parcels', 'Cash to collect']} empty="Every Handover up to yesterday has been accepted."
    rule={() => 'Handovers whose Delivery date has passed and that the Delivery partner has not accepted, oldest first.'}
    row={(x) => <tr key={x.id}><td><A href={`/handovers/${x.id}`}>{x.partner.name}</A></td><td className="whitespace-nowrap">{day(x.deliveryDate)}</td><td className="whitespace-nowrap">{date(x.createdAt)}</td><td>{x.parcels}</td><td className="whitespace-nowrap">{formatBDT(x.cashToCollect)}</td></tr>} />,
  cash: () => <AlertPage<ReceivablePartnerDTO> route="cash" title="Partners holding cash" heads={['Delivery partner', 'Oldest unpaid order', 'Unpaid orders', 'Owes', 'Balance']} empty="No Delivery partner is holding cash that long."
    rule={(d) => `Delivery partners whose oldest unpaid order is more than ${plural(d, 'day')} old.`}
    row={(x) => <tr key={x.id}><td><A href={`/partner-ledger/${x.id}`}>{x.name}</A></td><td className="whitespace-nowrap">{plural(x.oldestDays, 'day')}</td><td>{x.orders.length}</td><td className="whitespace-nowrap">{formatBDT(x.owed)}</td><td className="whitespace-nowrap font-semibold text-ink">{formatBDT(x.balance)}</td></tr>} />,
  pathao: () => <AlertPage<PathaoUnpaidDTO> route="pathao" title="Unpaid by Pathao" heads={['Order', 'Consignment', 'Delivered', 'Waiting', 'Collected', 'Expected from Pathao']} empty="Pathao has paid every order delivered that long ago."
    rule={(d) => `Delivered Pathao orders with no payout ${plural(d, 'day')} or more after delivery, oldest first.`}
    row={(x) => <tr key={x.orderId}><td className="whitespace-nowrap"><A href={`/orders/${x.orderId}`}>{x.orderNumber}</A></td><td className="whitespace-nowrap">{x.consignmentId}</td><td className="whitespace-nowrap">{day(x.deliveredAt)}</td><td className="whitespace-nowrap">{plural(x.ageDays, 'day')}</td><td className="whitespace-nowrap">{x.collected === null ? 'Unknown' : formatBDT(x.collected)}</td><td className="whitespace-nowrap font-semibold text-ink">{x.expected !== null ? formatBDT(x.expected) : x.collected === null ? 'Collection unknown' : 'Fee not reported yet'}</td></tr>} />,
  expiry: () => <AlertPage<ExpiryAlertDTO> route="expiry" title="Batches expiring" heads={['Product', 'SKU', 'Batch', 'Expires', 'Days left', 'In stock']} empty="No Batch with stock expires that soon."
    rule={(d) => `Batches with stock left that expire within ${plural(d, 'day')} or have already expired, soonest first.`}
    row={(x) => <tr key={x.batchId}><td><A href={`/products/${x.productId}`}>{x.name}</A></td><td>{x.sku ?? '—'}</td><td>{x.code}</td><td className="whitespace-nowrap">{day(x.expiresAt)}</td><td className={x.daysLeft < 0 ? 'font-semibold text-brand-dark' : ''}>{x.daysLeft < 0 ? `Expired ${plural(-x.daysLeft, 'day')} ago` : x.daysLeft}</td><td>{x.quantity}</td></tr>} />,
  'below-cost': () => <AlertPage<BelowCostAlertDTO> route="below-cost" title="Sold below cost" heads={['Order', 'Placed', 'Item', 'Quantity', 'Sold at', 'Batch cost', 'Line total']} empty="No order line was sold below its Batch cost in this period."
    rule={(d) => `Lines of orders placed in the last ${plural(d, 'day')} (not Cancelled, Rejected or Returned) whose unit price is under the Batch cost taken at Confirm, newest first.`}
    row={(x) => <tr key={x.itemId}><td className="whitespace-nowrap"><A href={`/orders/${x.orderId}`}>{x.orderNumber}</A></td><td className="whitespace-nowrap">{date(x.placedAt)}</td><td>{x.name}{x.sku && <span className="block text-sm">{x.sku}</span>}</td><td>{x.quantity}</td><td className="whitespace-nowrap font-semibold text-brand-dark">{formatBDT(x.unitPrice)}</td><td className="whitespace-nowrap">{formatBDT(x.unitCost)}</td><td className="whitespace-nowrap">{formatBDT(x.lineTotal)}</td></tr>} />,
};

export function AlertList({ name }: { name: string }) {
  const page = PAGES[name];
  return page ? <>{page()}</> : <Head title="Alert not found" />;
}
