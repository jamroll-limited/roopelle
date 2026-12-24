'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { Paginated, ProfitExtrasDTO, ProfitFiguresDTO, ProfitTrendDTO } from '@roopelle/shared';
import { Doc, docDay, docMoney, DocTable, type DocStore } from '@roopelle/shared/document';
import { formatBDT } from '@roopelle/shared/money';
import { ExportButton, Figures } from './accounts';
import { TrendChart } from './charts';
import { docLogo, PrintButton, useDocStore } from './document';
import { monthName } from './expense-setup';
import { Range, spendRows, type CategoryRow } from './expenses';
import { useAdmin } from './shell';
import { Denied } from './supplier-payments';
import { A, date, day, Head, Pager, State, Table, useData, useListState } from './ui';

interface OrderRow { id: string; number: string; status: string; deliveredAt: string; sales: string; returned: string; refunded: string; cost: string }
type Profit = ProfitFiguresDTO & ProfitExtrasDTO & { orders: Paginated<OrderRow>; expenseRows: CategoryRow[]; lossRows: { month: string; reason: string; quantity: number; value: string }[] };
type Line = [label: string, key: keyof ProfitFiguresDTO, kind?: 'total' | 'percent'];
const LINES: Line[] = [
  ['Sales of delivered orders', 'sales'], ['Less returns taken back after delivery', 'returns'], ['Less refunds beyond returned goods', 'refunds'], ['Net sale', 'netSale', 'total'],
  ['Less cost of goods', 'cogs'], ['Gross profit', 'grossProfit', 'total'], ['Gross margin', 'grossMargin', 'percent'],
  ['Less Pathao delivery fees', 'courierDelivery'], ['Less Pathao COD fees', 'courierCod'], ['Less payment gateway fees', 'gatewayFees'], ['Less wallet transfer fees', 'transferFees'], ['Less expenses', 'expenses'], ['Less stock adjustment loss', 'adjustmentLoss'],
  ['Net profit', 'netProfit', 'total'], ['Net margin', 'netMargin', 'percent'],
];
const show = (f: ProfitFiguresDTO, [, key, kind]: Line) => { const v = f[key]; return v === null ? '—' : kind === 'percent' ? `${v}%` : formatBDT(v); };
const changed = (v: string | null) => (v === null ? 'Nothing to compare with before' : Number(v) === 0 ? 'Same as before' : `${v.replace('-', '')}% ${v.startsWith('-') ? 'down' : 'up'}`);

/** What is missing from the figures, said on the screen and on paper. */
const cautions = (d: Profit) => [
  d.unknown.courier > 0 && `Pathao has not reported its fee for ${d.unknown.courier} ${d.unknown.courier === 1 ? 'order' : 'orders'}, so profit looks higher than it is.`,
  d.unknown.gateway > 0 && `The gateway fee of ${d.unknown.gateway} online ${d.unknown.gateway === 1 ? 'payment is' : 'payments are'} not known and not taken off.`,
  d.courierExpenses !== '0.00' && `${formatBDT(d.courierExpenses)} of the expenses are in a courier category. Pathao’s fees are already taken off above, so check that this is not the same cost twice.`,
].filter((x): x is string => !!x);

export function NetProfit() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_VIEW); const s = useListState(); const store = useDocStore(); const days = Object.entries({ from: s.get('from'), to: s.get('to') }).filter(([, x]) => x);
  const r = useData<Profit>(allowed ? `/admin/reports/net-profit?${new URLSearchParams([...days, ['page', String(s.page)]])}` : null); const trend = useData<ProfitTrendDTO[]>(allowed ? '/admin/reports/net-profit/trend?months=6' : null); const d = r.data;
  if (!allowed) return <Denied title="Net profit" what="see reports" />;
  return <><div className="no-print"><Head title="Net profit"><PrintButton disabled={!d || !store} /><ExportButton url={`/admin/reports/net-profit/export.csv?${new URLSearchParams(days)}`} name={`net-profit-${d?.from}-to-${d?.to}.csv`} disabled={!d} label="Export P&L CSV" /></Head>
    <Range from={d?.from} to={d?.to} />
    <State {...r}>{d && <>
      <div className="no-print"><p className="mb-3">Orders count on the day they were delivered. Cost of goods is the Batch cost of the quantities delivered. Changes are against the same number of days before, {day(d.previous.from)} to {day(d.previous.to)}.</p>
        <Figures cols="sm:grid-cols-2 xl:grid-cols-4" items={[
          { label: 'Net sale', value: formatBDT(d.netSale), hint: changed(d.change.netSale) }, { label: 'Gross profit', value: formatBDT(d.grossProfit), hint: changed(d.change.grossProfit), tone: d.grossProfit.startsWith('-') ? 'bad' : undefined },
          { label: 'Expenses', value: formatBDT(d.expenses), hint: changed(d.change.expenses) }, { label: 'Net profit', value: formatBDT(d.netProfit), hint: changed(d.change.netProfit), tone: d.netProfit.startsWith('-') ? 'bad' : undefined },
        ]} /></div>
      {cautions(d).length > 0 && <div role="status" className="panel mb-6 max-w-4xl text-ink"><p className="font-semibold">Read this profit with care</p><ul className="ml-5 list-disc">{cautions(d).map((x) => <li key={x}>{x}</li>)}</ul></div>}
      <div className="mb-6 max-w-4xl" data-testid="net-profit"><Table heads={['', 'These days', 'Days before'].map((x) => x || <span key="l">Line</span>)} empty="">{LINES.map((l) => <tr key={l[1]} className={l[2] === 'total' ? 'bg-tint text-lg font-semibold text-ink' : ''}><td>{l[0]}</td><td className="whitespace-nowrap">{show(d, l)}</td><td className="font-normal whitespace-nowrap">{show(d.previous, l)}</td></tr>)}</Table></div>
      <h2 className="sec-h">Delivery charge against courier cost</h2>
      <Figures items={[{ label: 'Charged to customers', value: formatBDT(d.delivery.charged), hint: `${d.delivery.orders} Pathao ${d.delivery.orders === 1 ? 'order' : 'orders'} with a known fee` }, { label: 'Taken by Pathao', value: formatBDT(d.delivery.cost) }, { label: d.delivery.result.startsWith('-') ? 'Lost on delivery' : 'Left over', value: formatBDT(d.delivery.result), tone: d.delivery.result.startsWith('-') ? 'bad' : undefined }]} />
      <div className="no-print"><h2 className="sec-h">Last six months</h2><div className="panel mb-6 max-w-4xl"><State {...trend}>{trend.data && <TrendChart points={trend.data} name={monthName} />}</State></div></div>
      <h2 className="sec-h">Expenses by category</h2>
      <div className="max-w-3xl"><Table heads={['Category', 'Expenses', 'Total']} empty="No expenses in these days.">{spendRows(d.expenseRows)}</Table></div>
      <h2 className="sec-h mt-8">Stock adjustment loss</h2>
      <div className="max-w-3xl"><Table heads={['Month', 'Reason', 'Quantity lost', 'Loss value']} empty="No stock was taken out by an adjustment in these days.">{d.lossRows.map((x) => <tr key={`${x.month}${x.reason}`}><td>{monthName(x.month)}</td><td>{x.reason}</td><td>{x.quantity}</td><td className="whitespace-nowrap">{formatBDT(x.value)}</td></tr>)}</Table></div>
      <div className="no-print"><h2 className="sec-h mt-8">Delivered orders</h2>
        <Table heads={['Order', 'Delivered', 'Sales', 'Returned', 'Refunded', 'Cost of goods']} empty="No orders were delivered in these days.">{d.orders.items.map((o) => <tr key={o.id}><td><A href={`/orders/${o.id}`}>{o.number}</A></td><td className="whitespace-nowrap">{date(o.deliveredAt)}</td><td className="whitespace-nowrap">{formatBDT(o.sales)}</td><td className="whitespace-nowrap">{formatBDT(o.returned)}</td><td className="whitespace-nowrap">{formatBDT(o.refunded)}</td><td className="whitespace-nowrap">{formatBDT(o.cost)}</td></tr>)}</Table>
        <Pager page={d.orders.page} totalPages={d.orders.totalPages} total={d.orders.total} /></div></>}</State></div>
    {d && store && <div className="hidden print:block"><Statement d={d} store={store} /></div>}</>;
}

/** The profit and loss statement as printed. */
function Statement({ d, store }: { d: Profit; store: DocStore }) {
  const money = (f: ProfitFiguresDTO, l: Line) => { const v = f[l[1]]; return v === null ? '—' : l[2] === 'percent' ? `${v}%` : docMoney(v); }; const section = (title: string, table: React.ReactNode) => <section className="doc-section"><h3 className="doc-h">{title}</h3>{table}</section>;
  return <Doc logo={docLogo} store={store} label="Net profit statement" title="Net Profit" facts={[['From', docDay(d.from)], ['To', docDay(d.to)], ['Compared With', `${docDay(d.previous.from)} – ${docDay(d.previous.to)}`], ['Printed On', docDay(new Date().toISOString())]]}>
    <DocTable heads={[{ text: 'Line', wide: true }, { text: 'These days', num: true }, { text: 'Days before', num: true }]} rows={LINES.map((l) => ({ key: l[1], strong: l[2] === 'total', cells: [l[0], money(d, l), money(d.previous, l)] }))} />
    {cautions(d).length > 0 && <div className="doc-alert"><b>Read this profit with care</b>{cautions(d).map((x) => <p key={x}>{x}</p>)}</div>}
    {section('Delivery charge against courier cost', <DocTable heads={[{ text: 'Charged to customers', num: true }, { text: 'Taken by Pathao', num: true }, { text: d.delivery.result.startsWith('-') ? 'Lost on delivery' : 'Left over', num: true }]} rows={[{ key: 'delivery', cells: [docMoney(d.delivery.charged), docMoney(d.delivery.cost), docMoney(d.delivery.result)] }]} />)}
    {d.expenseRows.length > 0 && section('Expenses by category', <DocTable heads={[{ text: 'Category', wide: true }, { text: 'Expenses', num: true }, { text: 'Total', num: true }]} rows={d.expenseRows.map((x) => ({ key: x.category, cells: [x.category, x.count, docMoney(x.total)] }))} />)}
    {d.lossRows.length > 0 && section('Stock adjustment loss', <DocTable heads={[{ text: 'Month' }, { text: 'Reason', wide: true }, { text: 'Quantity', num: true }, { text: 'Loss value', num: true }]} rows={d.lossRows.map((x) => ({ key: `${x.month}${x.reason}`, cells: [monthName(x.month), x.reason, x.quantity, docMoney(x.value)] }))} />)}
  </Doc>;
}
