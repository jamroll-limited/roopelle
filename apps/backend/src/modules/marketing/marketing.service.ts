import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  MARKETING_SETTING_KEY,
  normalizeBdPhone,
  purchaseEventId,
  type AdminMarketingConfigDTO,
  type CheckoutTrackingInput,
  type MarketingConfigInput,
  type MarketingContentItem,
  type MarketingTestPlatformResult,
  type MarketingTestResultDTO,
  type MarketingTrackEventInput,
  type PublicMarketingConfigDTO,
} from '@roopelle/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { config } from '../../config.js';
import type { AppRequest } from '../../common/auth.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';

interface StoredMarketingConfig {
  gtmId?: string;
  gtmEnabled?: boolean;
  ga4Id?: string;
  ga4Enabled?: boolean;
  ga4DebugMode?: boolean;
  metaPixelId?: string;
  metaEnabled?: boolean;
  metaCapiEnabled?: boolean;
  metaAccessToken?: string;
  metaTestEventCode?: string;
  tiktokPixelId?: string;
  tiktokEnabled?: boolean;
  tiktokEventsApiEnabled?: boolean;
  tiktokAccessToken?: string;
  tiktokTestEventCode?: string;
  clarityId?: string;
  clarityEnabled?: boolean;
}

interface ResolvedMarketingConfig extends PublicMarketingConfigDTO {
  metaAccessToken: string;
  metaTestEventCode: string;
  tiktokAccessToken: string;
  tiktokTestEventCode: string;
  envFallbacks: AdminMarketingConfigDTO['envFallbacks'];
}

export interface OrderAttribution {
  fbp?: string;
  fbc?: string;
  ttp?: string;
  ttclid?: string;
  sourceUrl?: string;
  ip?: string;
  userAgent?: string;
}

export interface PurchaseOrderData {
  id: string;
  orderNumber: string;
  email: string | null;
  phone: string | null;
  userId: string | null;
  grandTotal: string;
  shippingTotal: string;
  discountTotal: string;
  couponCode: string | null;
  paymentMethod: string;
  shippingAddress?: { fullName?: string | null; phone?: string | null; district?: string | null; area?: string | null } | null;
  items: { productId: string | null; variantId: string | null; sku: string | null; productName: string; variantName: string | null; unitPrice: string; quantity: number }[];
}

const META_API_VERSION = 'v21.0';
const TIKTOK_EVENTS_URL = 'https://business-api.tiktok.com/open_api/v1.3/event/track/';
const ORDER_ATTR_TTL_SEC = 7200;

/** SHA-256 hex digest of a normalized string; returns undefined for empty inputs. */
export function sha256(value: string | null | undefined): string | undefined {
  const clean = value?.trim().toLowerCase();
  if (!clean) return undefined;
  return createHash('sha256').update(clean).digest('hex');
}

/** Formats a Bangladeshi mobile number into digits with country code (8801XXXXXXXXX). */
export function bdPhoneDigits(phone: string | null | undefined): string | undefined {
  if (!phone) return undefined;
  const normalized = normalizeBdPhone(phone).replace(/\D/g, '');
  if (!normalized) return undefined;
  if (normalized.startsWith('880')) return normalized;
  if (normalized.startsWith('01') && normalized.length === 11) return `88${normalized}`;
  return normalized;
}

function splitName(fullName: string | null | undefined): { fn?: string; ln?: string } {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return {};
  const fn = parts[0].replace(/[^a-zA-Z\u0980-\u09FF]/g, '').toLowerCase();
  const ln = parts.slice(1).join('').replace(/[^a-zA-Z\u0980-\u09FF]/g, '').toLowerCase();
  return { fn: fn || undefined, ln: ln || undefined };
}

function maskSecret(secret: string): string {
  if (!secret) return '';
  if (secret.length <= 8) return '••••••••';
  return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
}

function firstIp(req: AppRequest): string | undefined {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : req.ip;
  return raw?.replace(/^::ffff:/, '') || undefined;
}

/** Extracts Meta & TikTok attribution identifiers from request body + browser cookies + headers. */
export function extractAttribution(req: AppRequest, body?: CheckoutTrackingInput): OrderAttribution {
  const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
  const sourceUrl = body?.sourceUrl || (typeof req.headers.referer === 'string' ? req.headers.referer : `${config.STOREFRONT_URL}/checkout`);
  return {
    fbp: body?.fbp || cookies._fbp || undefined,
    fbc: body?.fbc || cookies._fbc || undefined,
    ttp: body?.ttp || cookies._ttp || undefined,
    ttclid: body?.ttclid || cookies.ttclid || undefined,
    sourceUrl: sourceUrl.slice(0, 1000),
    ip: firstIp(req),
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 500) : undefined,
  };
}

/** Maps internal/Meta event names to TikTok Events API v1.3 standard event names. Returns null for events TikTok Events API does not accept (e.g. PageView). */
export function toTikTokEventName(eventName: string): string | null {
  switch (eventName) {
    case 'PageView': return null;
    case 'Purchase': return 'CompletePayment';
    case 'Lead': return 'SubmitForm';
    case 'ViewContent':
    case 'AddToCart':
    case 'AddToWishlist':
    case 'InitiateCheckout':
    case 'AddPaymentInfo':
    case 'Search':
    case 'CompleteRegistration':
    case 'Contact':
      return eventName;
    default:
      return null;
  }
}

@Injectable()
export class MarketingService {
  private readonly log = new Logger('Marketing');

  constructor(private readonly db: PrismaService, private readonly redis: RedisService) {}

  private async loadStored(): Promise<StoredMarketingConfig | null> {
    const row = await this.db.setting.findUnique({ where: { key: MARKETING_SETTING_KEY } });
    if (!row || !row.value || typeof row.value !== 'object' || Array.isArray(row.value)) return null;
    return row.value as StoredMarketingConfig;
  }

  private async resolveConfig(): Promise<ResolvedMarketingConfig> {
    const saved = await this.loadStored();
    const hasSaved = saved !== null;
    const pick = (dbVal: string | undefined, envVal: string | undefined) => {
      const a = (dbVal ?? '').trim();
      if (a) return { value: a, fromEnv: false };
      const b = (envVal ?? '').trim();
      return { value: b, fromEnv: !!b };
    };

    const gtmId = pick(saved?.gtmId, config.GTM_CONTAINER_ID);
    const ga4Id = pick(saved?.ga4Id, config.GA4_MEASUREMENT_ID);
    const metaPixelId = pick(saved?.metaPixelId, config.META_PIXEL_ID);
    const metaAccessToken = pick(saved?.metaAccessToken, config.META_CAPI_ACCESS_TOKEN);
    const metaTestEventCode = pick(saved?.metaTestEventCode, config.META_TEST_EVENT_CODE);
    const tiktokPixelId = pick(saved?.tiktokPixelId, config.TIKTOK_PIXEL_ID);
    const tiktokAccessToken = pick(saved?.tiktokAccessToken, config.TIKTOK_EVENTS_API_ACCESS_TOKEN);
    const tiktokTestEventCode = pick(saved?.tiktokTestEventCode, config.TIKTOK_TEST_EVENT_CODE);
    const clarityId = pick(saved?.clarityId, config.CLARITY_PROJECT_ID);

    return {
      gtmId: gtmId.value,
      gtmEnabled: hasSaved ? !!saved.gtmEnabled : !!gtmId.value,
      ga4Id: ga4Id.value,
      ga4Enabled: hasSaved ? !!saved.ga4Enabled : !!ga4Id.value,
      ga4DebugMode: hasSaved ? !!saved.ga4DebugMode : config.GA4_DEBUG_MODE,
      metaPixelId: metaPixelId.value,
      metaEnabled: hasSaved ? !!saved.metaEnabled : !!metaPixelId.value,
      metaCapiEnabled: hasSaved ? !!saved.metaCapiEnabled : !!(metaPixelId.value && metaAccessToken.value),
      metaAccessToken: metaAccessToken.value,
      metaTestEventCode: metaTestEventCode.value,
      tiktokPixelId: tiktokPixelId.value,
      tiktokEnabled: hasSaved ? !!saved.tiktokEnabled : !!tiktokPixelId.value,
      tiktokEventsApiEnabled: hasSaved ? !!saved.tiktokEventsApiEnabled : !!(tiktokPixelId.value && tiktokAccessToken.value),
      tiktokAccessToken: tiktokAccessToken.value,
      tiktokTestEventCode: tiktokTestEventCode.value,
      clarityId: clarityId.value,
      clarityEnabled: hasSaved ? !!saved.clarityEnabled : !!clarityId.value,
      envFallbacks: {
        gtmId: gtmId.fromEnv,
        ga4Id: ga4Id.fromEnv,
        metaPixelId: metaPixelId.fromEnv,
        metaAccessToken: metaAccessToken.fromEnv,
        metaTestEventCode: metaTestEventCode.fromEnv,
        tiktokPixelId: tiktokPixelId.fromEnv,
        tiktokAccessToken: tiktokAccessToken.fromEnv,
        tiktokTestEventCode: tiktokTestEventCode.fromEnv,
        clarityId: clarityId.fromEnv,
      },
    };
  }

  /** Public configuration for the storefront. Cached under tag 'content'; never returns secrets. */
  publicConfig(): Promise<PublicMarketingConfigDTO> {
    return this.redis.cached(['content'], 'marketing:public', 300, async () => {
      const c = await this.resolveConfig();
      return {
        gtmId: c.gtmId,
        gtmEnabled: c.gtmEnabled && !!c.gtmId,
        ga4Id: c.ga4Id,
        ga4Enabled: c.ga4Enabled && !!c.ga4Id,
        ga4DebugMode: c.ga4DebugMode,
        metaPixelId: c.metaPixelId,
        metaEnabled: c.metaEnabled && !!c.metaPixelId,
        metaCapiEnabled: c.metaCapiEnabled && !!c.metaPixelId && !!c.metaAccessToken,
        tiktokPixelId: c.tiktokPixelId,
        tiktokEnabled: c.tiktokEnabled && !!c.tiktokPixelId,
        tiktokEventsApiEnabled: c.tiktokEventsApiEnabled && !!c.tiktokPixelId && !!c.tiktokAccessToken,
        clarityId: c.clarityId,
        clarityEnabled: c.clarityEnabled && !!c.clarityId,
      };
    });
  }

  /** Admin view of all marketing settings (tokens masked). */
  async adminConfig(): Promise<AdminMarketingConfigDTO> {
    const c = await this.resolveConfig();
    return {
      gtmId: c.gtmId,
      gtmEnabled: c.gtmEnabled,
      ga4Id: c.ga4Id,
      ga4Enabled: c.ga4Enabled,
      ga4DebugMode: c.ga4DebugMode,
      metaPixelId: c.metaPixelId,
      metaEnabled: c.metaEnabled,
      metaCapiEnabled: c.metaCapiEnabled,
      metaAccessTokenSet: !!c.metaAccessToken,
      metaAccessTokenMasked: maskSecret(c.metaAccessToken),
      metaTestEventCode: c.metaTestEventCode,
      tiktokPixelId: c.tiktokPixelId,
      tiktokEnabled: c.tiktokEnabled,
      tiktokEventsApiEnabled: c.tiktokEventsApiEnabled,
      tiktokAccessTokenSet: !!c.tiktokAccessToken,
      tiktokAccessTokenMasked: maskSecret(c.tiktokAccessToken),
      tiktokTestEventCode: c.tiktokTestEventCode,
      clarityId: c.clarityId,
      clarityEnabled: c.clarityEnabled,
      envFallbacks: c.envFallbacks,
    };
  }

  /** Saves marketing configuration to the Setting table and invalidates storefront cache. */
  async saveConfig(input: MarketingConfigInput): Promise<{ saved: AdminMarketingConfigDTO; auditDiff: Record<string, unknown> }> {
    const existing = (await this.loadStored()) ?? {};
    const next: StoredMarketingConfig = {
      gtmId: input.gtmId,
      gtmEnabled: input.gtmEnabled,
      ga4Id: input.ga4Id,
      ga4Enabled: input.ga4Enabled,
      ga4DebugMode: input.ga4DebugMode,
      metaPixelId: input.metaPixelId,
      metaEnabled: input.metaEnabled,
      metaCapiEnabled: input.metaCapiEnabled,
      metaAccessToken: input.metaAccessToken === undefined ? (existing.metaAccessToken ?? '') : input.metaAccessToken,
      metaTestEventCode: input.metaTestEventCode,
      tiktokPixelId: input.tiktokPixelId,
      tiktokEnabled: input.tiktokEnabled,
      tiktokEventsApiEnabled: input.tiktokEventsApiEnabled,
      tiktokAccessToken: input.tiktokAccessToken === undefined ? (existing.tiktokAccessToken ?? '') : input.tiktokAccessToken,
      tiktokTestEventCode: input.tiktokTestEventCode,
      clarityId: input.clarityId,
      clarityEnabled: input.clarityEnabled,
    };

    await this.db.setting.upsert({
      where: { key: MARKETING_SETTING_KEY },
      create: { key: MARKETING_SETTING_KEY, value: next as unknown as Prisma.InputJsonValue },
      update: { value: next as unknown as Prisma.InputJsonValue },
    });
    await this.redis.invalidate('content');

    const auditDiff: Record<string, unknown> = {
      ...next,
      metaAccessToken: input.metaAccessToken === undefined ? '[UNCHANGED]' : input.metaAccessToken ? '[UPDATED]' : '[CLEARED]',
      tiktokAccessToken: input.tiktokAccessToken === undefined ? '[UNCHANGED]' : input.tiktokAccessToken ? '[UPDATED]' : '[CLEARED]',
    };
    return { saved: await this.adminConfig(), auditDiff };
  }

  /** Temporarily holds browser attribution for an online payment order until SSLCommerz validates it. */
  async stashOrderAttribution(orderId: string, attribution: OrderAttribution) {
    try {
      await this.redis.client.set(`marketing:order:${orderId}`, JSON.stringify(attribution), 'EX', ORDER_ATTR_TTL_SEC);
    } catch (e) {
      this.log.warn(`Could not stash attribution for order ${orderId}: ${(e as Error).message}`);
    }
  }

  async popOrderAttribution(orderId: string): Promise<OrderAttribution> {
    try {
      const key = `marketing:order:${orderId}`;
      const raw = await this.redis.client.get(key);
      if (raw) {
        await this.redis.client.del(key).catch(() => undefined);
        return JSON.parse(raw) as OrderAttribution;
      }
    } catch (e) {
      this.log.warn(`Could not read attribution for order ${orderId}: ${(e as Error).message}`);
    }
    return {};
  }

  /** Relays a browser-initiated storefront event to Meta CAPI & TikTok Events API with shared eventId for deduplication. */
  async relayBrowserEvent(req: AppRequest, input: MarketingTrackEventInput) {
    if (config.NODE_ENV === 'test') return;
    const cfg = await this.resolveConfig();
    const canMeta = cfg.metaCapiEnabled && !!cfg.metaPixelId && !!cfg.metaAccessToken;
    const canTikTok = cfg.tiktokEventsApiEnabled && !!cfg.tiktokPixelId && !!cfg.tiktokAccessToken;
    if (!canMeta && !canTikTok) return;

    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const attr: OrderAttribution = {
      fbp: input.fbp || cookies._fbp || undefined,
      fbc: input.fbc || cookies._fbc || undefined,
      ttp: input.ttp || cookies._ttp || undefined,
      ttclid: input.ttclid || cookies.ttclid || undefined,
      sourceUrl: input.eventSourceUrl,
      ip: firstIp(req),
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 500) : undefined,
    };

    const user = {
      email: input.user?.email || req.user?.email || undefined,
      phone: input.user?.phone || req.user?.phone || undefined,
      name: input.user?.name || req.user?.name || undefined,
      city: input.user?.city || undefined,
      externalId: req.user?.id || undefined,
    };

    const tasks: Promise<unknown>[] = [];
    if (canMeta) {
      tasks.push(this.sendMetaEvent(cfg, {
        eventName: input.eventName,
        eventId: input.eventId,
        eventSourceUrl: input.eventSourceUrl,
        value: input.value,
        currency: input.currency,
        contentName: input.contentName,
        contentCategory: input.contentCategory,
        contentIds: input.contentIds,
        contents: input.contents,
        searchString: input.searchString,
        attr,
        user,
      }).catch((e: Error) => this.log.warn(`Meta CAPI ${input.eventName} failed: ${e.message}`)));
    }
    if (canTikTok) {
      const ttName = toTikTokEventName(input.eventName);
      if (ttName) {
        tasks.push(this.sendTikTokEvent(cfg, {
          eventName: ttName,
          eventId: input.eventId,
          eventSourceUrl: input.eventSourceUrl,
          referrer: input.referrer,
          value: input.value,
          currency: input.currency,
          contentName: input.contentName,
          contentCategory: input.contentCategory,
          contents: input.contents,
          searchString: input.searchString,
          attr,
          user,
        }).catch((e: Error) => this.log.warn(`TikTok Events API ${ttName} failed: ${e.message}`)));
      }
    }
    await Promise.allSettled(tasks);
  }

  /** Fires server-side Purchase (Meta CAPI) & CompletePayment (TikTok Events API) with deterministic purchase_<orderNumber> event_id. */
  async trackPurchase(order: PurchaseOrderData, attr: OrderAttribution = {}) {
    if (config.NODE_ENV === 'test') return;
    const cfg = await this.resolveConfig();
    const canMeta = cfg.metaCapiEnabled && !!cfg.metaPixelId && !!cfg.metaAccessToken;
    const canTikTok = cfg.tiktokEventsApiEnabled && !!cfg.tiktokPixelId && !!cfg.tiktokAccessToken;
    if (!canMeta && !canTikTok) return;

    const eventId = purchaseEventId(order.orderNumber);
    const sourceUrl = attr.sourceUrl || `${config.STOREFRONT_URL}/order/${order.orderNumber}`;
    const value = Number(order.grandTotal);
    const contents: MarketingContentItem[] = order.items.map((item) => ({
      id: item.sku || item.variantId || item.productId || item.productName,
      name: item.variantName ? `${item.productName} (${item.variantName})` : item.productName,
      quantity: item.quantity,
      price: Number(item.unitPrice),
    }));
    const contentIds = contents.map((c) => c.id);
    const user = {
      email: order.email || undefined,
      phone: order.phone || order.shippingAddress?.phone || undefined,
      name: order.shippingAddress?.fullName || undefined,
      city: order.shippingAddress?.district || undefined,
      externalId: order.userId || bdPhoneDigits(order.phone) || undefined,
    };

    const tasks: Promise<unknown>[] = [];
    if (canMeta) {
      tasks.push(this.sendMetaEvent(cfg, {
        eventName: 'Purchase',
        eventId,
        eventSourceUrl: sourceUrl,
        value,
        currency: 'BDT',
        contentIds,
        contents,
        orderId: order.orderNumber,
        attr,
        user,
      }).catch((e: Error) => this.log.warn(`Meta CAPI Purchase (${order.orderNumber}) failed: ${e.message}`)));
    }
    if (canTikTok) {
      tasks.push(this.sendTikTokEvent(cfg, {
        eventName: 'CompletePayment',
        eventId,
        eventSourceUrl: sourceUrl,
        value,
        currency: 'BDT',
        contents,
        orderId: order.orderNumber,
        attr,
        user,
      }).catch((e: Error) => this.log.warn(`TikTok Events API CompletePayment (${order.orderNumber}) failed: ${e.message}`)));
    }
    await Promise.allSettled(tasks);
  }

  /** Sends a live test event from Admin → Settings to verify Meta CAPI & TikTok Events API credentials and Test Event Codes. */
  async sendTestEvents(req: AppRequest, platform: 'meta' | 'tiktok' | 'both'): Promise<MarketingTestResultDTO> {
    const cfg = await this.resolveConfig();
    const result: MarketingTestResultDTO = {};
    const attr = extractAttribution(req, { sourceUrl: `${config.STOREFRONT_URL}/?marketing_test=1` });
    const sampleItem: MarketingContentItem = { id: 'ROOPELLE-TEST-SKU', name: 'Roopelle Verification Product', category: 'Skincare', quantity: 1, price: 950 };
    const user = { email: req.user?.email || 'test@roopelle.com', phone: req.user?.phone || '01700000000', name: req.user?.name || 'Roopelle Test', city: 'Dhaka', externalId: req.user?.id || 'admin-test' };

    if (platform === 'meta' || platform === 'both') {
      const eventId = `test_meta_${randomUUID().slice(0, 12)}`;
      if (!cfg.metaPixelId || !cfg.metaAccessToken) {
        result.meta = { configured: false, ok: false, eventId, usedTestCode: false, message: 'Set both Meta Pixel ID and CAPI Access Token first.' };
      } else {
        result.meta = await this.sendMetaEvent(cfg, {
          eventName: 'ViewContent',
          eventId,
          eventSourceUrl: `${config.STOREFRONT_URL}/?marketing_test=1`,
          value: 950,
          currency: 'BDT',
          contentName: sampleItem.name,
          contentCategory: sampleItem.category,
          contentIds: [sampleItem.id],
          contents: [sampleItem],
          attr,
          user,
        });
      }
    }

    if (platform === 'tiktok' || platform === 'both') {
      const eventId = `test_tt_${randomUUID().slice(0, 12)}`;
      if (!cfg.tiktokPixelId || !cfg.tiktokAccessToken) {
        result.tiktok = { configured: false, ok: false, eventId, usedTestCode: false, message: 'Set both TikTok Pixel ID and Events API Access Token first.' };
      } else {
        result.tiktok = await this.sendTikTokEvent(cfg, {
          eventName: 'ViewContent',
          eventId,
          eventSourceUrl: `${config.STOREFRONT_URL}/?marketing_test=1`,
          value: 950,
          currency: 'BDT',
          contentName: sampleItem.name,
          contentCategory: sampleItem.category,
          contents: [sampleItem],
          attr,
          user,
        });
      }
    }

    return result;
  }

  buildMetaPayload(
    cfg: Pick<ResolvedMarketingConfig, 'metaTestEventCode'>,
    args: {
      eventName: string;
      eventId: string;
      eventSourceUrl: string;
      value?: number;
      currency?: string;
      contentName?: string;
      contentCategory?: string;
      contentIds?: string[];
      contents?: MarketingContentItem[];
      searchString?: string;
      orderId?: string;
      attr: OrderAttribution;
      user: { email?: string; phone?: string; name?: string; city?: string; externalId?: string };
    },
  ) {
    const { fn, ln } = splitName(args.user.name);
    const phoneDigits = bdPhoneDigits(args.user.phone);
    const userData: Record<string, unknown> = {
      country: [sha256('bd')],
    };
    const em = sha256(args.user.email);
    const ph = sha256(phoneDigits);
    const fnHash = sha256(fn);
    const lnHash = sha256(ln);
    const ctHash = sha256(args.user.city?.replace(/[^a-zA-Z0-9]/g, ''));
    const extHash = sha256(args.user.externalId);

    if (em) userData.em = [em];
    if (ph) userData.ph = [ph];
    if (fnHash) userData.fn = [fnHash];
    if (lnHash) userData.ln = [lnHash];
    if (ctHash) userData.ct = [ctHash];
    if (extHash) userData.external_id = [extHash];
    if (args.attr.ip) userData.client_ip_address = args.attr.ip;
    if (args.attr.userAgent) userData.client_user_agent = args.attr.userAgent;
    if (args.attr.fbp) userData.fbp = args.attr.fbp;
    if (args.attr.fbc) userData.fbc = args.attr.fbc;

    const customData: Record<string, unknown> = {};
    if (args.value !== undefined) {
      customData.value = Number(args.value.toFixed(2));
      customData.currency = (args.currency || 'BDT').toUpperCase();
    }
    if (args.contentName) customData.content_name = args.contentName;
    if (args.contentCategory) customData.content_category = args.contentCategory;
    if (args.contents?.length) {
      customData.content_type = 'product';
      customData.contents = args.contents.map((c) => ({ id: c.id, quantity: c.quantity, item_price: Number(c.price.toFixed(2)) }));
      customData.content_ids = args.contentIds?.length ? args.contentIds : args.contents.map((c) => c.id);
      customData.num_items = args.contents.reduce((s, c) => s + c.quantity, 0);
    } else if (args.contentIds?.length) {
      customData.content_type = 'product';
      customData.content_ids = args.contentIds;
    }
    if (args.searchString) customData.search_string = args.searchString;
    if (args.orderId) customData.order_id = args.orderId;

    const payload: Record<string, unknown> = {
      data: [
        {
          event_name: args.eventName,
          event_time: Math.floor(Date.now() / 1000),
          event_id: args.eventId,
          event_source_url: args.eventSourceUrl,
          action_source: 'website',
          user_data: userData,
          ...(Object.keys(customData).length ? { custom_data: customData } : {}),
        },
      ],
    };
    if (cfg.metaTestEventCode) payload.test_event_code = cfg.metaTestEventCode;
    return payload;
  }

  buildTikTokPayload(
    cfg: Pick<ResolvedMarketingConfig, 'tiktokPixelId' | 'tiktokTestEventCode'>,
    args: {
      eventName: string;
      eventId: string;
      eventSourceUrl: string;
      referrer?: string;
      value?: number;
      currency?: string;
      contentName?: string;
      contentCategory?: string;
      contents?: MarketingContentItem[];
      searchString?: string;
      orderId?: string;
      attr: OrderAttribution;
      user: { email?: string; phone?: string; name?: string; city?: string; externalId?: string };
    },
  ) {
    const phoneDigits = bdPhoneDigits(args.user.phone);
    const user: Record<string, unknown> = {};
    const emailHash = sha256(args.user.email);
    const phoneHash = phoneDigits ? sha256(`+${phoneDigits}`) : undefined;
    const extHash = sha256(args.user.externalId);
    if (emailHash) user.email = emailHash;
    if (phoneHash) user.phone = phoneHash;
    if (extHash) user.external_id = extHash;
    if (args.attr.ip) user.ip = args.attr.ip;
    if (args.attr.userAgent) user.user_agent = args.attr.userAgent;
    if (args.attr.ttp) user.ttp = args.attr.ttp;
    if (args.attr.ttclid) user.ttclid = args.attr.ttclid;

    const properties: Record<string, unknown> = {};
    if (args.value !== undefined) {
      properties.value = Number(args.value.toFixed(2));
      properties.currency = (args.currency || 'BDT').toUpperCase();
    }
    if (args.contents?.length) {
      properties.content_type = 'product';
      properties.contents = args.contents.map((c) => ({
        content_id: c.id,
        content_type: 'product',
        ...(c.name ? { content_name: c.name } : {}),
        ...(c.category ? { content_category: c.category } : {}),
        ...(c.brand ? { brand: c.brand } : {}),
        quantity: c.quantity,
        price: Number(c.price.toFixed(2)),
      }));
    }
    if (args.searchString) properties.search_string = args.searchString;
    if (args.orderId) properties.order_id = args.orderId;

    const payload: Record<string, unknown> = {
      event_source: 'web',
      event_source_id: cfg.tiktokPixelId,
      data: [
        {
          event: args.eventName,
          event_time: Math.floor(Date.now() / 1000),
          event_id: args.eventId,
          user,
          page: {
            url: args.eventSourceUrl,
            ...(args.referrer ? { referrer: args.referrer } : {}),
          },
          ...(Object.keys(properties).length ? { properties } : {}),
        },
      ],
    };
    if (cfg.tiktokTestEventCode) payload.test_event_code = cfg.tiktokTestEventCode;
    return payload;
  }

  private async sendMetaEvent(
    cfg: ResolvedMarketingConfig,
    args: Parameters<MarketingService['buildMetaPayload']>[1],
  ): Promise<MarketingTestPlatformResult> {
    const payload = this.buildMetaPayload(cfg, args);
    const url = `https://graph.facebook.com/${META_API_VERSION}/${encodeURIComponent(cfg.metaPixelId)}/events?access_token=${encodeURIComponent(cfg.metaAccessToken)}`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => ({}))) as { events_received?: number; error?: { message?: string } };
      if (!res.ok) {
        const message = json.error?.message || `Meta API HTTP ${res.status}`;
        return { configured: true, ok: false, eventId: args.eventId, usedTestCode: !!cfg.metaTestEventCode, message };
      }
      return {
        configured: true,
        ok: true,
        eventId: args.eventId,
        usedTestCode: !!cfg.metaTestEventCode,
        message: `Accepted (${json.events_received ?? 1} event${cfg.metaTestEventCode ? `, test code ${cfg.metaTestEventCode}` : ''}).`,
      };
    } catch (e) {
      return { configured: true, ok: false, eventId: args.eventId, usedTestCode: !!cfg.metaTestEventCode, message: (e as Error).message };
    }
  }

  private async sendTikTokEvent(
    cfg: ResolvedMarketingConfig,
    args: Parameters<MarketingService['buildTikTokPayload']>[1],
  ): Promise<MarketingTestPlatformResult> {
    const payload = this.buildTikTokPayload(cfg, args);
    try {
      const res = await fetch(TIKTOK_EVENTS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Access-Token': cfg.tiktokAccessToken },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
      if (!res.ok || (typeof json.code === 'number' && json.code !== 0)) {
        const message = json.message || `TikTok API HTTP ${res.status}`;
        return { configured: true, ok: false, eventId: args.eventId, usedTestCode: !!cfg.tiktokTestEventCode, message };
      }
      return {
        configured: true,
        ok: true,
        eventId: args.eventId,
        usedTestCode: !!cfg.tiktokTestEventCode,
        message: `Accepted${cfg.tiktokTestEventCode ? ` (test code ${cfg.tiktokTestEventCode})` : ''}.`,
      };
    } catch (e) {
      return { configured: true, ok: false, eventId: args.eventId, usedTestCode: !!cfg.tiktokTestEventCode, message: (e as Error).message };
    }
  }
}
