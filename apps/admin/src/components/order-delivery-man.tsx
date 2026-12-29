'use client';
import { CUSTOM_DELIVERY_PROGRESS_STATUSES, type CustomDeliveryProgressStatus, type CustomDeliveryStatus } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { AssignablePartnerOptionDTO, CustomDeliveryManDTO, OrderMoneyDTO } from '@roopelle/shared';
import { ExternalLink, Phone, RefreshCw, Send, Trash2, Truck, UserCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { LockNote, useCutoffLock } from './cutoff';
import { useAdmin } from './shell';
import { Badge, TONE, date, label, useData, type Tone } from './ui';

type OutcomeMode = 'DELIVERED' | 'PARTIAL_DELIVERY' | 'RETURNED';
const MODES: [OutcomeMode, string][] = [
  ['DELIVERED', 'Delivered'],
  ['PARTIAL_DELIVERY', 'Partial delivery'],
  ['RETURNED', 'Returned'],
];
export const DELIVERY_STATUS_LABEL: Record<CustomDeliveryStatus, string> = {
  ASSIGNED: 'Assigned',
  PICKED_UP: 'Picked up',
  OUT_FOR_DELIVERY: 'Out for delivery',
  ON_HOLD: 'On hold',
  DELIVERY_FAILED: 'Delivery failed',
  DELIVERED: 'Delivered',
  PARTIAL_DELIVERY: 'Partial delivery',
  RETURNED: 'Returned',
};
export const deliveryStatusTone = (s: CustomDeliveryStatus): Tone => {
  if (s === 'DELIVERED') return 'ok';
  if (s === 'DELIVERY_FAILED' || s === 'RETURNED') return 'bad';
  if (s === 'ON_HOLD' || s === 'PARTIAL_DELIVERY') return 'warn';
  return 'info';
};
/** Pathao names a status "order.in-transit" in its callbacks and "In_Transit" elsewhere; both read "In transit". */
export const pathaoLabel = (s: string) => label(s.replace(/^order\./, '').replace(/-/g, '_'));
/** Where a Pathao parcel is now, linking to its tracking page. Nothing until it is booked. */
export function PathaoTag({ c, orderNumber }: { c: { state: string; pathaoStatus: string | null; trackingUrl: string | null } | null; /** Names the link where a page lists many orders. */ orderNumber?: string }) {
  if (c?.state !== 'BOOKED') return null;
  const s = (c.pathaoStatus ?? '').toLowerCase(); const tone: Tone = /fail|cancel|return/.test(s) ? 'bad' : /hold/.test(s) ? 'warn' : /delivered/.test(s) ? 'ok' : 'info';
  const cls = `inline-flex min-h-7 items-center gap-1.5 rounded-full px-3 text-sm font-semibold ${TONE[tone]}`; const text = `Pathao: ${c.pathaoStatus ? pathaoLabel(c.pathaoStatus) : 'Booked'}`;
  return c.trackingUrl ? <a href={c.trackingUrl} target="_blank" rel="noopener noreferrer" title="Open Pathao tracking" className={`${cls} hover:underline`}>{text}<ExternalLink size={13} aria-hidden className="shrink-0" /><span className="sr-only"> (track {orderNumber ?? 'the parcel'}, opens in a new tab)</span></a> : <span className={cls}>{text}</span>;
}
const why = (e: unknown) =>
  e instanceof RequestError
    ? (e.fields.partnerId ?? e.fields.name ?? e.fields.phone ?? e.fields.status ?? e.fields.cashCollected ?? e.fields.lines ?? e.fields.note ?? e.message)
    : e instanceof Error
      ? e.message
      : 'Something went wrong. Please try again.';

export interface DeliveryManOrderView {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  deliveryMan: CustomDeliveryManDTO | null;
  hasOpenHandover: boolean;
  consignment: {
    state: 'STARTED' | 'BOOKED' | 'FAILED' | 'TIMED_OUT';
    consignmentId: string | null;
    trackingUrl: string | null;
    pathaoStatus: string | null;
    failureReason: string | null;
    needsStaffCheck: boolean;
    staffCheckNote: string | null;
    deliveryFee: string | null;
    collectedAmount: string | null;
    bookedAt: string | null;
  } | null;
  cashCollected: string | null;
  money: OrderMoneyDTO;
  shippingAddress: {
    fullName: string;
    phone: string;
    line1: string;
    line2: string | null;
    area: string | null;
    city: string | null;
    district: string;
    postcode: string | null;
    policeStation: { name: string; pathaoCityId: number | null; pathaoZoneId: number | null } | null;
  } | null;
  items: { id: string; productName: string; variantName: string | null; quantity: number; keptQuantity: number | null }[];
}

interface PathaoAvailability {
  driver: 'fake' | 'http';
  missingConfig: string[];
}
interface PathaoSendResult {
  orderId: string;
  orderNumber: string | null;
  ok: boolean;
  consignmentId?: string;
  trackingUrl?: string;
  reason?: string;
}

/** With `initial` the outcome is already picked elsewhere: its fields show at once and Back calls `onCancel`. */
function OutcomeForm({
  order,
  change,
  initial,
  onCancel,
  onDone,
}: {
  order: DeliveryManOrderView;
  change: boolean;
  initial?: OutcomeMode;
  onCancel: () => void;
  onDone: () => Promise<void>;
}) {
  const { notify } = useAdmin();
  const cashFor = (m: OutcomeMode) => (m === 'DELIVERED' ? order.money.cashToCollect : m === 'RETURNED' || order.paymentStatus === 'PAID' ? '0' : '');
  const [mode, setMode] = useState<OutcomeMode | null>(initial ?? null);
  const [kept, setKept] = useState<Record<string, number>>(() =>
    Object.fromEntries(order.items.map((i) => [i.id, i.keptQuantity ?? i.quantity])),
  );
  const [cashIn, setCashIn] = useState(initial ? cashFor(initial) : '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const keptUnits = order.items.reduce((s, i) => s + (kept[i.id] ?? 0), 0);
  const ordered = order.items.reduce((s, i) => s + i.quantity, 0);
  const partialOk = keptUnits > 0 && keptUnits < ordered;

  const start = (m: OutcomeMode) => {
    setMode(m);
    setError('');
    setCashIn(cashFor(m));
  };
  const step = (id: string, by: number, max: number) => setKept((k) => ({ ...k, [id]: Math.min(max, Math.max(0, (k[id] ?? 0) + by)) }));

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mode) return;
    setBusy(true);
    setError('');
    try {
      await api(`/admin/orders/${order.id}/${change ? 'outcome/change' : 'outcome'}`, 'POST', {
        outcome: mode,
        cashCollected: mode === 'RETURNED' ? '0' : cashIn.trim(),
        ...(mode === 'PARTIAL_DELIVERY' && { lines: order.items.map((i) => ({ itemId: i.id, keptQuantity: kept[i.id] ?? 0 })) }),
        ...(note.trim() && { note: note.trim() }),
      });
      notify(change ? 'Delivery outcome updated' : 'Delivery outcome recorded');
      onCancel();
      await onDone();
    } catch (x) {
      setError(why(x));
      setBusy(false);
    }
  };

  if (!mode) {
    return (
      <div className="grid gap-2 sm:grid-cols-3">
        {MODES.map(([m, t]) => (
          <button key={m} type="button" className={`btn btn-sm min-h-10 ${m === 'DELIVERED' ? '' : 'btn-outline'}`} onClick={() => start(m)}>
            {t}
          </button>
        ))}
        {change && (
          <button type="button" className="btn btn-soft btn-sm sm:col-span-3" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    );
  }

  return (
    <form className="grid gap-3 rounded-2xl bg-tint p-4" onSubmit={send}>
      <p className="font-semibold text-ink">
        {change ? 'Change outcome to ' : ''}
        {MODES.find(([m]) => m === mode)?.[1]}
      </p>
      {mode === 'PARTIAL_DELIVERY' && (
        <>
          <p className="text-sm">Set how many of each item the customer kept. Refused items come back to the store.</p>
          <ul className="grid gap-2">
            {order.items.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0 text-sm">
                  {i.productName}
                  {i.variantName ? `, ${i.variantName}` : ''}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="btn btn-outline min-h-10 min-w-10 px-0"
                    aria-label={`Keep one fewer ${i.productName}`}
                    disabled={(kept[i.id] ?? 0) <= 0}
                    onClick={() => step(i.id, -1, i.quantity)}
                  >
                    −
                  </button>
                  <output className="w-16 text-center font-semibold text-ink" aria-label={`${i.productName} kept`}>
                    {kept[i.id] ?? 0} of {i.quantity}
                  </output>
                  <button
                    type="button"
                    className="btn btn-outline min-h-10 min-w-10 px-0"
                    aria-label={`Keep one more ${i.productName}`}
                    disabled={(kept[i.id] ?? 0) >= i.quantity}
                    onClick={() => step(i.id, 1, i.quantity)}
                  >
                    +
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {!partialOk && <p role="status" className="text-sm text-brand-dark">Keep at least one item and refuse at least one. Otherwise mark Delivered or Returned.</p>}
        </>
      )}
      {mode === 'RETURNED' && <p className="text-sm">Every item comes back to the store. Nothing is collected.</p>}
      {mode !== 'RETURNED' && (
        <div>
          <label className="label" htmlFor={`outcome-cash-${order.id}`}>Cash collected, ৳</label>
          <input id={`outcome-cash-${order.id}`} className="field" inputMode="decimal" autoComplete="off" required value={cashIn} onChange={(e) => setCashIn(e.target.value)} />
          <p className="mt-1 text-xs">
            {order.paymentStatus === 'PAID'
              ? 'Already paid online: collect nothing.'
              : mode === 'DELIVERED'
                ? `Expected cash to collect: ${formatBDT(order.money.cashToCollect)}.`
                : 'Enter the cash taken for the kept items, delivery and packaging charges.'}
          </p>
        </div>
      )}
      <div>
        <label className="label" htmlFor={`outcome-note-${order.id}`}>{change ? 'Reason for change' : 'Note (optional)'}</label>
        <input id={`outcome-note-${order.id}`} className="field" maxLength={500} required={change} minLength={change ? 3 : undefined} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {error && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-sm text-ink">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => (initial ? onCancel() : setMode(null))}>Back</button>
        <button type="submit" className="btn btn-sm" disabled={busy || (mode === 'PARTIAL_DELIVERY' && !partialOk)}>
          {change ? 'Update outcome' : 'Confirm outcome'}
        </button>
      </div>
    </form>
  );
}

/**
 * Unified Delivery & Dispatch section on Order Detail:
 * 1) Custom Delivery Man (existing Delivery partner or custom Name + Phone + Note) with live Delivery Status updates & direct delivery outcome.
 * 2) Direct Send to Pathao Courier from Order Detail (for Confirmed or Packed orders) with live status refresh and retry/clear-check.
 */
export function OrderDeliveryManSection({
  order,
  canEdit,
  canPathao,
  canUpdateOutcome,
  canChangeOutcome,
  onDone,
}: {
  order: DeliveryManOrderView;
  canEdit: boolean;
  canPathao: boolean;
  canUpdateOutcome: boolean;
  canChangeOutcome: boolean;
  onDone: () => Promise<void>;
}) {
  const { notify } = useAdmin();
  const { locked } = useCutoffLock();
  const dispatchLocked = locked('dispatch');
  const closed = ['REJECTED', 'CANCELLED', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'].includes(order.status);
  const editable = canEdit && order.status === 'PACKED';
  const hasActivePathao = !!order.consignment && ['STARTED', 'BOOKED', 'TIMED_OUT'].includes(order.consignment.state);
  const showPathaoTab = canPathao || !!order.consignment;

  const [tab, setTab] = useState<'custom' | 'pathao'>(order.consignment && !order.deliveryMan ? 'pathao' : 'custom');
  useEffect(() => {
    if (order.consignment && !order.deliveryMan) setTab('pathao');
    else if (!showPathaoTab) setTab('custom');
  }, [order.id, order.consignment, order.deliveryMan, showPathaoTab]);

  const partners = useData<AssignablePartnerOptionDTO[]>(editable ? '/admin/orders/delivery-partners' : null);
  const pathaoAvail = useData<PathaoAvailability>(canPathao && tab === 'pathao' ? '/admin/pathao/availability' : null);

  const cur = order.deliveryMan;
  const [mode, setMode] = useState<'partner' | 'custom'>(cur?.custom ? 'custom' : 'partner');
  const [partnerId, setPartnerId] = useState(cur?.partnerId ?? '');
  const [name, setName] = useState(cur?.custom ? cur.name : '');
  const [phone, setPhone] = useState(cur?.phone ?? '');
  const [note, setNote] = useState(cur?.note ?? '');
  const [smsOnAssign, setSmsOnAssign] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [deliveryStatus, setDeliveryStatus] = useState<CustomDeliveryProgressStatus>(
    cur?.status && (CUSTOM_DELIVERY_PROGRESS_STATUSES as readonly string[]).includes(cur.status)
      ? (cur.status as CustomDeliveryProgressStatus)
      : order.status === 'HANDED_OVER'
        ? 'OUT_FOR_DELIVERY'
        : 'ASSIGNED',
  );
  const [picked, setPicked] = useState<OutcomeMode | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [smsOnStatus, setSmsOnStatus] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState('');

  const [editingOutcome, setEditingOutcome] = useState(false);

  const [pathaoBusy, setPathaoBusy] = useState<'send' | 'resync' | 'clear' | null>(null);
  const [pathaoError, setPathaoError] = useState('');
  const [clearNote, setClearNote] = useState('');

  useEffect(() => {
    setMode(cur?.custom ? 'custom' : 'partner');
    setPartnerId(cur?.partnerId ?? '');
    setName(cur?.custom ? cur.name : '');
    setPhone(cur?.phone ?? '');
    setNote(cur?.note ?? '');
    setSmsOnAssign(false);
    setError('');
    setDeliveryStatus(
      cur?.status && (CUSTOM_DELIVERY_PROGRESS_STATUSES as readonly string[]).includes(cur.status)
        ? (cur.status as CustomDeliveryProgressStatus)
        : order.status === 'HANDED_OVER'
          ? 'OUT_FOR_DELIVERY'
          : 'ASSIGNED',
    );
    setPicked(null);
    setStatusNote('');
    setSmsOnStatus(false);
    setStatusError('');
  }, [cur?.partnerId, cur?.name, cur?.phone, cur?.note, cur?.custom, cur?.status, order.id, order.status]);

  const selectedPartner = (partners.data ?? []).find((p) => p.id === partnerId) ?? null;
  const showDeliveryStatusControls = canEdit && !!cur && !closed && !hasActivePathao;
  // The status list offers the outcomes itself, so the separate section is only for orders without that list.
  const showOutcome = order.status === 'HANDED_OVER' && canUpdateOutcome && !(showDeliveryStatusControls && tab === 'custom');
  const showChangeOutcome = ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'].includes(order.status) && canChangeOutcome;

  if (!editable && !cur && !showPathaoTab && !showOutcome && !showChangeOutcome) return null;

  const saveDeliveryMan = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (mode === 'partner' && !partnerId) {
      setError('Choose a Delivery partner, or switch to Custom delivery man.');
      return;
    }
    if (mode === 'custom' && !name.trim()) {
      setError('Enter the delivery man name.');
      return;
    }
    setBusy(true);
    try {
      await api(`/admin/orders/${order.id}/delivery-man`, 'PUT', {
        partnerId: mode === 'partner' ? partnerId : null,
        name: mode === 'custom' ? name.trim() : null,
        phone: phone.trim() || null,
        note: note.trim() || null,
        notifyCustomer: smsOnAssign,
      });
      notify(smsOnAssign ? 'Delivery man assigned and customer notified' : 'Delivery man saved');
      await onDone();
    } catch (x) {
      setError(why(x));
    } finally {
      setBusy(false);
    }
  };

  const removeDeliveryMan = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/admin/orders/${order.id}/delivery-man`, 'PUT', { partnerId: null, name: null, phone: null, note: null, notifyCustomer: false });
      notify('Delivery man removed');
      await onDone();
    } catch (x) {
      setError(why(x));
    } finally {
      setBusy(false);
    }
  };

  const updateStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusBusy(true);
    setStatusError('');
    try {
      await api(`/admin/orders/${order.id}/delivery-status`, 'PATCH', {
        status: deliveryStatus,
        note: statusNote.trim() || undefined,
        notifyCustomer: smsOnStatus,
      });
      setStatusNote('');
      notify(`Delivery status updated to ${DELIVERY_STATUS_LABEL[deliveryStatus]}`);
      await onDone();
    } catch (x) {
      setStatusError(why(x));
    } finally {
      setStatusBusy(false);
    }
  };

  const sendToPathao = async () => {
    setPathaoBusy('send');
    setPathaoError('');
    try {
      const res = await api<PathaoSendResult>(`/admin/pathao/orders/${order.id}/send`, 'POST', {});
      if (res.ok) notify(`Sent to Pathao (${res.consignmentId})`);
      else setPathaoError(res.reason ?? 'Could not send to Pathao');
      await onDone();
    } catch (x) {
      setPathaoError(why(x));
    } finally {
      setPathaoBusy(null);
    }
  };

  const resyncPathao = async () => {
    setPathaoBusy('resync');
    setPathaoError('');
    try {
      const res = await api<{ changed: boolean; from: string; to: string }>(`/admin/pathao/orders/${order.id}/resync`, 'POST', {});
      notify(res.changed ? `Pathao status updated: ${pathaoLabel(res.to)}` : 'Pathao status is up to date');
      await onDone();
    } catch (x) {
      setPathaoError(why(x));
    } finally {
      setPathaoBusy(null);
    }
  };

  const clearPathaoCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    setPathaoBusy('clear');
    setPathaoError('');
    try {
      await api(`/admin/pathao/orders/${order.id}/clear-check`, 'POST', { note: clearNote.trim() || undefined });
      setClearNote('');
      notify('Pathao check cleared');
      await onDone();
    } catch (x) {
      setPathaoError(why(x));
    } finally {
      setPathaoBusy(null);
    }
  };

  const availStatusOptions = CUSTOM_DELIVERY_PROGRESS_STATUSES.filter((s) => {
    if (order.status === 'HANDED_OVER') return s !== 'ASSIGNED';
    return true;
  });

  const handsOver = order.status === 'PACKED' && deliveryStatus !== 'ASSIGNED';

  const c = order.consignment;
  const pathaoBookable = canPathao && order.status === 'PACKED' && !order.hasOpenHandover && (!c || c.state === 'FAILED');
  const pathaoUnavailable = (pathaoAvail.data?.missingConfig.length ?? 0) > 0;
  const ship = order.shippingAddress;
  const shipText = ship ? [ship.line1, ship.line2, ship.area, ship.city, ship.district, ship.postcode].filter(Boolean).join(', ') : '';
  const mapped = !!(ship?.policeStation?.pathaoCityId && ship.policeStation.pathaoZoneId);

  return (
    <section className="panel">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg">
          <Truck size={18} aria-hidden />
          Delivery &amp; dispatch
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {cur?.status && (
            <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-xs font-semibold ${TONE[deliveryStatusTone(cur.status)]}`}>
              {DELIVERY_STATUS_LABEL[cur.status]}
            </span>
          )}
          <PathaoTag c={c} />
        </div>
      </div>
      {order.status === 'PACKED' && <p className="mb-4">The order is packed. {showPathaoTab ? 'Give it to a delivery man or send it with Pathao.' : 'Give it to a delivery man.'}</p>}

      {showPathaoTab && (
        <div role="tablist" aria-label="Delivery method" className="mb-4 flex flex-wrap gap-2 border-b border-line pb-3">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'custom'}
            className={`btn btn-sm ${tab === 'custom' ? '' : 'btn-soft'}`}
            onClick={() => setTab('custom')}
          >
            <UserCheck size={15} aria-hidden />
            Custom delivery man
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'pathao'}
            className={`btn btn-sm ${tab === 'pathao' ? '' : 'btn-soft'}`}
            onClick={() => setTab('pathao')}
          >
            <Send size={15} aria-hidden />
            Pathao courier
          </button>
        </div>
      )}

      {tab === 'custom' && (
        <>
          {cur && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-tint p-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold text-ink">{cur.name}</p>
                  <span className={`inline-flex min-h-6 items-center rounded-full px-2.5 text-xs font-semibold ${cur.custom ? TONE.info : TONE.ok}`}>
                    {cur.custom ? 'Custom' : cur.partner?.kind === 'COURIER' ? 'Courier partner' : 'In-house partner'}
                  </span>
                </div>
                {cur.phone && (
                  <a href={`tel:${cur.phone}`} className="inline-flex items-center gap-1.5 text-sm hover:text-brand">
                    <Phone size={14} aria-hidden />
                    {cur.phone}
                  </a>
                )}
                {cur.note && <p className="mt-1 text-sm">{cur.note}</p>}
              </div>
              {editable && (
                <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void removeDeliveryMan()}>
                  <Trash2 size={15} aria-hidden />
                  Remove
                </button>
              )}
            </div>
          )}

          {editable && !hasActivePathao && (
            <form className="grid gap-3" onSubmit={saveDeliveryMan}>
              <div role="radiogroup" aria-label="Delivery man source" className="flex flex-wrap gap-2">
                {(
                  [
                    ['custom', 'Custom delivery man'],
                    ['partner', 'Existing delivery partner'],
                  ] as const
                ).map(([val, text]) => (
                  <button
                    key={val}
                    type="button"
                    role="radio"
                    aria-checked={mode === val}
                    className={`btn btn-sm ${mode === val ? '' : 'btn-soft'}`}
                    onClick={() => {
                      setMode(val);
                      setError('');
                      if (val === 'partner' && partnerId) {
                        const p = (partners.data ?? []).find((x) => x.id === partnerId);
                        if (p?.phone) setPhone(p.phone);
                      }
                    }}
                  >
                    {text}
                  </button>
                ))}
              </div>

              {mode === 'partner' ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor={`dm-partner-${order.id}`}>Delivery partner</label>
                    <select
                      id={`dm-partner-${order.id}`}
                      className="field"
                      value={partnerId}
                      onChange={(e) => {
                        const id = e.target.value;
                        setPartnerId(id);
                        const p = (partners.data ?? []).find((x) => x.id === id);
                        setPhone(p?.phone ?? '');
                      }}
                    >
                      <option value="">Choose a Delivery partner</option>
                      {(partners.data ?? []).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.kind === 'COURIER' ? 'Courier' : 'In-house'})
                        </option>
                      ))}
                    </select>
                    {partners.data && partners.data.length === 0 && (
                      <p className="mt-1 text-xs">No active Delivery partners yet. Switch to Custom delivery man.</p>
                    )}
                  </div>
                  <div>
                    <label className="label" htmlFor={`dm-partner-phone-${order.id}`}>Phone (optional override)</label>
                    <input
                      id={`dm-partner-phone-${order.id}`}
                      className="field"
                      type="tel"
                      maxLength={30}
                      placeholder={selectedPartner?.phone ?? '01XXXXXXXXX'}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                    />
                  </div>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor={`dm-name-${order.id}`}>Delivery man name</label>
                    <input
                      id={`dm-name-${order.id}`}
                      className="field"
                      maxLength={120}
                      placeholder="e.g. Rahim"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor={`dm-phone-${order.id}`}>Phone (optional)</label>
                    <input
                      id={`dm-phone-${order.id}`}
                      className="field"
                      type="tel"
                      maxLength={30}
                      placeholder="01XXXXXXXXX"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="label" htmlFor={`dm-note-${order.id}`}>Delivery note (optional)</label>
                <input
                  id={`dm-note-${order.id}`}
                  className="field"
                  maxLength={500}
                  placeholder="Any instructions or vehicle details"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>

              <label className="flex min-h-10 items-center gap-3 text-sm">
                <input type="checkbox" className="check" checked={smsOnAssign} onChange={(e) => setSmsOnAssign(e.target.checked)} />
                Send SMS to customer with delivery man name and phone
              </label>

              {error && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-sm text-ink">{error}</p>}

              <div className="flex flex-wrap gap-2">
                <button type="submit" className="btn btn-soft" disabled={busy || dispatchLocked}>
                  <UserCheck size={16} aria-hidden />
                  {cur ? 'Update delivery man' : 'Assign delivery man'}
                </button>
              </div>
              <LockNote scope="dispatch" />
            </form>
          )}

          {showDeliveryStatusControls && cur && (
            <div className="mt-4 grid gap-3 border-t border-line pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold text-ink">Delivery status</h3>
                {cur.status && (
                  <span className={`inline-flex min-h-6 items-center rounded-full px-2.5 text-xs font-semibold ${TONE[deliveryStatusTone(cur.status)]}`}>
                    Now: {DELIVERY_STATUS_LABEL[cur.status]}
                  </span>
                )}
              </div>
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="label" htmlFor={`ds-select-${order.id}`}>Status</label>
                      <select
                        id={`ds-select-${order.id}`}
                        className="field"
                        value={picked ?? deliveryStatus}
                        aria-describedby={canUpdateOutcome && order.status !== 'HANDED_OVER' ? `ds-hint-${order.id}` : undefined}
                        onChange={(e) => {
                          const outcome = MODES.find(([m]) => m === e.target.value)?.[0] ?? null;
                          setPicked(outcome);
                          setStatusError('');
                          if (!outcome) setDeliveryStatus(e.target.value as CustomDeliveryProgressStatus);
                        }}
                      >
                        {availStatusOptions.map((st) => (
                          <option key={st} value={st}>
                            {DELIVERY_STATUS_LABEL[st]}
                          </option>
                        ))}
                        {canUpdateOutcome && MODES.map(([m, t]) => <option key={m} value={m} disabled={order.status !== 'HANDED_OVER'}>{t}</option>)}
                      </select>
                      {canUpdateOutcome && order.status !== 'HANDED_OVER' && (
                        <p id={`ds-hint-${order.id}`} className="mt-1 text-xs">To choose Delivered, Partial delivery or Returned, first update the status to Picked up or Out for delivery.</p>
                      )}
                    </div>
                    {!picked && (
                      <div>
                        <label className="label" htmlFor={`ds-note-${order.id}`}>Status note (optional)</label>
                        <input
                          id={`ds-note-${order.id}`}
                          form={`ds-form-${order.id}`}
                          className="field"
                          maxLength={500}
                          placeholder="e.g. Left warehouse / customer asked for evening"
                          value={statusNote}
                          onChange={(e) => setStatusNote(e.target.value)}
                        />
                      </div>
                    )}
                  </div>
                  {picked ? (
                    <OutcomeForm key={picked} order={order} change={false} initial={picked} onCancel={() => setPicked(null)} onDone={onDone} />
                  ) : (
                    <form id={`ds-form-${order.id}`} className="grid gap-3" onSubmit={updateStatus}>
                      {handsOver && (
                        <p className="text-xs">
                          Setting <b>{DELIVERY_STATUS_LABEL[deliveryStatus]}</b> will automatically mark this order as <b>Handed over</b> to {cur.name} (without needing a barcode Handover).
                        </p>
                      )}
                      <label className="flex min-h-10 items-center gap-3 text-sm">
                        <input type="checkbox" className="check" checked={smsOnStatus} onChange={(e) => setSmsOnStatus(e.target.checked)} />
                        Notify customer via SMS (includes delivery man name and phone)
                      </label>
                      {statusError && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-sm text-ink">{statusError}</p>}
                      <div>
                        <button type="submit" className="btn btn-sm" disabled={statusBusy || (handsOver && dispatchLocked)}>
                          <Send size={15} aria-hidden />
                          Update delivery status
                        </button>
                      </div>
                      {handsOver && <LockNote scope="dispatch" />}
                    </form>
                  )}
                </>
            </div>
          )}
        </>
      )}

      {tab === 'pathao' && showPathaoTab && (
        <div className="grid gap-3">
          {pathaoAvail.data?.driver === 'fake' && (
            <p role="status" className={`rounded-2xl p-3 text-sm ${TONE.warn}`}>
              <b>Test mode.</b> Pathao is using the built-in test driver; bookings will not reach live Pathao servers.
            </p>
          )}
          {pathaoUnavailable && (
            <p role="alert" className={`rounded-2xl p-3 text-sm ${TONE.warn}`}>
              <b>Pathao is not configured.</b> Missing: {pathaoAvail.data?.missingConfig.join(', ')}.
            </p>
          )}

          {c && (
            <div className="rounded-2xl bg-tint p-4">
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt>Booking</dt>
                  <dd className="mt-1"><Badge value={c.state} /></dd>
                </div>
                <div>
                  <dt>Pathao status</dt>
                  <dd className="mt-1 font-semibold text-ink">{c.pathaoStatus ? pathaoLabel(c.pathaoStatus) : '—'}</dd>
                </div>
                <div>
                  <dt>Consignment</dt>
                  <dd className="mt-1 break-words font-semibold text-ink">
                    {c.consignmentId ? (
                      c.trackingUrl ? (
                        <a href={c.trackingUrl} target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-2">
                          {c.consignmentId}
                        </a>
                      ) : (
                        c.consignmentId
                      )
                    ) : (
                      '—'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Delivery fee</dt>
                  <dd className="mt-1 text-ink">{c.deliveryFee ? formatBDT(c.deliveryFee) : '—'}</dd>
                </div>
                <div>
                  <dt>Cash collected</dt>
                  <dd className="mt-1 text-ink">{c.collectedAmount ? formatBDT(c.collectedAmount) : '—'}</dd>
                </div>
                <div>
                  <dt>Booked at</dt>
                  <dd className="mt-1 text-ink">{c.bookedAt ? date(c.bookedAt) : '—'}</dd>
                </div>
              </dl>
              {c.failureReason && <p className="mt-3 text-sm text-brand-dark">{c.failureReason}</p>}
              {c.needsStaffCheck && (
                <p role="alert" className={`mt-3 rounded-xl p-3 text-sm ${TONE.warn}`}>
                  <b>Needs a check.</b> {c.staffCheckNote ?? 'Check this order in the Pathao merchant panel before retrying.'}
                </p>
              )}

              {canPathao && c.state === 'BOOKED' && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="btn btn-outline btn-sm" disabled={pathaoBusy !== null || pathaoUnavailable} onClick={() => void resyncPathao()}>
                    <RefreshCw size={15} aria-hidden />
                    {pathaoBusy === 'resync' ? 'Refreshing…' : 'Refresh Pathao status'}
                  </button>
                </div>
              )}

              {canPathao && (c.needsStaffCheck || c.state === 'TIMED_OUT') && (
                <form className="mt-3 grid gap-2 border-t border-line pt-3" onSubmit={clearPathaoCheck}>
                  <label className="label" htmlFor={`pathao-clear-${order.id}`}>Clear check note (optional)</label>
                  <div className="flex flex-wrap gap-2">
                    <input
                      id={`pathao-clear-${order.id}`}
                      className="field flex-1"
                      maxLength={500}
                      placeholder="Checked Pathao panel — no booking found"
                      value={clearNote}
                      onChange={(e) => setClearNote(e.target.value)}
                    />
                    <button type="submit" className="btn btn-outline btn-sm" disabled={pathaoBusy !== null}>
                      {pathaoBusy === 'clear' ? 'Clearing…' : 'Clear check'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {(!c || c.state === 'FAILED') && (
            <div className="grid gap-3 rounded-2xl border border-line p-4">
              {ship ? (
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt>Recipient</dt>
                    <dd className="font-semibold text-ink">{ship.fullName} · {ship.phone}</dd>
                  </div>
                  <div>
                    <dt>Cash to collect</dt>
                    <dd className="font-semibold text-ink">{order.paymentStatus === 'PAID' ? 'Paid (৳0.00)' : formatBDT(order.money.cashToCollect)}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt>Shipping address</dt>
                    <dd className="text-ink">{shipText}</dd>
                    {ship.policeStation && (
                      <p className="mt-0.5 text-xs">
                        {mapped ? `${ship.policeStation.name}: Pathao area mapped` : `${ship.policeStation.name}: no Pathao area mapped (Pathao will resolve from address text)`}
                      </p>
                    )}
                  </div>
                </dl>
              ) : (
                <p className="text-sm text-brand-dark">This order has no shipping address.</p>
              )}

              {order.hasOpenHandover && <p className="text-sm text-brand-dark">This order is currently in an open Handover. Remove it from the Handover before sending to Pathao.</p>}
              {pathaoBookable && (
                <p className="text-xs">Sending to Pathao books the parcel, marks this order Handed over and sends the customer the tracking link.</p>
              )}
              {pathaoBookable && cur && (
                <p className="text-xs">Note: Sending to Pathao will replace the assigned delivery man ({cur.name}) with Pathao courier.</p>
              )}

              {pathaoError && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-sm text-ink">{pathaoError}</p>}

              {pathaoBookable && (
                <div>
                  <button type="button" className="btn" disabled={pathaoBusy !== null || pathaoUnavailable || !ship || dispatchLocked} onClick={() => void sendToPathao()}>
                    <Send size={16} aria-hidden />
                    {pathaoBusy === 'send' ? 'Sending to Pathao…' : c?.state === 'FAILED' ? 'Retry send to Pathao' : 'Send to Pathao'}
                  </button>
                  <div className="mt-2"><LockNote scope="dispatch" /></div>
                </div>
              )}
            </div>
          )}

          {pathaoError && c && c.state !== 'FAILED' && (
            <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-sm text-ink">{pathaoError}</p>
          )}
        </div>
      )}

      {showOutcome && (
        <div className="mt-4 border-t border-line pt-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-ink">Record delivery outcome</h3>
            <span className="text-sm">
              Cash to collect: <b className="text-ink">{order.paymentStatus === 'PAID' ? 'Paid' : formatBDT(order.money.cashToCollect)}</b>
            </span>
          </div>
          <OutcomeForm order={order} change={false} onCancel={() => {}} onDone={onDone} />
        </div>
      )}

      {showChangeOutcome && (
        <div className="mt-4 border-t border-line pt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-ink">Delivery outcome</h3>
              <Badge value={order.status} />
            </div>
            {order.cashCollected !== null && (
              <span className="text-sm">
                Cash collected: <b className="text-ink">{formatBDT(order.cashCollected)}</b>
              </span>
            )}
          </div>
          {editingOutcome ? (
            <OutcomeForm order={order} change={true} onCancel={() => setEditingOutcome(false)} onDone={onDone} />
          ) : (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditingOutcome(true)}>
              Change outcome
            </button>
          )}
        </div>
      )}
    </section>
  );
}
