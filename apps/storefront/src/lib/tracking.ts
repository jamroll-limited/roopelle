'use client';
import {
  purchaseEventId,
  type CheckoutTrackingInput,
  type MarketingContentItem,
  type MarketingServerEventName,
  type PublicMarketingConfigDTO,
} from '@roopelle/shared';

export interface TrackItem {
  id: string;
  name: string;
  price: number;
  quantity?: number;
  brand?: string | null;
  category?: string | null;
  variant?: string | null;
  index?: number;
}

export interface TrackPurchaseOrder {
  orderNumber: string;
  grandTotal: string | number;
  shippingTotal?: string | number;
  discountTotal?: string | number;
  couponCode?: string | null;
  paymentMethod?: string;
  items: TrackItem[];
}

declare global {
  interface Window {
    dataLayer?: Record<string, unknown>[];
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
    ttq?: {
      load?: (id: string) => void;
      page?: () => void;
      track?: (event: string, data?: Record<string, unknown>, options?: { event_id?: string }) => void;
      identify?: (data: Record<string, string>) => void;
    };
    clarity?: (...args: unknown[]) => void;
  }
}

const DEFAULT_CONFIG: PublicMarketingConfigDTO = {
  gtmId: '',
  gtmEnabled: false,
  ga4Id: '',
  ga4Enabled: false,
  ga4DebugMode: false,
  metaPixelId: '',
  metaEnabled: false,
  metaCapiEnabled: false,
  tiktokPixelId: '',
  tiktokEnabled: false,
  tiktokEventsApiEnabled: false,
  clarityId: '',
  clarityEnabled: false,
};

let currentConfig: PublicMarketingConfigDTO = DEFAULT_CONFIG;

export function setTrackingConfig(cfg: PublicMarketingConfigDTO) {
  currentConfig = cfg;
}

export function getTrackingConfig(): PublicMarketingConfigDTO {
  return currentConfig;
}

export function newEventId(prefix = 'ev'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

function writeCookie(name: string, value: string, days: number) {
  if (typeof document === 'undefined') return;
  const maxAge = days * 86400;
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/; SameSite=Lax${secure}`;
}

/** Captures fbclid, ttclid, and ?ga_debug=1 query parameters into cookies/sessionStorage for attribution & DebugView. */
export function captureAttributionParams() {
  if (typeof window === 'undefined') return;
  try {
    const params = new URLSearchParams(window.location.search);
    const fbclid = params.get('fbclid')?.trim();
    if (fbclid && !readCookie('_fbc')) {
      writeCookie('_fbc', `fb.1.${Date.now()}.${fbclid}`, 90);
    }
    const ttclid = params.get('ttclid')?.trim();
    if (ttclid) {
      writeCookie('ttclid', ttclid, 30);
    }
    const gaDebug = params.get('ga_debug') ?? params.get('debug_mode');
    if (gaDebug === '1' || gaDebug === 'true') {
      sessionStorage.setItem('rp_ga_debug', '1');
    } else if (gaDebug === '0' || gaDebug === 'false') {
      sessionStorage.removeItem('rp_ga_debug');
    }
  } catch {
    // Ignore storage/cookie restrictions
  }
}

export function isGaDebugActive(): boolean {
  if (currentConfig.ga4DebugMode) return true;
  if (typeof window === 'undefined') return false;
  try {
    return sessionStorage.getItem('rp_ga_debug') === '1';
  } catch {
    return false;
  }
}

/** Reads Meta & TikTok browser cookies so server-side checkout & event relays get high Event Match Quality. */
export function getAttribution(): CheckoutTrackingInput {
  if (typeof window === 'undefined') return {};
  return {
    fbp: readCookie('_fbp'),
    fbc: readCookie('_fbc'),
    ttp: readCookie('_ttp'),
    ttclid: readCookie('ttclid'),
    sourceUrl: window.location.href,
  };
}

async function sha256Hex(raw: string): Promise<string | undefined> {
  const clean = raw.trim().toLowerCase();
  if (!clean || typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clean));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function normalizePhoneE164(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('880')) return `+${digits}`;
  if (digits.startsWith('01') && digits.length === 11) return `+88${digits}`;
  return digits ? `+${digits}` : '';
}

function toGaItem(item: TrackItem, fallbackIndex?: number) {
  return {
    item_id: item.id,
    item_name: item.name,
    price: Number(item.price.toFixed(2)),
    quantity: item.quantity ?? 1,
    ...(item.brand ? { item_brand: item.brand } : {}),
    ...(item.category ? { item_category: item.category } : {}),
    ...(item.variant ? { item_variant: item.variant } : {}),
    ...(item.index !== undefined ? { index: item.index } : fallbackIndex !== undefined ? { index: fallbackIndex } : {}),
  };
}

function toServerContents(items: TrackItem[]): MarketingContentItem[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    ...(item.category ? { category: item.category } : {}),
    ...(item.brand ? { brand: item.brand } : {}),
    ...(item.variant ? { variant: item.variant } : {}),
    quantity: item.quantity ?? 1,
    price: Number(item.price.toFixed(2)),
  }));
}

function pushDataLayer(event: string, eventId: string, params: Record<string, unknown> = {}, ecommerce?: Record<string, unknown>) {
  if (typeof window === 'undefined') return;
  window.dataLayer = window.dataLayer || [];
  if (ecommerce) {
    // Official GA4/GTM practice: clear previous ecommerce object so old items never leak into subsequent tags.
    window.dataLayer.push({ ecommerce: null });
  }
  window.dataLayer.push({
    event,
    event_id: eventId,
    ...params,
    ...(ecommerce ? { ecommerce } : {}),
  });
}

function sendGtag(event: string, params: Record<string, unknown>) {
  if (typeof window === 'undefined' || !currentConfig.ga4Enabled || !currentConfig.ga4Id) return;
  if (typeof window.gtag !== 'function') return;
  window.gtag('event', event, {
    ...params,
    ...(isGaDebugActive() ? { debug_mode: true } : {}),
  });
}

function sendMeta(event: string, params: Record<string, unknown>, eventId: string) {
  if (typeof window === 'undefined' || !currentConfig.metaEnabled || !currentConfig.metaPixelId) return;
  if (typeof window.fbq !== 'function') return;
  window.fbq('track', event, params, { eventID: eventId });
}

function sendTikTok(event: string, params: Record<string, unknown>, eventId: string) {
  if (typeof window === 'undefined' || !currentConfig.tiktokEnabled || !currentConfig.tiktokPixelId) return;
  if (typeof window.ttq?.track !== 'function') return;
  window.ttq.track(event, params, { event_id: eventId });
}

function sendClarity(event: string, tags?: Record<string, string>) {
  if (typeof window === 'undefined' || !currentConfig.clarityEnabled || !currentConfig.clarityId) return;
  if (typeof window.clarity !== 'function') return;
  if (tags) {
    for (const [k, v] of Object.entries(tags)) {
      if (v) window.clarity('set', k, v);
    }
  }
  window.clarity('event', event);
}

function relayServerEvent(payload: {
  eventName: MarketingServerEventName;
  eventId: string;
  value?: number;
  contentName?: string;
  contentCategory?: string;
  contentIds?: string[];
  contents?: MarketingContentItem[];
  searchString?: string;
  user?: { email?: string; phone?: string; name?: string; city?: string };
}) {
  if (typeof window === 'undefined') return;
  if (!currentConfig.metaCapiEnabled && !currentConfig.tiktokEventsApiEnabled) return;
  const attr = getAttribution();
  const body = {
    ...payload,
    currency: 'BDT',
    eventSourceUrl: window.location.href,
    referrer: document.referrer || undefined,
    fbp: attr.fbp,
    fbc: attr.fbc,
    ttp: attr.ttp,
    ttclid: attr.ttclid,
  };
  fetch('/api/v1/marketing/events', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    keepalive: true,
    body: JSON.stringify(body),
  }).catch(() => undefined);
}

/* ---------- public tracking API ---------- */

export function identifyUser(user: { id?: string; email?: string | null; phone?: string | null; name?: string | null }) {
  if (typeof window === 'undefined') return;
  if (currentConfig.clarityEnabled && typeof window.clarity === 'function' && user.id) {
    window.clarity('identify', user.id, undefined, undefined, user.name ?? undefined);
  }
  if (currentConfig.tiktokEnabled && typeof window.ttq?.identify === 'function') {
    void (async () => {
      const idPayload: Record<string, string> = {};
      if (user.email) {
        const h = await sha256Hex(user.email);
        if (h) idPayload.email = h;
      }
      if (user.phone) {
        const h = await sha256Hex(normalizePhoneE164(user.phone));
        if (h) idPayload.phone_number = h;
      }
      if (user.id) {
        const h = await sha256Hex(user.id);
        if (h) idPayload.external_id = h;
      }
      if (Object.keys(idPayload).length) window.ttq?.identify?.(idPayload);
    })();
  }
}

export function trackPageView(path: string, title?: string) {
  if (typeof window === 'undefined') return;
  captureAttributionParams();
  const eventId = newEventId('pv');
  const pageTitle = title || document.title;
  const pageLocation = window.location.href;
  pushDataLayer('page_view', eventId, { page_path: path, page_location: pageLocation, page_title: pageTitle });
  sendGtag('page_view', { page_path: path, page_location: pageLocation, page_title: pageTitle });
  sendMeta('PageView', {}, eventId);
  if (currentConfig.tiktokEnabled && typeof window.ttq?.page === 'function') {
    window.ttq.page();
  }
  relayServerEvent({ eventName: 'PageView', eventId });
}

export function trackViewItemList(listName: string, items: TrackItem[]) {
  if (!items.length) return;
  const eventId = newEventId('vil');
  const gaItems = items.slice(0, 40).map((it, i) => toGaItem(it, i));
  const ecommerce = { item_list_name: listName, items: gaItems };
  pushDataLayer('view_item_list', eventId, {}, ecommerce);
  sendGtag('view_item_list', ecommerce);
}

export function trackSelectItem(listName: string, item: TrackItem, index?: number) {
  const eventId = newEventId('si');
  const ecommerce = { item_list_name: listName, items: [toGaItem(item, index)] };
  pushDataLayer('select_item', eventId, {}, ecommerce);
  sendGtag('select_item', ecommerce);
}

export function trackViewItem(item: TrackItem) {
  const eventId = newEventId('vc');
  const value = Number(item.price.toFixed(2));
  const gaItems = [toGaItem({ ...item, quantity: 1 })];
  const ecommerce = { currency: 'BDT', value, items: gaItems };
  pushDataLayer('view_item', eventId, {}, ecommerce);
  sendGtag('view_item', ecommerce);

  sendMeta('ViewContent', {
    content_ids: [item.id],
    content_type: 'product',
    content_name: item.name,
    ...(item.category ? { content_category: item.category } : {}),
    contents: [{ id: item.id, quantity: 1, item_price: value }],
    value,
    currency: 'BDT',
  }, eventId);

  sendTikTok('ViewContent', {
    content_type: 'product',
    contents: [{ content_id: item.id, content_type: 'product', content_name: item.name, quantity: 1, price: value }],
    value,
    currency: 'BDT',
  }, eventId);

  sendClarity('view_item', { product_name: item.name });
  relayServerEvent({
    eventName: 'ViewContent',
    eventId,
    value,
    contentName: item.name,
    contentCategory: item.category ?? undefined,
    contentIds: [item.id],
    contents: toServerContents([{ ...item, quantity: 1 }]),
  });
}

export function trackAddToCart(item: TrackItem) {
  const eventId = newEventId('atc');
  const qty = item.quantity ?? 1;
  const value = Number((item.price * qty).toFixed(2));
  const gaItems = [toGaItem({ ...item, quantity: qty })];
  const ecommerce = { currency: 'BDT', value, items: gaItems };
  pushDataLayer('add_to_cart', eventId, {}, ecommerce);
  sendGtag('add_to_cart', ecommerce);

  sendMeta('AddToCart', {
    content_ids: [item.id],
    content_type: 'product',
    content_name: item.name,
    ...(item.category ? { content_category: item.category } : {}),
    contents: [{ id: item.id, quantity: qty, item_price: Number(item.price.toFixed(2)) }],
    num_items: qty,
    value,
    currency: 'BDT',
  }, eventId);

  sendTikTok('AddToCart', {
    content_type: 'product',
    contents: [{ content_id: item.id, content_type: 'product', content_name: item.name, quantity: qty, price: Number(item.price.toFixed(2)) }],
    value,
    currency: 'BDT',
  }, eventId);

  sendClarity('add_to_cart', { product_name: item.name });
  relayServerEvent({
    eventName: 'AddToCart',
    eventId,
    value,
    contentName: item.name,
    contentCategory: item.category ?? undefined,
    contentIds: [item.id],
    contents: toServerContents([{ ...item, quantity: qty }]),
  });
}

export function trackRemoveFromCart(item: TrackItem) {
  const eventId = newEventId('rfc');
  const qty = item.quantity ?? 1;
  const value = Number((item.price * qty).toFixed(2));
  const ecommerce = { currency: 'BDT', value, items: [toGaItem({ ...item, quantity: qty })] };
  pushDataLayer('remove_from_cart', eventId, {}, ecommerce);
  sendGtag('remove_from_cart', ecommerce);
  sendClarity('remove_from_cart');
}

export function trackViewCart(items: TrackItem[], value: number) {
  if (!items.length) return;
  const eventId = newEventId('cart');
  const rounded = Number(value.toFixed(2));
  const ecommerce = { currency: 'BDT', value: rounded, items: items.map((it, i) => toGaItem(it, i)) };
  pushDataLayer('view_cart', eventId, {}, ecommerce);
  sendGtag('view_cart', ecommerce);
}

export function trackAddToWishlist(item: TrackItem) {
  const eventId = newEventId('wish');
  const value = Number(item.price.toFixed(2));
  const ecommerce = { currency: 'BDT', value, items: [toGaItem({ ...item, quantity: 1 })] };
  pushDataLayer('add_to_wishlist', eventId, {}, ecommerce);
  sendGtag('add_to_wishlist', ecommerce);

  sendMeta('AddToWishlist', {
    content_ids: [item.id],
    content_type: 'product',
    content_name: item.name,
    contents: [{ id: item.id, quantity: 1, item_price: value }],
    value,
    currency: 'BDT',
  }, eventId);

  sendTikTok('AddToWishlist', {
    content_type: 'product',
    contents: [{ content_id: item.id, content_type: 'product', content_name: item.name, quantity: 1, price: value }],
    value,
    currency: 'BDT',
  }, eventId);

  relayServerEvent({
    eventName: 'AddToWishlist',
    eventId,
    value,
    contentName: item.name,
    contentIds: [item.id],
    contents: toServerContents([{ ...item, quantity: 1 }]),
  });
}

export function trackBeginCheckout(items: TrackItem[], value: number, coupon?: string | null) {
  if (!items.length) return;
  const eventId = newEventId('ico');
  const rounded = Number(value.toFixed(2));
  const numItems = items.reduce((s, it) => s + (it.quantity ?? 1), 0);
  const ecommerce = {
    currency: 'BDT',
    value: rounded,
    ...(coupon ? { coupon } : {}),
    items: items.map((it, i) => toGaItem(it, i)),
  };
  pushDataLayer('begin_checkout', eventId, {}, ecommerce);
  sendGtag('begin_checkout', ecommerce);

  const serverContents = toServerContents(items);
  const contentIds = serverContents.map((c) => c.id);
  sendMeta('InitiateCheckout', {
    content_ids: contentIds,
    content_type: 'product',
    contents: serverContents.map((c) => ({ id: c.id, quantity: c.quantity, item_price: c.price })),
    num_items: numItems,
    value: rounded,
    currency: 'BDT',
  }, eventId);

  sendTikTok('InitiateCheckout', {
    content_type: 'product',
    contents: serverContents.map((c) => ({ content_id: c.id, content_type: 'product', content_name: c.name, quantity: c.quantity, price: c.price })),
    value: rounded,
    currency: 'BDT',
  }, eventId);

  sendClarity('begin_checkout', { cart_value: String(rounded) });
  relayServerEvent({
    eventName: 'InitiateCheckout',
    eventId,
    value: rounded,
    contentIds,
    contents: serverContents,
  });
}

export function trackAddShippingInfo(items: TrackItem[], value: number, shippingTier: string, coupon?: string | null) {
  if (!items.length) return;
  const eventId = newEventId('ship');
  const ecommerce = {
    currency: 'BDT',
    value: Number(value.toFixed(2)),
    shipping_tier: shippingTier,
    ...(coupon ? { coupon } : {}),
    items: items.map((it, i) => toGaItem(it, i)),
  };
  pushDataLayer('add_shipping_info', eventId, {}, ecommerce);
  sendGtag('add_shipping_info', ecommerce);
}

export function trackAddPaymentInfo(items: TrackItem[], value: number, paymentType: string, coupon?: string | null) {
  if (!items.length) return;
  const eventId = newEventId('pay');
  const rounded = Number(value.toFixed(2));
  const ecommerce = {
    currency: 'BDT',
    value: rounded,
    payment_type: paymentType,
    ...(coupon ? { coupon } : {}),
    items: items.map((it, i) => toGaItem(it, i)),
  };
  pushDataLayer('add_payment_info', eventId, {}, ecommerce);
  sendGtag('add_payment_info', ecommerce);

  const serverContents = toServerContents(items);
  const contentIds = serverContents.map((c) => c.id);
  sendMeta('AddPaymentInfo', {
    content_ids: contentIds,
    content_type: 'product',
    contents: serverContents.map((c) => ({ id: c.id, quantity: c.quantity, item_price: c.price })),
    value: rounded,
    currency: 'BDT',
  }, eventId);

  sendTikTok('AddPaymentInfo', {
    content_type: 'product',
    contents: serverContents.map((c) => ({ content_id: c.id, content_type: 'product', content_name: c.name, quantity: c.quantity, price: c.price })),
    value: rounded,
    currency: 'BDT',
  }, eventId);

  relayServerEvent({
    eventName: 'AddPaymentInfo',
    eventId,
    value: rounded,
    contentIds,
    contents: serverContents,
  });
}

/** Fires browser Purchase across GTM, GA4, Meta Pixel, TikTok Pixel, and Clarity once per order, deduplicated with server CAPI via purchase_<orderNumber>. */
export function trackPurchase(order: TrackPurchaseOrder) {
  if (typeof window === 'undefined' || !order.orderNumber) return;
  const guardKey = `rp_tracked_purchase_${order.orderNumber}`;
  try {
    if (localStorage.getItem(guardKey) === '1' || sessionStorage.getItem(guardKey) === '1') return;
    localStorage.setItem(guardKey, '1');
    sessionStorage.setItem(guardKey, '1');
  } catch {
    // Continue even if storage is unavailable
  }

  const eventId = purchaseEventId(order.orderNumber);
  const value = Number(Number(order.grandTotal).toFixed(2));
  const shipping = order.shippingTotal !== undefined ? Number(Number(order.shippingTotal).toFixed(2)) : 0;
  const numItems = order.items.reduce((s, it) => s + (it.quantity ?? 1), 0);
  const gaItems = order.items.map((it, i) => toGaItem(it, i));

  const ecommerce = {
    transaction_id: order.orderNumber,
    currency: 'BDT',
    value,
    shipping,
    ...(order.couponCode ? { coupon: order.couponCode } : {}),
    items: gaItems,
  };
  pushDataLayer('purchase', eventId, { payment_method: order.paymentMethod ?? 'cod' }, ecommerce);
  sendGtag('purchase', ecommerce);

  const serverContents = toServerContents(order.items);
  const contentIds = serverContents.map((c) => c.id);
  sendMeta('Purchase', {
    content_ids: contentIds,
    content_type: 'product',
    contents: serverContents.map((c) => ({ id: c.id, quantity: c.quantity, item_price: c.price })),
    num_items: numItems,
    value,
    currency: 'BDT',
    order_id: order.orderNumber,
  }, eventId);

  sendTikTok('CompletePayment', {
    content_type: 'product',
    contents: serverContents.map((c) => ({ content_id: c.id, content_type: 'product', content_name: c.name, quantity: c.quantity, price: c.price })),
    value,
    currency: 'BDT',
    order_id: order.orderNumber,
  }, eventId);

  sendClarity('purchase', {
    order_number: order.orderNumber,
    order_value: String(value),
    payment_method: order.paymentMethod ?? 'cod',
  });
}

export function trackSearch(query: string) {
  const clean = query.trim();
  if (!clean) return;
  const eventId = newEventId('srch');
  pushDataLayer('search', eventId, { search_term: clean });
  sendGtag('search', { search_term: clean });
  sendMeta('Search', { search_string: clean }, eventId);
  sendTikTok('Search', { search_string: clean }, eventId);
  sendClarity('search', { search_term: clean });
  relayServerEvent({ eventName: 'Search', eventId, searchString: clean });
}

export function trackSignUp(method: string, user?: { email?: string; phone?: string; name?: string }) {
  const eventId = newEventId('reg');
  pushDataLayer('sign_up', eventId, { method });
  sendGtag('sign_up', { method });
  sendMeta('CompleteRegistration', { content_name: method }, eventId);
  sendTikTok('CompleteRegistration', { content_name: method }, eventId);
  sendClarity('sign_up');
  relayServerEvent({ eventName: 'CompleteRegistration', eventId, contentName: method, user });
}

export function trackLogin(method: string) {
  const eventId = newEventId('login');
  pushDataLayer('login', eventId, { method });
  sendGtag('login', { method });
  sendClarity('login');
}

export function trackLead(
  kind: 'contact' | 'product_request' | 'newsletter',
  details?: { label?: string; email?: string; phone?: string; name?: string },
) {
  const eventId = newEventId('lead');
  const label = details?.label || kind;
  pushDataLayer('generate_lead', eventId, { lead_type: kind, content_name: label });
  sendGtag('generate_lead', { lead_type: kind, content_name: label });

  const metaEvent: MarketingServerEventName = kind === 'contact' ? 'Contact' : 'Lead';
  const ttEvent = kind === 'contact' ? 'Contact' : 'SubmitForm';
  sendMeta(metaEvent, { content_name: label }, eventId);
  sendTikTok(ttEvent, { content_name: label }, eventId);
  sendClarity(`lead_${kind}`);
  relayServerEvent({
    eventName: metaEvent,
    eventId,
    contentName: label,
    user: details ? { email: details.email, phone: details.phone, name: details.name } : undefined,
  });
}
