import { PathaoError, PathaoTimeoutError } from './adapter.js';
import type { PathaoAdapter, PathaoAreaRow, PathaoCustomerSuccess, PathaoCityRow, PathaoOrderInfo, PathaoOrderInput, PathaoOrderResult, PathaoZoneRow } from './adapter.js';

export interface FakeBooking { input: PathaoOrderInput; info: PathaoOrderInfo }
/** What the next `createOrder` does instead of succeeding. `created: true` is a timeout after Pathao already made the order. */
export type FakeFailure = { kind: 'error'; message: string } | { kind: 'timeout'; created?: boolean };

/**
 * An in-memory Pathao for tests and local development (`PATHAO_DRIVER=fake`). It checks the same field limits Pathao documents,
 * so an invalid parcel fails here the way it would there. Tests steer it through `failNext`, `setStatus`, `cities`, `zones` and `areas`.
 */
export class FakePathaoAdapter implements PathaoAdapter {
  /** Every call made, in order: `createOrder:<merchantOrderId>`, `orderInfo:<id>`, `cities`, `zones:<id>`, `areas:<id>`. */
  readonly calls: string[] = [];
  readonly bookings = new Map<string, FakeBooking>();
  readonly failNext: FakeFailure[] = [];
  /** Zone lookups that fail with this message, by city id. */
  readonly failZones = new Map<number, string>();
  cities_: PathaoCityRow[] = [{ id: 1, name: 'Dhaka' }, { id: 2, name: 'Chattogram' }];
  zones_: Record<number, PathaoZoneRow[]> = { 1: [{ id: 10, name: 'Mirpur' }, { id: 11, name: 'Dhanmondi' }], 2: [{ id: 20, name: 'Kotwali' }] };
  areas_: Record<number, PathaoAreaRow[]> = {
    10: [{ id: 100, name: 'Mirpur 1', homeDeliveryAvailable: true, pickupAvailable: true }, { id: 101, name: 'Mirpur 10', homeDeliveryAvailable: true, pickupAvailable: false }],
    11: [{ id: 110, name: 'Dhanmondi 27', homeDeliveryAvailable: true, pickupAvailable: true }],
    20: [{ id: 200, name: 'Anderkilla', homeDeliveryAvailable: false, pickupAvailable: true }],
  };
  /** Starts at a thousand-block picked by the current second, so ids stay six digits and do not repeat across app instances sharing a database (a second test file in one run). shortcut: wraps after 1000 s, which only matters if a database outlives a run. */
  private seq = Math.floor(Date.now() / 1000) % 1000 * 1000;

  token() { return Promise.resolve('fake-token'); }
  configuredStore() { return Promise.reject(new PathaoError('The fake driver has no merchant account')); }
  cities() { this.calls.push('cities'); return Promise.resolve(this.cities_); }
  zones(cityId: number) {
    this.calls.push(`zones:${cityId}`);
    const failure = this.failZones.get(cityId);
    return failure ? Promise.reject(new PathaoError(failure)) : Promise.resolve(this.zones_[cityId] ?? []);
  }
  areas(zoneId: number) { this.calls.push(`areas:${zoneId}`); return Promise.resolve(this.areas_[zoneId] ?? []); }

  async createOrder(i: PathaoOrderInput): Promise<PathaoOrderResult> {
    this.calls.push(`createOrder:${i.merchantOrderId}`);
    const bad = this.invalid(i);
    if (bad) throw new PathaoError(bad);
    const failure = this.failNext.shift();
    if (failure?.kind === 'error') throw new PathaoError(failure.message);
    const consignmentId = `DL${String(++this.seq).padStart(6, '0')}FK`;
    if (!failure || failure.created) this.bookings.set(consignmentId, { input: i, info: { consignmentId, status: 'Pending', statusSlug: 'Pending', updatedAt: '2026-12-14 10:00:00', invoiceId: null } });
    if (failure) throw new PathaoTimeoutError('Pathao did not answer within 25 seconds');
    return { consignmentId, deliveryFee: '70' };
  }

  orderInfo(consignmentId: string): Promise<PathaoOrderInfo> {
    this.calls.push(`orderInfo:${consignmentId}`);
    const b = this.bookings.get(consignmentId);
    return b ? Promise.resolve(b.info) : Promise.reject(new PathaoError('Pathao does not know this consignment'));
  }

  /** Pathao's record per phone; an unknown phone has no parcels. Tests set entries, or a failure with `failSuccess`. */
  readonly success = new Map<string, PathaoCustomerSuccess>();
  failSuccess: string | null = null;
  customerSuccess(phone: string): Promise<PathaoCustomerSuccess> {
    this.calls.push(`customerSuccess:${phone}`);
    if (this.failSuccess) return Promise.reject(new PathaoError(this.failSuccess));
    return Promise.resolve(this.success.get(phone) ?? { total: 0, delivered: 0, rating: null });
  }

  /** Moves a booking on at "Pathao"; the next `orderInfo` shows it. */
  setStatus(consignmentId: string, status: string, statusSlug: string, updatedAt = '2026-12-15 11:00:00', invoiceId: string | null = null) {
    const b = this.bookings.get(consignmentId);
    if (!b) throw new Error(`No fake booking ${consignmentId}`);
    b.info = { consignmentId, status, statusSlug, updatedAt, invoiceId };
  }

  /** Pathao's documented limits (research/pathao-api.md): the first message that does not hold, or null. */
  private invalid(i: PathaoOrderInput) {
    if (i.recipientName.length < 3 || i.recipientName.length > 100) return 'The recipient name must be 3 to 100 characters';
    if (!/^01\d{9}$/.test(i.recipientPhone)) return 'The recipient phone must be 11 digits';
    if (i.recipientAddress.length < 10 || i.recipientAddress.length > 220) return 'The recipient address must be 10 to 220 characters';
    if (i.itemWeight < 0.5 || i.itemWeight > 10) return 'The item weight must be 0.5 to 10 kg';
    if (!Number.isInteger(i.amountToCollect) || i.amountToCollect < 0) return 'The amount to collect must be a whole number';
    return null;
  }
}
