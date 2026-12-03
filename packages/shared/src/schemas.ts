import { z } from 'zod';
import { BD_PHONE_REGEX } from './bd';
import { HOMEPAGE_SECTION_TYPES, ORDER_STATUSES, PRODUCT_COLLECTION_SOURCES, PRODUCT_SORTS } from './enums';

/* ---------- primitives ---------- */
const trimmed = (max = 255) => z.string().trim().max(max);
export const moneySchema = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).replace(/,/g, '').trim())
  .refine((v) => /^\d{1,10}(\.\d{1,2})?$/.test(v), 'Must be a positive amount with at most 2 decimals');
export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(200)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens');
export const skuSchema = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._\-/]+$/, 'Invalid SKU characters');
export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const phoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .refine((v) => BD_PHONE_REGEX.test(v), 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
export const passwordSchema = z
  .string()
  .min(8, 'At least 8 characters')
  .max(128)
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), 'Use letters and numbers');
export const idSchema = z.string().min(1).max(64);

/* ---------- auth ---------- */
export const registerSchema = z.object({
  name: trimmed(120).min(2),
  email: emailSchema,
  phone: phoneSchema.optional().or(z.literal('').transform(() => undefined)),
  password: passwordSchema,
});
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
  remember: z.boolean().optional(),
});
export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: z.string().min(20).max(200), password: passwordSchema });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema });
export const updateProfileSchema = z.object({
  name: trimmed(120).min(2).optional(),
  phone: phoneSchema.optional(),
});

/* ---------- address ---------- */
export const addressSchema = z.object({
  label: trimmed(40).optional(),
  fullName: trimmed(120).min(2),
  phone: phoneSchema,
  line1: trimmed(255).min(3),
  line2: trimmed(255).optional(),
  area: trimmed(120).optional(),
  city: trimmed(120).optional(),
  district: trimmed(80).min(2),
  postcode: trimmed(12).optional(),
  country: z.string().length(2).default('BD'),
  isDefaultShipping: z.boolean().optional(),
  isDefaultBilling: z.boolean().optional(),
});
export type AddressInput = z.infer<typeof addressSchema>;

/* ---------- catalog query ---------- */
const csv = z
  .union([z.string(), z.array(z.string())])
  .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean))
  .optional();
/** Query-string boolean. z.coerce.boolean() would turn the string "false" into true. */
export const queryBool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1')
  .optional();
export const productListQuerySchema = z.object({
  q: trimmed(120).optional(),
  category: z.string().max(300).optional(), // category path e.g. "hair/shampoos"
  brand: csv, // brand slugs
  attr: z.record(z.string(), z.string()).optional(), // attr[skin-type]=dry,oily
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  inStock: queryBool,
  onSale: queryBool,
  featured: queryBool,
  ids: csv,
  sort: z.enum(PRODUCT_SORTS).default('default'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  perPage: z.coerce.number().int().min(1).max(48).default(12),
});
export type ProductListQuery = z.infer<typeof productListQuerySchema>;

export const searchSuggestQuerySchema = z.object({ q: trimmed(120).min(1), limit: z.coerce.number().int().min(1).max(10).default(6) });

/* ---------- cart / wishlist ---------- */
export const addCartItemSchema = z.object({ variantId: idSchema, quantity: z.number().int().min(1).max(99).default(1) });
export const updateCartItemSchema = z.object({ quantity: z.number().int().min(0).max(99) });
export const applyCouponSchema = z.object({ code: trimmed(50).min(2).transform((v) => v.toUpperCase()) });
export const cartShippingSchema = z.object({ district: trimmed(80).optional(), shippingMethodId: idSchema.optional(), packagingOptionId: idSchema.optional() });
export const wishlistItemSchema = z.object({ productId: idSchema });

/* ---------- checkout ---------- */
export const checkoutSchema = z
  .object({
    email: emailSchema.optional().nullable(),
    phone: phoneSchema,
    shippingAddress: addressSchema.omit({ label: true, isDefaultBilling: true, isDefaultShipping: true }).extend({ area: trimmed(120).min(2, 'Choose your area') }),
    billingSameAsShipping: z.boolean().default(true),
    billingAddress: addressSchema.omit({ label: true, isDefaultBilling: true, isDefaultShipping: true }).optional(),
    shippingMethodId: idSchema,
    packagingOptionId: idSchema.optional(),
    paymentMethod: z.enum(['cod', 'sslcommerz', 'stripe']),
    acceptTerms: z.literal(true, { error: 'Please agree to the terms to place your order' }),
    marketingConsent: z.boolean().optional(),
    customerNote: trimmed(1000).optional(),
    saveAddress: z.boolean().optional(),
    /** Client-calculated total shown to the customer; backend rejects if it no longer matches. */
    expectedTotal: moneySchema.optional(),
  })
  .refine((d) => d.billingSameAsShipping || !!d.billingAddress, { path: ['billingAddress'], message: 'Billing address is required' })
  .refine((d) => !d.marketingConsent || !!d.email, { path: ['email'], message: 'Enter your email to receive offers, or untick the box' });
export type CheckoutInput = z.infer<typeof checkoutSchema>;

export const trackOrderSchema = z.object({ orderNumber: trimmed(30).min(3), email: emailSchema.optional(), phone: phoneSchema.optional() })
  .refine((d) => d.email || d.phone, { message: 'Email or phone is required', path: ['email'] });

/* ---------- requests ---------- */
export const contactRequestSchema = z.object({
  name: trimmed(120).min(2),
  phone: phoneSchema,
  email: emailSchema,
  subject: trimmed(200).min(2),
  message: trimmed(5000).min(5),
});
export const productRequestSchema = z.object({
  productName: trimmed(200).min(2),
  brandName: trimmed(120).min(1),
  contact: trimmed(254).min(5), // email or phone
  referenceUrl: z.string().url().max(500).optional().or(z.literal('').transform(() => undefined)),
});
export const newsletterSchema = z.object({ email: emailSchema });
export const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  title: trimmed(150).optional(),
  body: trimmed(3000).min(5),
  name: trimmed(120).min(2).optional(),
  email: emailSchema.optional(),
});

/* ---------- admin: catalogue ---------- */
export const variantInputSchema = z.object({
  id: idSchema.optional(),
  sku: skuSchema.optional().nullable(),
  name: trimmed(200).optional(),
  regularPrice: moneySchema,
  salePrice: moneySchema.optional().nullable(),
  saleStartsAt: z.coerce.date().optional().nullable(),
  saleEndsAt: z.coerce.date().optional().nullable(),
  costPrice: moneySchema.optional().nullable(),
  stockQuantity: z.number().int().min(0).max(1_000_000).default(0),
  trackInventory: z.boolean().default(true),
  allowBackorder: z.boolean().default(false),
  lowStockThreshold: z.number().int().min(0).max(100000).optional().nullable(),
  weightGrams: z.number().int().min(0).optional().nullable(),
  imageId: idSchema.optional().nullable(),
  isActive: z.boolean().default(true),
  /** attribute slug → value slug, e.g. { size: "50ml" } */
  attributes: z.record(z.string(), z.string()).default({}),
}).refine((v) => v.salePrice == null || Number(v.salePrice) < Number(v.regularPrice), {
  path: ['salePrice'],
  message: 'Sale price must be lower than the regular price',
});
export type VariantInput = z.infer<typeof variantInputSchema>;

export const productInputSchema = z
  .object({
    name: trimmed(250).min(2),
    slug: slugSchema.optional(),
    sku: skuSchema.optional().nullable(),
    type: z.enum(['SIMPLE', 'VARIABLE']).default('SIMPLE'),
    status: z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED']).default('DRAFT'),
    shortDescription: z.string().max(5000).optional().nullable(),
    description: z.string().max(100000).optional().nullable(),
    brandId: idSchema.optional().nullable(),
    categoryIds: z.array(idSchema).max(20).default([]),
    primaryCategoryId: idSchema.optional().nullable(),
    tags: z.array(trimmed(60).min(1)).max(30).default([]),
    isFeatured: z.boolean().default(false),
    isNew: z.boolean().default(false),
    seoTitle: trimmed(200).optional().nullable(),
    seoDescription: trimmed(400).optional().nullable(),
    lengthMm: z.number().int().min(0).optional().nullable(),
    widthMm: z.number().int().min(0).optional().nullable(),
    heightMm: z.number().int().min(0).optional().nullable(),
    /** Non-variation specification attributes: slug → values */
    specs: z.record(z.string(), z.array(z.string())).default({}),
    variants: z.array(variantInputSchema).min(1).max(200),
    imageIds: z.array(idSchema).max(30).default([]),
    /** This product's own returns text. Left out: unchanged. Null: use the store's settings. */
    returnWindow: trimmed(200).nullish(),
    /** One rule per line. Left out: unchanged. Null: use the store's settings. */
    returnRules: z.string().max(5000).nullish(),
  })
  .refine((p) => p.type === 'VARIABLE' || p.variants.length === 1, { path: ['variants'], message: 'Simple products have exactly one variant' })
  .refine((p) => { const s = p.variants.flatMap((v) => (v.sku ? [v.sku.toLowerCase()] : [])); return new Set(s).size === s.length; }, { path: ['variants'], message: 'Variant SKUs must be unique' });
export type ProductInput = z.infer<typeof productInputSchema>;

/**
 * A change to one saved product. Only the fields sent change; null clears a field.
 * `variants`, when sent, is the complete list to keep, in order: an item with an id changes only the fields it names,
 * an item without one is a new variation, and saved variations left out stop being sold (they stay for order history).
 * No defaults here, so nothing unsent is ever filled in.
 */
export const variantPatchSchema = z.object({
  id: idSchema.optional(),
  sku: skuSchema.nullish(),
  regularPrice: moneySchema.optional(),
  salePrice: moneySchema.nullish(),
  isActive: z.boolean().optional(),
  imageId: idSchema.nullish(),
  /** Opening stock of a new variation. Saved stock changes through inventory adjustments. */
  stockQuantity: z.number().int().min(0).max(1_000_000).optional(),
  trackInventory: z.boolean().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});
export type VariantPatch = z.infer<typeof variantPatchSchema>;
export const productPatchSchema = z.object({
  name: trimmed(250).min(2).optional(),
  sku: skuSchema.nullish(),
  type: z.enum(['SIMPLE', 'VARIABLE']).optional(),
  shortDescription: z.string().max(5000).nullish(),
  description: z.string().max(100000).nullish(),
  brandId: idSchema.nullish(),
  imageIds: z.array(idSchema).max(30).optional(),
  variants: z.array(variantPatchSchema).min(1).max(200).optional(),
  returnWindow: trimmed(200).nullish(),
  returnRules: z.string().max(5000).nullish(),
}).refine((p) => Object.values(p).some((v) => v !== undefined), { message: 'Nothing to change' });
export type ProductPatch = z.infer<typeof productPatchSchema>;

export const categoryInputSchema = z.object({
  name: trimmed(120).min(1),
  slug: slugSchema.optional(),
  parentId: idSchema.optional().nullable(),
  description: z.string().max(5000).optional().nullable(),
  imageUrl: z.string().max(500).optional().nullable(),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
  showInMenu: z.boolean().default(false),
  seoTitle: trimmed(200).optional().nullable(),
  seoDescription: trimmed(400).optional().nullable(),
});
export const brandInputSchema = z.object({
  name: trimmed(120).min(1),
  slug: slugSchema.optional(),
  logoUrl: z.string().max(500).optional().nullable(),
  description: z.string().max(5000).optional().nullable(),
  isFeatured: z.boolean().default(false),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  seoTitle: trimmed(200).optional().nullable(),
  seoDescription: trimmed(400).optional().nullable(),
});
export const attributeInputSchema = z.object({
  name: trimmed(80).min(1),
  slug: slugSchema.optional(),
  type: z.enum(['SELECT', 'COLOR', 'TEXT']).default('SELECT'),
  isFilterable: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  values: z.array(z.object({ id: idSchema.optional(), value: trimmed(80).min(1), slug: slugSchema.optional(), colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().nullable() })).default([]),
});
export const stockAdjustmentSchema = z.object({
  variantId: idSchema,
  mode: z.enum(['set', 'delta']),
  quantity: z.number().int().min(-1_000_000).max(1_000_000),
  note: trimmed(300).optional(),
});

/* ---------- admin: orders / promotions / shipping / content ---------- */
export const orderStatusUpdateSchema = z.object({ status: z.enum(ORDER_STATUSES), note: trimmed(1000).optional(), notifyCustomer: z.boolean().default(true) });
export const shipmentInputSchema = z.object({ carrier: trimmed(80).min(1), trackingNumber: trimmed(120).optional(), trackingUrl: z.url({ protocol: /^https?$/, error: 'Enter a link that starts with https://' }).max(500).optional(), notifyCustomer: z.boolean().default(true) });
export const courierInputSchema = z.object({ carrier: trimmed(80), trackingNumber: trimmed(120).optional(), trackingUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/, error: 'Enter a link that starts with https://' }).max(500)]).optional(), notifyCustomer: z.boolean().default(false) });
export const packagingInputSchema = z.object({ name: trimmed(80).min(1), imageUrl: z.string().max(500).optional().nullable(), price: moneySchema.default('0'), freeOverAmount: moneySchema.optional().nullable(), features: z.array(trimmed(80).min(1)).max(6).default([]), isActive: z.boolean().default(true), sortOrder: z.number().int().default(0) });
export const couponInputSchema = z.object({
  code: trimmed(50).min(2).transform((v) => v.toUpperCase()).refine((v) => /^[A-Z0-9_-]+$/.test(v), 'Letters, numbers, _ and - only'),
  description: trimmed(300).optional().nullable(),
  type: z.enum(['PERCENT', 'FIXED', 'FREE_SHIPPING']),
  value: moneySchema.default('0'),
  minSubtotal: moneySchema.optional().nullable(),
  maxDiscount: moneySchema.optional().nullable(),
  startsAt: z.coerce.date().optional().nullable(),
  endsAt: z.coerce.date().optional().nullable(),
  usageLimit: z.number().int().min(1).optional().nullable(),
  usageLimitPerCustomer: z.number().int().min(1).optional().nullable(),
  excludeSaleItems: z.boolean().default(false),
  productIds: z.array(idSchema).default([]),
  categoryIds: z.array(idSchema).default([]),
  isActive: z.boolean().default(true),
}).refine((c) => c.type !== 'PERCENT' || Number(c.value) <= 100, { path: ['value'], message: 'Percent cannot exceed 100' });
export const shippingZoneInputSchema = z.object({
  name: trimmed(80).min(1),
  districts: z.array(trimmed(80)).default([]),
  isFallback: z.boolean().default(false),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});
export const shippingMethodInputSchema = z.object({
  zoneId: idSchema,
  name: trimmed(80).min(1),
  description: trimmed(200).optional().nullable(),
  cost: moneySchema,
  freeOverAmount: moneySchema.optional().nullable(),
  minOrderAmount: moneySchema.optional().nullable(),
  codAllowed: z.boolean().default(true),
  estimatedDays: trimmed(40).optional().nullable(),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});
export const bannerInputSchema = z.object({
  title: trimmed(200).optional().nullable(),
  subtitle: trimmed(400).optional().nullable(),
  eyebrow: trimmed(100).optional().nullable(),
  imageUrl: z.string().max(500).min(1),
  mobileImageUrl: z.string().max(500).optional().nullable(),
  linkUrl: z.string().max(500).optional().nullable(),
  ctaLabel: trimmed(60).optional().nullable(),
  placement: z.enum(['HERO', 'OFFER', 'STRIP', 'PROMO', 'CATEGORY']),
  position: z.number().int().default(0),
  isActive: z.boolean().default(true),
  startsAt: z.coerce.date().optional().nullable(),
  endsAt: z.coerce.date().optional().nullable(),
});
export const homepageSectionInputSchema = z.object({
  type: z.enum(HOMEPAGE_SECTION_TYPES),
  key: slugSchema.optional(),
  title: trimmed(200).optional().nullable(),
  subtitle: trimmed(500).optional().nullable(),
  eyebrow: trimmed(100).optional().nullable(),
  position: z.number().int().default(0),
  isActive: z.boolean().default(true),
  startsAt: z.coerce.date().optional().nullable(),
  endsAt: z.coerce.date().optional().nullable(),
  config: z
    .object({
      source: z.enum(PRODUCT_COLLECTION_SOURCES).optional(),
      productIds: z.array(idSchema).optional(),
      categoryIds: z.array(idSchema).optional(),
      categoryPath: z.string().optional(),
      brandIds: z.array(idSchema).optional(),
      bannerIds: z.array(idSchema).optional(),
      promotionId: idSchema.optional(),
      limit: z.number().int().min(1).max(60).optional(),
      columns: z.number().int().min(2).max(6).optional(),
      /** grid: rows of cards. carousel: one scrolling row. showcase: large full-width tiles. */
      layout: z.enum(['grid', 'carousel', 'showcase']).optional(),
      loadMore: z.boolean().optional(),
      viewMoreUrl: z.string().max(300).optional(),
      ctaLabel: z.string().max(60).optional(),
      ctaUrl: z.string().max(300).optional(),
      imageUrl: z.string().max(500).optional(),
      items: z.array(z.object({ title: z.string().max(120), text: z.string().max(400).optional(), value: z.string().max(40).optional(), icon: z.string().max(40).optional() })).optional(),
    })
    .default({}),
});
export type HomepageSectionInput = z.infer<typeof homepageSectionInputSchema>;

export const importOptionsSchema = z.object({
  mode: z.enum(['create_only', 'update_only', 'upsert']).default('create_only'),
  updateFields: z.array(z.enum(['name', 'description', 'shortDescription', 'prices', 'stock', 'categories', 'brand', 'images', 'seo', 'status', 'attributes'])).optional(),
  createCategories: z.boolean().default(true),
  createBrands: z.boolean().default(true),
  createAttributes: z.boolean().default(true),
  importImages: z.boolean().default(true),
  /** FILE: published records become active, the rest drafts. */
  defaultStatus: z.enum(['DRAFT', 'ACTIVE', 'FILE']).default('DRAFT'),
  /** Import only the first products of the file, to try it out. */
  limit: z.number().int().min(1).max(20_000).optional(),
  confirmOverwrite: z.boolean().default(false),
});
export type ImportOptions = z.infer<typeof importOptionsSchema>;
