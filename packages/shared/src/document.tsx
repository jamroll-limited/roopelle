/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { ReactNode } from 'react';
import { formatBDT, fromMinor, toMinor } from './money.js';

/**
 * The one design of every printed or saved-as-PDF document: invoices, packing slips, receipts, vouchers and reports, in the shop and in the Admin.
 * Styles are in document.css; an app imports both and gives its own Logo. Amounts are plain 2-place strings.
 */

const ZONE = { timeZone: 'Asia/Dhaka' } as const;
/** "24 Dec 2026", Bangladesh time. */
export const docDay = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...ZONE });
/** "24 Dec 2026, 03:35 PM", Bangladesh time. */
export const docTime = (d: string) => `${docDay(d)}, ${new Date(d).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, ...ZONE })}`;
/** "1,200.00৳": documents put the sign after the amount. */
export const docMoney = (v: string) => `${formatBDT(v).replace('৳', '').replace('-', '−')}৳`;
/** INV-2026-000012: the year of confirmation and the gapless invoice number the label barcode carries. */
export const invoiceCode = (invoiceNumber: number, confirmedAt: string) => `INV-${new Date(confirmedAt).toLocaleDateString('en-US', { year: 'numeric', ...ZONE })}-${String(invoiceNumber).padStart(6, '0')}`;

export interface DocStore { name: string; tagline: string; address: string; phone: string; website: string }
/** The store's own details from the public `store.*` settings. */
export function docStore(s: Record<string, unknown>): DocStore {
  const str = (k: string) => (typeof s[k] === 'string' ? (s[k] as string).trim() : '');
  return { name: str('store.name') || 'Roopelle', tagline: str('store.tagline') || 'Beauty That Begins With Care', address: str('store.address'), phone: str('store.phone'), website: (str('store.website') || 'roopelle.com').replace(/^https?:\/\//, '').replace(/\/$/, '') };
}

export type DocTone = 'ok' | 'warn' | 'bad';
export interface DocParty { heading: string; name: ReactNode; lines: ReactNode[] }
const PIN = <><path d="M20 10c0 5-8 12-8 12s-8-7-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></>;
const PHONE = <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3-8.7A2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.4 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z" />;
const GLOBE = <><circle cx="12" cy="12" r="10" /><path d="M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20Z" /></>;
const Contact = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => <span className="doc-contact"><svg viewBox="0 0 24 24" aria-hidden="true">{icon}</svg>{children}</span>;

/** The sheet: brand bar, title and number, four facts, the parties, the content, and the thank-you band with the store's contacts at the foot. */
export function Doc({ logo, store, title, number, badge, facts, parties = [], children, thanks, label }: {
  logo: ReactNode; store: DocStore; title: string; number?: { label: string; value: string }; badge?: { text: string; tone: DocTone };
  facts: [label: string, value: ReactNode][]; parties?: DocParty[]; children?: ReactNode; /** The band's two lines; left out on office papers. */ thanks?: [string, string]; /** Accessible name of the sheet. */ label: string;
}) {
  return <article className="doc" aria-label={label}>
    <div className="doc-body">
      <header className="doc-head"><div><div className="doc-logo">{logo}</div><p>{store.tagline}</p></div>
        <div className="doc-title"><h2>{title}</h2>{number && <p>{number.label} <b>#{number.value}</b></p>}{badge && <span className={`doc-badge doc-${badge.tone}`}>{badge.text}</span>}</div></header>
      <dl className="doc-facts">{facts.map(([l, v]) => <div key={l}><dt>{l}</dt><dd>{v}</dd></div>)}</dl>
      {parties.length > 0 && <div className="doc-parties">{parties.map((p) => <section key={p.heading}><h3 className="doc-h">{p.heading}</h3><p className="doc-name">{p.name}</p>{p.lines.filter(Boolean).map((l, i) => <p key={i}>{l}</p>)}</section>)}</div>}
      {children}
    </div>
    <footer className="doc-foot">
      {thanks && <div className="doc-thanks"><img src="/doc-leaves.svg" alt="" /><p>{thanks[0]}</p><p>{thanks[1]}</p></div>}
      <div className="doc-strip"><div>{store.address && <Contact icon={PIN}>{store.address}</Contact>}{store.phone && <Contact icon={PHONE}>{store.phone}</Contact>}<Contact icon={GLOBE}>{store.website}</Contact></div>
        <div><span>This is a computer-generated document and does not require a signature.</span><span>© {new Date().getFullYear()} {store.name}. All rights reserved.</span></div></div>
    </footer>
  </article>;
}

/** A table with the brand header row. `num` columns are right-aligned figures. */
export function DocTable({ heads, rows }: { heads: { text: string; num?: boolean; wide?: boolean }[]; rows: { key: string; cells: ReactNode[]; /** A total line. */ strong?: boolean }[] }) {
  const cls = (i: number) => [heads[i]?.text === '#' && 'doc-count', heads[i]?.num && 'doc-num', heads[i]?.wide && 'doc-wide'].filter(Boolean).join(' ') || undefined;
  return <table className="doc-table"><thead><tr>{heads.map((h, i) => <th key={h.text} scope="col" className={cls(i)}>{h.text}</th>)}</tr></thead><tbody>{rows.map((r) => <tr key={r.key} className={r.strong ? 'doc-strong' : undefined}>{r.cells.map((c, i) => <td key={i} className={cls(i)}>{c}</td>)}</tr>)}</tbody></table>;
}
/** Two columns under the table: information and notes on the left, figures on the right. */
export const DocColumns = ({ left, right }: { left: ReactNode; right: ReactNode }) => <div className="doc-cols"><div>{left}</div><div>{right}</div></div>;
export const DocInfo = ({ title, rows }: { title: string; rows: [string, ReactNode][] }) => <section className="doc-info"><h3>{title}</h3><dl>{rows.map(([l, v]) => <div key={l}><dt>{l}</dt><dd>{v}</dd></div>)}</dl></section>;
export const DocNotes = ({ children }: { children: ReactNode }) => <section className="doc-notes"><h3 className="doc-h">Notes</h3>{children}</section>;
/** Lines that add up to a total, then the brand bar with the figure that matters, then what is left. */
export function DocTotals({ rows, total, bar, after }: { rows: [string, string][]; total?: [string, string]; bar?: [string, string]; after?: [string, string] }) {
  return <dl className="doc-totals">{rows.map(([l, v]) => <div key={l}><dt>{l}</dt><dd className={v === 'Free' ? 'doc-free' : undefined}>{v}</dd></div>)}{total && <div className="doc-total"><dt>{total[0]}</dt><dd>{total[1]}</dd></div>}{bar && <div className="doc-bar"><dt>{bar[0]}</dt><dd>{bar[1]}</dd></div>}{after && <div><dt>{after[0]}</dt><dd>{after[1]}</dd></div>}</dl>;
}

/** What an invoice needs from an order, whichever screen or API it came from. */
export interface InvoiceOrder {
  orderNumber: string; invoiceNumber: number | null; confirmedAt: string | null; placedAt: string; deliveryDate: string | null; status: string; paymentMethod: string; paymentStatus: string;
  subtotal: string; discountTotal: string; couponCode: string | null; autoDiscountName: string | null; autoDiscountTotal: string | null; shippingTotal: string; shippingMethodName: string | null; packagingName: string | null; packagingTotal: string; grandTotal: string;
  /** The recomputed total once a Partial delivery was recorded. */ outcomeTotal: string | null; /** Verified Advances. */ paidInAdvance: string; customerNote: string | null;
  shipTo: { name: string; phone: string; lines: string[] };
  items: { id: string; productName: string; variantName: string | null; sku?: string | null; imageUrl: string | null; unitPrice: string; quantity: number; lineTotal: string }[];
}
const CLOSED = ['REJECTED', 'CANCELLED', 'RETURNED']; const words = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** What was paid and what is still due, so every invoice of an order says the same. A delivered order was paid at the door; a closed one owes nothing. */
export function invoiceMoney(o: Pick<InvoiceOrder, 'status' | 'paymentMethod' | 'paymentStatus' | 'grandTotal' | 'outcomeTotal' | 'paidInAdvance'>) {
  const total = toMinor(o.outcomeTotal ?? o.grandTotal); const online = o.paymentMethod !== 'cod'; const closed = CLOSED.includes(o.status); const refunded = o.paymentStatus.includes('REFUNDED');
  const settled = o.paymentStatus === 'PAID' || refunded || ['DELIVERED', 'PARTIAL_DELIVERY'].includes(o.status);
  // The gateway takes the order's own total; at the door the customer pays for what they kept.
  const paid = o.paymentStatus === 'PAID' || refunded ? toMinor(o.grandTotal) : settled ? total : toMinor(o.paidInAdvance); const due = closed || settled ? 0 : Math.max(0, total - paid);
  const [text, tone, status]: [string, DocTone, string] = refunded ? [words(o.paymentStatus), 'bad', words(o.paymentStatus)]
    : closed ? [words(o.status), 'bad', paid > 0 ? 'Paid, order closed' : 'Not charged']
    : due === 0 ? ['Paid', 'ok', 'Paid in full'] : paid > 0 ? ['Partly paid', 'warn', online ? 'Awaiting payment' : 'Rest on delivery'] : ['Unpaid', 'warn', online ? 'Awaiting payment' : 'Pay on delivery'];
  return { paid: fromMinor(paid), due: fromMinor(due), badge: { text, tone }, status };
}

/**
 * An order's invoice, or with `slip` its packing slip (no prices). An order gets its invoice number when it is confirmed; until then the order number is shown,
 * so one order never carries two invoice numbers. `estimate` is the Zone's delivery time, used while no delivery date is set. `image` turns a stored image into the URL to print.
 */
export function InvoiceDoc({ o, store, logo, slip, estimate, image = (u) => u, extra, aside, label }: { o: InvoiceOrder; store: DocStore; logo: ReactNode; slip?: boolean; estimate?: string; image?: (url: string) => string; /** More lines for the delivery block. */ extra?: ReactNode[]; /** Shown under the items of a packing slip. */ aside?: ReactNode; label?: string }) {
  const m = invoiceMoney(o); const count = o.items.reduce((n, i) => n + i.quantity, 0); const auto = toMinor(o.autoDiscountTotal ?? '0'); const coupon = toMinor(o.discountTotal) - auto; const refused = toMinor(o.grandTotal) - toMinor(o.outcomeTotal ?? o.grandTotal);
  const code = o.invoiceNumber !== null ? invoiceCode(o.invoiceNumber, o.confirmedAt ?? o.placedAt) : null; const free = (v: string) => (toMinor(v) === 0 ? 'Free' : docMoney(v)); const less = (v: number) => `−${docMoney(fromMinor(v))}`;
  const method = o.paymentMethod === 'cod' ? 'Cash on delivery' : o.paymentMethod === 'paystation' ? 'PayStation' : o.paymentMethod === 'sslcommerz' ? 'SSL Commerz' : 'Online payment';
  const when = o.deliveryDate ? `Delivery date: ${docDay(o.deliveryDate)}` : estimate && !CLOSED.includes(o.status) ? `Est. delivery: ${estimate}` : null;
  const rows: [string, string][] = [[`Subtotal (${count} ${count === 1 ? 'item' : 'items'})`, docMoney(o.subtotal)], ...(auto > 0 ? [[`Discount: ${o.autoDiscountName}`, less(auto)] as [string, string]] : []), ...(coupon > 0 ? [[o.couponCode ? `Coupon ${o.couponCode}` : 'Discount', less(coupon)] as [string, string]] : []),
    ...(o.packagingName ? [[`Packaging: ${o.packagingName}`, free(o.packagingTotal)] as [string, string]] : []), [`Shipping${o.shippingMethodName ? ` (${o.shippingMethodName})` : ''}`, free(o.shippingTotal)], ...(refused > 0 ? [['Items not kept', less(refused)] as [string, string]] : [])];
  const product = (i: InvoiceOrder['items'][number]) => <span className="doc-product"><span className="doc-thumb">{i.imageUrl && <img src={image(i.imageUrl)} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />}</span><span>{i.productName}{i.variantName && ` (${i.variantName})`}{i.sku && <small>{i.sku}</small>}</span></span>;
  const notes = <DocNotes>{o.customerNote && <p><b>Order note:</b> {o.customerNote}</p>}{!slip && <p>Please keep this invoice for any return, exchange or warranty request.</p>}</DocNotes>;
  return <Doc logo={logo} store={store} label={label ?? `${slip ? 'Packing slip' : 'Invoice'} ${o.invoiceNumber ?? o.orderNumber}`} title={slip ? 'Packing Slip' : 'Invoice'} number={code ? { label: 'Invoice No.', value: code } : { label: 'Order No.', value: o.orderNumber }} badge={slip ? undefined : m.badge}
    facts={[['Invoice Date', code ? docDay(o.confirmedAt ?? o.placedAt) : 'On confirmation'], ['Order ID', `#${o.orderNumber}`], ['Order Date', docTime(o.placedAt)], slip ? ['Items to pack', String(count)] : ['Payment Status', m.status]]}
    parties={[{ heading: 'Shipped to', name: o.shipTo.name, lines: [...o.shipTo.lines, o.shipTo.phone] }, { heading: 'Delivery', name: o.shippingMethodName ?? 'Delivery', lines: [o.packagingName && `Packaging: ${o.packagingName}`, when, ...(extra ?? [])] }]}
    thanks={slip ? undefined : [`Thank you for choosing ${store.name}`, 'We can’t wait for you to try your new favourites.']}>
    <DocTable heads={[{ text: '#' }, { text: 'Product', wide: true }, { text: 'Qty', num: true }, ...(slip ? [] : [{ text: 'Unit price', num: true }, { text: 'Amount', num: true }])]} rows={o.items.map((i, n) => ({ key: i.id, cells: [String(n + 1).padStart(2, '0'), product(i), i.quantity, ...(slip ? [] : [docMoney(i.unitPrice), <b key="t">{docMoney(i.lineTotal)}</b>])] }))} />
    {slip ? <DocColumns left={o.customerNote ? notes : null} right={aside} /> : <DocColumns left={<><DocInfo title="Payment Information" rows={[['Payment Method', method]]} />{notes}</>} right={<DocTotals rows={rows} total={['Total', docMoney(o.outcomeTotal ?? o.grandTotal)]} bar={['Amount Paid', docMoney(m.paid)]} after={['Balance Due', docMoney(m.due)]} />} />}
  </Doc>;
}

/** Opens the print dialog once the fonts and pictures on the page have loaded (or 5 seconds have passed), so a saved PDF is never missing them. */
export async function printReady() {
  const pictures = [...document.querySelectorAll<HTMLImageElement>('.doc img')].map((i) => i.decode().catch(() => undefined));
  await Promise.race([Promise.all([document.fonts.ready, ...pictures]), new Promise((r) => setTimeout(r, 5000))]);
  window.print();
}
