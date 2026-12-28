import type { PurchaseStatus } from '@roopelle/shared/enums';
import { TONE, type Tone } from './ui';

/** How each step of a Purchase is named and coloured, on the list, the detail page and Purchase issues. */
export const PURCHASE_STATUS: Record<PurchaseStatus, { label: string; tone: Tone }> = {
  INVOICED: { label: 'Invoiced', tone: 'info' },
  RECEIVED: { label: 'Pending QA', tone: 'warn' },
  ON_HOLD: { label: 'On hold (damage)', tone: 'bad' },
  QA_PASSED: { label: 'Awaiting approval', tone: 'calm' },
  APPROVED: { label: 'Approved', tone: 'ok' },
  CANCELLED: { label: 'Cancelled', tone: 'muted' },
};
export function PurchaseBadge({ status }: { status: PurchaseStatus }) { const s = PURCHASE_STATUS[status]; return <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold whitespace-nowrap ${TONE[s.tone]}`}>{s.label}</span>; }
