import type { PurchaseStage } from '@roopelle/shared/enums';
import { TONE, type Tone } from './ui';

/** How each stage of a Purchase is named and coloured, on the list and the detail page. */
export const PURCHASE_STAGE: Record<PurchaseStage, { label: string; tone: Tone }> = {
  INVOICED: { label: 'Quotation', tone: 'info' },
  RECEIVED: { label: 'Pending QA', tone: 'warn' },
  QA_PASSED: { label: 'Ready for stock', tone: 'calm' },
  PAYMENT_PENDING: { label: 'Payment pending', tone: 'warn' },
  CLOSED: { label: 'Closed', tone: 'ok' },
  CANCELLED: { label: 'Cancelled', tone: 'muted' },
};
export function PurchaseBadge({ stage }: { stage: PurchaseStage }) { const s = PURCHASE_STAGE[stage]; return <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold whitespace-nowrap ${TONE[s.tone]}`}>{s.label}</span>; }
/** A Purchase has a quotation until its goods are in stock; from then on it has an invoice for what was accepted. */
export const purchaseDoc = (p: { status: string }) => (p.status === 'APPROVED' ? 'invoice' : 'quotation');
