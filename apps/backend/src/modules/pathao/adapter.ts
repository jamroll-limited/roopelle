/**
 * Every call to Pathao goes through `PathaoAdapter`. `HttpPathaoAdapter` talks to Pathao's merchant API
 * (docs/admin-upgrade/research/pathao-api.md); `FakePathaoAdapter` (fake-adapter.ts) keeps everything in memory for tests.
 * The service picks one by `PATHAO_DRIVER`. Credentials come from configuration only.
 */

/** Pathao answered, and the answer was a refusal or an error (bad address, wrong credentials, unknown consignment). */
export class PathaoError extends Error {}
/** No usable answer: timeout, network failure, 5xx or unreadable success. A booking that ends this way may or may not exist at Pathao. */
export class PathaoTimeoutError extends Error {}

export interface PathaoCityRow { id: number; name: string }
export interface PathaoZoneRow { id: number; name: string }
export interface PathaoAreaRow { id: number; name: string; homeDeliveryAvailable: boolean; pickupAvailable: boolean }

/** One parcel for `POST /orders`. City, zone and area are left out (never null) unless the Police station is mapped. */
export interface PathaoOrderInput {
  merchantOrderId: string;
  recipientName: string;
  /** 11 digits, 01XXXXXXXXX. */
  recipientPhone: string;
  recipientAddress: string;
  recipientCity?: number;
  recipientZone?: number;
  recipientArea?: number;
  itemQuantity: number;
  /** Kilograms, 0.5 to 10. */
  itemWeight: number;
  /** Whole taka the rider collects; 0 when nothing is due. */
  amountToCollect: number;
  itemDescription?: string;
}
export interface PathaoOrderResult { consignmentId: string; deliveryFee: string | null }
export interface PathaoOrderInfo {
  consignmentId: string;
  /** Pathao's text status, e.g. "Pending". */
  status: string;
  /** Pathao's status slug; its format differs from the webhook's (docs sample: `Pending`). */
  statusSlug: string;
  /** Local time of Bangladesh, `YYYY-MM-DD HH:mm:ss`. */
  updatedAt: string;
  invoiceId: string | null;
}

export interface PathaoAdapter {
  /** A valid access token: issued with the password grant, renewed with the refresh grant. */
  token(): Promise<string>;
  /** Only the configured pickup store, never the rest of the merchant account. */
  configuredStore(): Promise<{ name: string; active: boolean } | null>;
  cities(): Promise<PathaoCityRow[]>;
  zones(cityId: number): Promise<PathaoZoneRow[]>;
  areas(zoneId: number): Promise<PathaoAreaRow[]>;
  /** One `POST /orders`. Throws PathaoError when Pathao refuses and PathaoTimeoutError when the outcome is unknown. */
  createOrder(input: PathaoOrderInput): Promise<PathaoOrderResult>;
  /** `GET /orders/{consignment_id}/info`. */
  orderInfo(consignmentId: string): Promise<PathaoOrderInfo>;
  /** Pathao's record of a recipient phone across every merchant. An undocumented merchant-panel endpoint, so it may change without notice. */
  customerSuccess(phone: string): Promise<PathaoCustomerSuccess>;
}
/** Parcels Pathao has finished for one phone number: `delivered` out of `total`, and Pathao's own verdict, e.g. `excellent_customer`. */
export interface PathaoCustomerSuccess { total: number; delivered: number; rating: string | null }
/** The merchant panel's own API: it has the customer success check that the documented API lacks. */
export const PATHAO_PANEL_URL = 'https://merchant.pathao.com/api/v1';

/**
 * The page a Customer opens with the SMS link: Pathao's public tracking page takes the consignment ID and the recipient's phone.
 * [UNVERIFIED] the query string is the one Pathao's own WooCommerce plugin links to; Pathao documents the page, not the URL format.
 */
export const trackingUrl = (consignmentId: string, phone: string) => `https://merchant.pathao.com/tracking?consignment_id=${encodeURIComponent(consignmentId)}&phone=${encodeURIComponent(phone)}`;

export interface PathaoCredentials {
  baseUrl?: string; clientId?: string; clientSecret?: string; username?: string; password?: string; storeId?: number;
}
const REQUIRED: [keyof PathaoCredentials, string][] = [['baseUrl', 'PATHAO_BASE_URL'], ['clientId', 'PATHAO_CLIENT_ID'], ['clientSecret', 'PATHAO_CLIENT_SECRET'], ['username', 'PATHAO_USERNAME'], ['password', 'PATHAO_PASSWORD'], ['storeId', 'PATHAO_STORE_ID']];
/** The configuration keys that are still empty, by name only. */
export const missingPathaoConfig = (c: PathaoCredentials) => REQUIRED.filter(([k]) => !c[k]).map(([, name]) => name);

const API = '/aladdin/api/v1';
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** Pathao's error body: `message`, plus a `field: [messages]` map on 422. Never echoes anything we sent. */
function failure(status: number, json: unknown) {
  const j = obj(json);
  const fields = Object.values(obj(j.errors)).flat().filter((m): m is string => typeof m === 'string');
  return [text(j.message), ...fields].filter(Boolean).join(' ').slice(0, 400) || `Pathao answered HTTP ${status}`;
}

export class HttpPathaoAdapter implements PathaoAdapter {
  private session?: { access: string; refresh: string; expiresAt: number };
  private pending?: Promise<string>;
  constructor(private readonly creds: PathaoCredentials) {}

  private need() {
    const missing = missingPathaoConfig(this.creds);
    if (missing.length) throw new PathaoError(`Pathao is not configured: set ${missing.join(', ')}`);
    return this.creds as Required<PathaoCredentials>;
  }

  private async send(method: 'GET' | 'POST', path: string, o: { body?: unknown; token?: string; timeoutMs: number }) {
    const c = this.need();
    let res: Response;
    try {
      res = await fetch(`${c.baseUrl.replace(/\/+$/, '')}${API}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal: AbortSignal.timeout(o.timeoutMs),
      });
    } catch (e) {
      const timedOut = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
      throw new PathaoTimeoutError(timedOut ? `Pathao did not answer within ${Math.round(o.timeoutMs / 1000)} seconds` : `Could not reach Pathao: ${(e as Error).message}`);
    }
    return { status: res.status, json: (await res.json().catch(() => null)) as unknown };
  }

  private async grant(body: Record<string, string>) {
    const r = await this.send('POST', '/issue-token', { body, timeoutMs: 15_000 });
    const j = obj(r.json);
    if (r.status !== 200 || !text(j.access_token)) throw new PathaoError(`Pathao refused the login: ${failure(r.status, r.json)}`);
    const seconds = Number(j.expires_in);
    this.session = { access: text(j.access_token), refresh: text(j.refresh_token), expiresAt: Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000 };
    return this.session.access;
  }

  token(): Promise<string> {
    if (this.session && this.session.expiresAt - 60_000 > Date.now()) return Promise.resolve(this.session.access);
    // One login at a time, however many calls wait for a token.
    return (this.pending ??= this.renew().finally(() => { this.pending = undefined; }));
  }
  private async renew() {
    const c = this.need();
    const base = { client_id: c.clientId, client_secret: c.clientSecret };
    if (this.session?.refresh) {
      try { return await this.grant({ ...base, grant_type: 'refresh_token', refresh_token: this.session.refresh }); } catch { /* an expired refresh token: log in again */ }
    }
    return this.grant({ ...base, grant_type: 'password', username: c.username, password: c.password });
  }

  /** An authorised call; a 401 drops the token and tries once more with a fresh one. */
  private async call(method: 'GET' | 'POST', path: string, o: { body?: unknown; timeoutMs: number }) {
    let r = await this.send(method, path, { ...o, token: await this.token() });
    if (r.status === 401) { this.session = undefined; r = await this.send(method, path, { ...o, token: await this.token() }); }
    return r;
  }

  async configuredStore() {
    const { storeId } = this.need();
    for (let page = 1; ; page++) {
      const r = await this.call('GET', `/stores?per_page=1000&page=${page}`, { timeoutMs: 20_000 });
      const data = obj(obj(r.json).data);
      if (r.status !== 200 || !Array.isArray(data.data)) throw new PathaoError('Could not read Pathao stores');
      for (const item of data.data) {
        const row = obj(item);
        if (text(row.store_id) !== String(storeId)) continue;
        const name = typeof row.store_name === 'string' ? row.store_name.trim() : '';
        if (!name) throw new PathaoError('Missing Pathao store name');
        const active = row.is_active;
        if (active === true || active === 1 || active === '1') return { name, active: true };
        if (active === false || active === 0 || active === '0') return { name, active: false };
        throw new PathaoError('Invalid Pathao store status');
      }
      const lastPage = Number(data.last_page);
      if (!data.data.length || !Number.isSafeInteger(lastPage) || page >= lastPage) return null;
    }
  }

  private async list(path: string) {
    const r = await this.call('GET', path, { timeoutMs: 90_000 }); // a zone list took about 20 s in Pathao's sandbox
    const rows = obj(obj(r.json).data).data;
    if (r.status !== 200 || !Array.isArray(rows)) throw new PathaoError(failure(r.status, r.json));
    return rows.map(obj);
  }

  async cities() { return (await this.list('/city-list')).map((c): PathaoCityRow => ({ id: Number(c.city_id), name: text(c.city_name) })).filter((c) => Number.isInteger(c.id)); }
  async zones(cityId: number) { return (await this.list(`/cities/${cityId}/zone-list`)).map((z): PathaoZoneRow => ({ id: Number(z.zone_id), name: text(z.zone_name) })).filter((z) => Number.isInteger(z.id)); }
  async areas(zoneId: number) {
    return (await this.list(`/zones/${zoneId}/area-list`)).map((a): PathaoAreaRow => ({ id: Number(a.area_id), name: text(a.area_name), homeDeliveryAvailable: a.home_delivery_available !== false && a.home_delivery_available !== 0, pickupAvailable: a.pickup_available !== false && a.pickup_available !== 0 })).filter((a) => Number.isInteger(a.id));
  }

  async createOrder(i: PathaoOrderInput): Promise<PathaoOrderResult> {
    const c = this.need();
    const r = await this.call('POST', '/orders', {
      timeoutMs: 25_000,
      body: {
        store_id: c.storeId, merchant_order_id: i.merchantOrderId, recipient_name: i.recipientName, recipient_phone: i.recipientPhone, recipient_address: i.recipientAddress,
        ...(i.recipientCity && i.recipientZone ? { recipient_city: i.recipientCity, recipient_zone: i.recipientZone, ...(i.recipientArea ? { recipient_area: i.recipientArea } : {}) } : {}),
        delivery_type: 48, item_type: 2, item_quantity: i.itemQuantity, item_weight: i.itemWeight, amount_to_collect: i.amountToCollect,
        ...(i.itemDescription ? { item_description: i.itemDescription } : {}),
      },
    });
    // Only a refusal permits an immediate retry. A gateway error or unreadable success may hide a real booking.
    if (r.status >= 500) throw new PathaoTimeoutError(`Pathao answered HTTP ${r.status}`);
    if (r.status < 200 || r.status >= 300) throw new PathaoError(failure(r.status, r.json));
    const d = obj(obj(r.json).data);
    const consignmentId = text(d.consignment_id).trim();
    if (!consignmentId) throw new PathaoTimeoutError('Pathao returned no usable consignment ID');
    return { consignmentId, deliveryFee: text(d.delivery_fee) || null };
  }

  async orderInfo(consignmentId: string): Promise<PathaoOrderInfo> {
    const r = await this.call('GET', `/orders/${encodeURIComponent(consignmentId)}/info`, { timeoutMs: 20_000 });
    const d = obj(obj(r.json).data);
    if (r.status !== 200 || !text(d.consignment_id)) throw new PathaoError(r.status === 404 ? 'Pathao does not know this consignment' : failure(r.status, r.json));
    return { consignmentId: text(d.consignment_id), status: text(d.order_status), statusSlug: text(d.order_status_slug), updatedAt: text(d.updated_at), invoiceId: text(d.invoice_id) || null };
  }

  /* ---------- merchant panel: customer success ---------- */
  // Not in Pathao's docs; shapes as observed live on 2026-12-23 [OBSERVED]: login `{username, password}` answers
  // `{token_type, expires_in, access_token, refresh_token}`; `POST /user/success {phone}` answers
  // `{data: {customer_rating, customer: {total_delivery, successful_delivery}}}`.
  private panel?: { access: string; expiresAt: number };
  private panelPending?: Promise<string>;
  private async panelSend(path: string, body: unknown, token?: string) {
    let res: Response;
    try {
      res = await fetch(`${PATHAO_PANEL_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      const timedOut = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
      throw new PathaoTimeoutError(timedOut ? 'Pathao did not answer within 10 seconds' : `Could not reach Pathao: ${(e as Error).message}`);
    }
    return { status: res.status, json: (await res.json().catch(() => null)) as unknown };
  }
  private panelToken(): Promise<string> {
    if (this.panel && this.panel.expiresAt - 60_000 > Date.now()) return Promise.resolve(this.panel.access);
    return (this.panelPending ??= (async () => {
      const c = this.need();
      const r = await this.panelSend('/login', { username: c.username, password: c.password });
      const j = obj(r.json); const access = text(j.access_token) || text(obj(j.data).access_token);
      if (r.status !== 200 || !access) throw new PathaoError(`Pathao refused the merchant panel login: ${failure(r.status, r.json)}`);
      const seconds = Number(j.expires_in ?? obj(j.data).expires_in);
      this.panel = { access, expiresAt: Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000 };
      return access;
    })().finally(() => { this.panelPending = undefined; }));
  }
  async customerSuccess(phone: string): Promise<PathaoCustomerSuccess> {
    let r = await this.panelSend('/user/success', { phone }, await this.panelToken());
    if (r.status === 401) { this.panel = undefined; r = await this.panelSend('/user/success', { phone }, await this.panelToken()); }
    const d = obj(obj(r.json).data); const c = obj(d.customer ?? d);
    const total = Number(c.total_delivery); const delivered = Number(c.successful_delivery);
    if (r.status !== 200 || !Number.isInteger(total) || !Number.isInteger(delivered) || total < 0 || delivered < 0) throw new PathaoError(`Pathao gave no success rate: ${failure(r.status, r.json)}`);
    return { total, delivered: Math.min(delivered, total), rating: text(d.customer_rating).trim().toLowerCase().slice(0, 40) || null };
  }
}
