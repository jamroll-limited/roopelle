import { z } from 'zod';

/** Setting key prefix for marketing configuration stored in the Setting table (never exposed via public /settings). */
export const MARKETING_SETTING_KEY = 'marketing.config';

const optStr = (max: number) => z.string().trim().max(max).optional().default('');
const optRegex = (re: RegExp, msg: string, max: number) =>
  z.string().trim().max(max).refine((v) => !v || re.test(v), msg).optional().default('');

/** Admin input for saving marketing & tracking settings. Access tokens: undefined = keep existing, "" = clear, non-empty = replace. */
export const marketingConfigInputSchema = z.object({
  gtmId: optRegex(/^GTM-[A-Z0-9]{4,20}$/i, 'Enter a valid GTM Container ID (e.g. GTM-XXXXXXX)', 32).transform((v) => v.toUpperCase()),
  gtmEnabled: z.boolean().default(false),
  ga4Id: optRegex(/^G-[A-Z0-9]{6,20}$/i, 'Enter a valid GA4 Measurement ID (e.g. G-XXXXXXXXXX)', 32).transform((v) => v.toUpperCase()),
  ga4Enabled: z.boolean().default(false),
  ga4DebugMode: z.boolean().default(false),
  metaPixelId: optRegex(/^\d{5,25}$/, 'Meta Pixel ID must contain only digits', 32),
  metaEnabled: z.boolean().default(false),
  metaCapiEnabled: z.boolean().default(false),
  metaAccessToken: z.string().trim().max(512).optional(),
  metaTestEventCode: optStr(64),
  tiktokPixelId: optRegex(/^[A-Za-z0-9_-]{6,40}$/, 'Enter a valid TikTok Pixel ID', 48),
  tiktokEnabled: z.boolean().default(false),
  tiktokEventsApiEnabled: z.boolean().default(false),
  tiktokAccessToken: z.string().trim().max(512).optional(),
  tiktokTestEventCode: optStr(64),
  clarityId: optRegex(/^[A-Za-z0-9]{5,32}$/, 'Enter a valid Microsoft Clarity Project ID', 32),
  clarityEnabled: z.boolean().default(false),
});
export type MarketingConfigInput = z.infer<typeof marketingConfigInputSchema>;

/** Public configuration returned to the storefront. Never includes API tokens or test event codes. */
export interface PublicMarketingConfigDTO {
  gtmId: string;
  gtmEnabled: boolean;
  ga4Id: string;
  ga4Enabled: boolean;
  ga4DebugMode: boolean;
  metaPixelId: string;
  metaEnabled: boolean;
  metaCapiEnabled: boolean;
  tiktokPixelId: string;
  tiktokEnabled: boolean;
  tiktokEventsApiEnabled: boolean;
  clarityId: string;
  clarityEnabled: boolean;
}

/** Admin view of marketing configuration. Secret tokens are returned only as presence/source flags + masked suffix. */
export interface AdminMarketingConfigDTO extends PublicMarketingConfigDTO {
  metaAccessTokenSet: boolean;
  metaAccessTokenMasked: string;
  metaTestEventCode: string;
  tiktokAccessTokenSet: boolean;
  tiktokAccessTokenMasked: string;
  tiktokTestEventCode: string;
  envFallbacks: {
    gtmId: boolean;
    ga4Id: boolean;
    metaPixelId: boolean;
    metaAccessToken: boolean;
    metaTestEventCode: boolean;
    tiktokPixelId: boolean;
    tiktokAccessToken: boolean;
    tiktokTestEventCode: boolean;
    clarityId: boolean;
  };
}

export const MARKETING_SERVER_EVENTS = [
  'PageView',
  'ViewContent',
  'AddToCart',
  'AddToWishlist',
  'InitiateCheckout',
  'AddPaymentInfo',
  'Search',
  'Lead',
  'CompleteRegistration',
  'Contact',
] as const;
export type MarketingServerEventName = (typeof MARKETING_SERVER_EVENTS)[number];

export const marketingContentItemSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().max(250).optional(),
  category: z.string().trim().max(200).optional(),
  brand: z.string().trim().max(120).optional(),
  variant: z.string().trim().max(120).optional(),
  quantity: z.number().int().min(1).max(1000).default(1),
  price: z.number().min(0).max(100_000_000),
});
export type MarketingContentItem = z.infer<typeof marketingContentItemSchema>;

/** Storefront → Backend server-side event relay (deduplicated with browser pixels via eventId). */
export const marketingTrackEventSchema = z.object({
  eventName: z.enum(MARKETING_SERVER_EVENTS),
  eventId: z.string().trim().min(6).max(120),
  eventSourceUrl: z.string().trim().url().max(1000),
  referrer: z.string().trim().max(1000).optional(),
  value: z.number().min(0).max(100_000_000).optional(),
  currency: z.string().trim().length(3).default('BDT'),
  contentName: z.string().trim().max(250).optional(),
  contentCategory: z.string().trim().max(200).optional(),
  contentIds: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  contents: z.array(marketingContentItemSchema).max(100).optional(),
  searchString: z.string().trim().max(200).optional(),
  fbp: z.string().trim().max(200).optional(),
  fbc: z.string().trim().max(200).optional(),
  ttp: z.string().trim().max(200).optional(),
  ttclid: z.string().trim().max(200).optional(),
  user: z.object({
    email: z.string().trim().max(254).optional(),
    phone: z.string().trim().max(32).optional(),
    name: z.string().trim().max(120).optional(),
    city: z.string().trim().max(120).optional(),
  }).optional(),
});
export type MarketingTrackEventInput = z.infer<typeof marketingTrackEventSchema>;

/** Attribution cookies/identifiers optionally passed during checkout so server-side Purchase matches browser events. */
export const checkoutTrackingSchema = z.object({
  fbp: z.string().trim().max(200).optional(),
  fbc: z.string().trim().max(200).optional(),
  ttp: z.string().trim().max(200).optional(),
  ttclid: z.string().trim().max(200).optional(),
  sourceUrl: z.string().trim().max(1000).optional(),
});
export type CheckoutTrackingInput = z.infer<typeof checkoutTrackingSchema>;

export const marketingTestSchema = z.object({
  platform: z.enum(['meta', 'tiktok', 'both']).default('both'),
});
export type MarketingTestInput = z.infer<typeof marketingTestSchema>;

export interface MarketingTestPlatformResult {
  configured: boolean;
  ok: boolean;
  eventId: string;
  usedTestCode: boolean;
  message: string;
}

export interface MarketingTestResultDTO {
  meta?: MarketingTestPlatformResult;
  tiktok?: MarketingTestPlatformResult;
}

/** Deterministic Purchase event ID shared by browser pixels (OrderView) and server-side CAPI/Events API (OrdersService). */
export const purchaseEventId = (orderNumber: string) => `purchase_${orderNumber}`;
