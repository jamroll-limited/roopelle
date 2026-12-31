'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { PurchaseDetailDTO } from '@roopelle/shared';
import { Doc, DocColumns, docDay, DocInfo, docMoney, DocNotes, DocTable, DocTotals, type DocTone } from '@roopelle/shared/document';
import { fromMinor, toMinor } from '@roopelle/shared/money';
import Link from 'next/link';
import { purchaseDoc } from './purchase-status';
import { docLogo, PrintButton, useDocStore } from './document';
import { Denied, money } from './purchases';
import { useAdmin } from './shell';
import { Head, label, State, useData } from './ui';

/** Nothing is owed before the goods are in stock, so until then it is a quotation without a payment status. */
function standing(p: PurchaseDetailDTO): { text: string; tone: DocTone } | undefined {
  if (p.status === 'CANCELLED') return { text: 'Cancelled', tone: 'bad' };
  if (p.status !== 'APPROVED') return undefined;
  return p.stage === 'CLOSED' ? { text: 'Paid', tone: 'ok' } : money(p.paid) > 0 ? { text: 'Partly paid', tone: 'warn' } : { text: 'Unpaid', tone: 'warn' };
}

/** The quotation of one Purchase, with everything ordered; once its goods are in stock, the invoice, with the accepted units only. For the Supplier and the store's own records. The Purchase's note is for staff, so it is not printed. Prices need Product cost. */
export function PurchasePrint({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.PURCHASE_VIEW); const r = useData<PurchaseDetailDTO>(allowed ? `/admin/purchases/${id}` : null); const store = useDocStore(); const p = r.data;
  if (!allowed) return <Denied title="Purchase invoice" what="see purchases" />;
  const cost = can(P.PRODUCT_COST); const doc = p ? purchaseDoc(p) : 'invoice'; const invoice = doc === 'invoice'; const title = `Purchase ${doc} ${p?.purchaseNumber ?? ''}`;
  // The invoice lists what was accepted; the quotation what was ordered.
  const lines = (p?.lines ?? []).map((l) => { const units = l.quantity - (invoice ? l.damagedQuantity : 0); return { ...l, units, amount: l.unitCost ? fromMinor(toMinor(l.unitCost) * units) : null }; }).filter((l) => l.units > 0);
  const units = lines.reduce((n, l) => n + l.units, 0); const damaged = invoice ? (p?.lines ?? []).filter((l) => l.damagedQuantity > 0) : [];
  return <State {...r}>{p && <>
    <div className="no-print"><Head title={title}><Link href={`/purchases/${p.id}`} className="btn btn-outline btn-sm">Back</Link><PrintButton disabled={!store} /></Head></div>
    {store && <Doc logo={docLogo} store={store} label={title} title={invoice ? 'Purchase Invoice' : 'Purchase Quotation'} number={{ label: invoice ? 'Invoice No.' : 'Quotation No.', value: p.purchaseNumber }} badge={standing(p)}
      facts={[[invoice ? 'Invoice Date' : 'Quotation Date', docDay(invoice && p.approvedAt ? p.approvedAt : p.purchasedAt)], ['Supplier Invoice No.', p.invoiceNo || '—'], ['Products', String(lines.length)], ['Total Units', units.toLocaleString('en')]]}
      parties={[{ heading: 'Supplier', name: p.supplier.name, lines: [p.supplier.ownerName, p.supplier.address, p.supplier.phone] }, { heading: 'Purchased by', name: store.name, lines: [store.address, store.phone, p.createdByName && `Entered by: ${p.createdByName}`] }]}
      thanks={[`Thank you for working with ${store.name}`, `Please keep this ${doc} for your records.`]}>
      {p.status === 'CANCELLED' && <p className="doc-alert"><b>This purchase was cancelled{p.cancelledAt && ` on ${docDay(p.cancelledAt)}`}.</b> Nothing is owed for it.</p>}
      <DocTable heads={[{ text: '#' }, { text: 'Product', wide: true }, { text: 'Expiry' }, { text: 'Qty', num: true }, ...(cost ? [{ text: 'Unit cost', num: true }, { text: 'Amount', num: true }] : [])]}
        rows={lines.map((l, n) => ({ key: l.id, cells: [String(n + 1).padStart(2, '0'), <span key="p" className="doc-product"><span>{l.productName}{l.variantName && ` (${l.variantName})`}<small>{[l.sku && `SKU ${l.sku}`, `Batch ${l.batchCode}`].filter(Boolean).join(' · ')}</small></span></span>,
          <span key="e" className="whitespace-nowrap">{l.expiresAt ? docDay(l.expiresAt) : '—'}</span>, l.units, ...(cost ? [l.unitCost ? docMoney(l.unitCost) : '—', <b key="t">{l.amount ? docMoney(l.amount) : '—'}</b>] : [])] }))} />
      <DocColumns left={<>{p.payments.length > 0 && <DocInfo title="Payments" rows={p.payments.map((x) => [`${docDay(x.paidAt)}, ${label(x.method)}${x.reference ? ` (${x.reference})` : ''}`, docMoney(x.amount)])} />}
        {damaged.length > 0 && <DocNotes>{damaged.map((l) => <p key={l.id}>{l.productName}{l.variantName && ` (${l.variantName})`}: {l.damagedQuantity} of {l.quantity} damaged, not accepted and not charged.</p>)}</DocNotes>}
        {!invoice && p.status !== 'CANCELLED' && <DocNotes><p>Only products that pass our quality check are accepted and paid for. The invoice follows after the check.</p></DocNotes>}</>}
        right={invoice ? <DocTotals rows={[]} total={['Total', docMoney(p.total)]} bar={['Amount Paid', docMoney(p.paid)]} after={['Balance Due', docMoney(p.balance)]} /> : <DocTotals rows={[]} total={['Total', docMoney(p.orderedTotal)]} />} />
    </Doc>}
  </>}</State>;
}
