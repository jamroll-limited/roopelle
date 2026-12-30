import { z } from 'zod';
import { BD_PHONE_REGEX, normalizeBdPhone } from './bd';
import { CUTOFF_OVERRIDE_MODES } from './cutoff';
import { checkoutTrackingSchema } from './marketing';
import { ACCOUNT_TYPES, BANNER_LINK_TYPES, BANNER_PLACEMENTS, BULK_PURCHASE_MAX, BULK_PURCHASE_MAX_LINES, CUSTOM_DELIVERY_PROGRESS_STATUSES, CUSTOMER_TAGS, HOMEPAGE_SECTION_TYPES, MONEY_METHODS, ORDER_SOURCES, ORDER_STATUSES, PARTNER_KINDS, PRODUCT_COLLECTION_SOURCES, PRODUCT_SORTS, SUPPLIER_PAYMENT_METHODS } from './enums';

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
/** The wallet money goes to or comes from. Left out or empty: the default wallet of the payment method, if one is set. */
export const walletId = z.union([idSchema, z.literal('')]).nullish().transform((v) => v || undefined);

/* ---------- auth ---------- */
export const otpRequestSchema = z.object({ phone: phoneSchema, purpose: z.enum(['REGISTRATION', 'PASSWORD_RESET', 'PHONE_CHANGE', 'LOGIN']) });
export const otpCodeSchema = z.string().regex(/^\d{6}$/, 'Enter the six-digit SMS code');
/** Sign-in with a code sent to the Customer's mobile number instead of a password. */
export const otpLoginSchema = z.object({ phone: phoneSchema, code: otpCodeSchema, remember: z.boolean().optional() });
export const otpResetSchema = z.object({ phone: phoneSchema, code: otpCodeSchema, password: passwordSchema });
export const registerSchema = z.object({
  name: trimmed(120).min(2),
  /** Optional: a Customer is identified by phone and may add an email later. */
  email: emailSchema.optional(),
  phone: phoneSchema,
  code: otpCodeSchema,
  password: passwordSchema,
});
export const loginSchema = z
  .object({
    email: emailSchema.optional(),
    phone: phoneSchema.optional(),
    password: z.string().min(1).max(128),
    remember: z.boolean().optional(),
  })
  .refine((v) => v.email || v.phone, { message: 'Enter your email or mobile number', path: ['email'] });
export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: z.string().min(20).max(200), password: passwordSchema });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema });
const contact = { name: trimmed(120).min(2), phone: phoneSchema.transform(normalizeBdPhone) };
export const updateProfileSchema = z.strictObject({ ...contact, code: otpCodeSchema }).partial()
  .refine((v) => v.name !== undefined || v.phone !== undefined, 'Nothing to change')
  .refine((v) => !v.code || v.phone !== undefined, { message: 'Enter the new mobile number', path: ['phone'] });
export const dayText = z.iso.date().refine((d) => !d.startsWith('0000-'), 'Enter a valid date');
const staffDetails = z.object({ phone: contact.phone, joiningDate: dayText });
const staffAccess = { roles: z.array(z.string()).min(1), status: z.enum(['ACTIVE', 'DISABLED']).optional() };
export const staffCreateSchema = staffDetails.extend({ ...staffAccess, name: contact.name, email: emailSchema, password: passwordSchema });
export const staffUpdateSchema = staffDetails.partial().extend(staffAccess);
/** Staff edit of a Customer; at least one field. `smsOptOut` stops promotional SMS campaigns (order and sign-in SMS still go out). */
export const customerUpdateSchema = z
  .object({ status: z.enum(['ACTIVE', 'DISABLED']), name: trimmed(120).min(2), phone: phoneSchema, smsOptOut: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

/* ---------- SMS campaigns ---------- */
const filterId = z.string().trim().max(64).optional();
export const smsCampaignFilterSchema = z
  .object({ tag: z.enum(CUSTOMER_TAGS).optional(), divisionId: filterId, districtId: filterId, policeStationId: filterId, lastOrderFrom: dayText.optional(), lastOrderTo: dayText.optional() })
  .refine((f) => !f.lastOrderFrom || !f.lastOrderTo || f.lastOrderFrom <= f.lastOrderTo, 'Start date must not be after end date');
export type SmsCampaignFilter = z.infer<typeof smsCampaignFilterSchema>;
/** Preview and send take the same body, so the confirmed numbers are the ones that are sent. */
export const smsCampaignSchema = z.object({ message: z.string().trim().min(1, 'Write the message').max(1000), filter: smsCampaignFilterSchema });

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
  /** Optional on a saved address; checkout requires it (see checkoutSchema), so the delivery charge is the Police station's. */
  policeStationId: idSchema.optional().nullable(),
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
export const cartShippingSchema = z.object({ district: trimmed(80).optional(), policeStationId: idSchema.optional(), packagingOptionId: idSchema.optional() });
export const wishlistItemSchema = z.object({ productId: idSchema });

/* ---------- checkout ---------- */
/** A half-filled checkout form. Lenient on purpose: it is saved while the customer types, so a bad value is dropped, never reported. */
const draft = (max: number) => z.string().trim().transform((v) => v.slice(0, max) || null).nullish().catch(null);
export const incompleteCheckoutSchema = z.object({
  phone: z.string().max(40).catch(''), fullName: draft(120), email: z.string().trim().toLowerCase().email().max(254).nullish().catch(null), line1: draft(255), area: draft(120), district: draft(120),
  policeStationId: draft(64), customerNote: draft(1000), paymentMethod: z.enum(['cod', 'paystation', 'sslcommerz', 'stripe']).nullish().catch(null), packagingOptionId: draft(64),
});
export type IncompleteCheckoutInput = z.infer<typeof incompleteCheckoutSchema>;
export const checkoutSchema = z
  .object({
    email: emailSchema.optional().nullable(),
    phone: phoneSchema,
    shippingAddress: addressSchema.omit({ label: true, isDefaultBilling: true, isDefaultShipping: true }).extend({ area: trimmed(120).min(2, 'Choose your area'), policeStationId: z.string({ error: 'Choose your Police station' }).min(1, 'Choose your Police station').max(64) }),
    billingSameAsShipping: z.boolean().default(true),
    billingAddress: addressSchema.omit({ label: true, isDefaultBilling: true, isDefaultShipping: true }).optional(),
    packagingOptionId: idSchema.optional(),
    paymentMethod: z.enum(['cod', 'paystation', 'sslcommerz', 'stripe']),
    acceptTerms: z.literal(true, { error: 'Please agree to the terms to place your order' }),
    marketingConsent: z.boolean().optional(),
    customerNote: trimmed(1000).optional(),
    saveAddress: z.boolean().optional(),
    /** Client-calculated total shown to the customer; backend rejects if it no longer matches. */
    expectedTotal: moneySchema.optional(),
    /** Optional browser attribution identifiers for server-side Purchase matching (Meta CAPI / TikTok Events API). */
    tracking: checkoutTrackingSchema.optional(),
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
  /** Maximum retail price printed on the pack. Only the admin compares it with the sale price. */
  mrp: moneySchema.optional().nullable(),
  /** What the pack's barcode says, typed or scanned. Not unique: two variants may share one. Null clears it. */
  barcode: trimmed(64).optional().nullable(),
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
  mrp: moneySchema.nullish(),
  barcode: trimmed(64).nullish(),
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
  country: trimmed(80).optional().nullable(),
  description: z.string().max(5000).optional().nullable(),
  isFeatured: z.boolean().default(false),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  seoTitle: trimmed(200).optional().nullable(),
  seoDescription: trimmed(400).optional().nullable(),
});
/** A shop Roopelle buys stock from. The built-in "Opening stock" Supplier is never written through this. */
export const supplierInputSchema = z.object({
  name: trimmed(120).min(1),
  ownerName: trimmed(120).optional().nullable(),
  phone: phoneSchema.transform(normalizeBdPhone).optional().nullable(),
  address: trimmed(500).optional().nullable(),
  openingBalance: moneySchema.default('0'),
  /** Days after the invoice date a Purchase is due; blank for no agreed term. */
  creditDays: z.preprocess((v) => (v === '' ? null : typeof v === 'string' ? Number(v) : v), z.number().int('Use a whole number').min(0).max(365).nullish()),
  isActive: z.boolean().default(true),
});
export type SupplierInput = z.infer<typeof supplierInputSchema>;
/** A Bangladesh calendar month, YYYY-MM. */
export const monthSchema = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12');
const targetValue = moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero');
const targetOrders = z.number().int('Use a whole number').min(1, 'Use 1 or more').max(1_000_000).nullish();
/** Set or change a month Target: the month total and the whole list of per-Employee splits (the list replaces the old one). */
export const targetSaveSchema = z.object({
  salesValue: targetValue,
  orderCount: targetOrders,
  splits: z.array(z.object({ employeeId: idSchema, salesValue: targetValue, orderCount: targetOrders })).max(100).default([]),
}).refine((d) => new Set(d.splits.map((s) => s.employeeId)).size === d.splits.length, { path: ['splits'], message: 'An Employee is listed twice' });
export type TargetSaveInput = z.infer<typeof targetSaveSchema>;
export const targetProgressQuerySchema = z.object({ month: monthSchema.optional() });
/** A Supplier's offer, not a Purchase. Zero available means the shortage is for reporting only. */
export const purchaseIssueInputSchema = z.object({
  supplierId: idSchema,
  variantId: idSchema,
  requestedQuantity: z.number().int().min(1).max(1_000_000),
  availableQuantity: z.number().int().min(0).max(1_000_000),
  maxUnitPrice: moneySchema,
  quotedUnitPrice: moneySchema,
  note: trimmed(500).nullish(),
});
export type PurchaseIssueInput = z.infer<typeof purchaseIssueInputSchema>;
/** One Supplier invoice. Its lines each become a Batch once the Purchase is approved. */
export const purchaseInputSchema = z.object({
  supplierId: idSchema,
  invoiceNo: trimmed(80).optional().nullable(),
  purchasedAt: dayText,
  note: trimmed(500).optional().nullable(),
  /** Nothing is paid before approval, so anything above zero is refused; kept so an older client gets a clear error instead of a payment that is silently dropped. */
  paidNow: moneySchema.default('0'),
  lines: z.array(z.object({
    variantId: idSchema,
    quantity: z.number().int().min(1).max(1_000_000),
    unitCost: moneySchema,
    batchCode: trimmed(60).min(1, 'Enter the batch number'),
    expiresAt: dayText.optional().nullable(),
  })).min(1, 'Add at least one line').max(200),
  /** Purchase plan lines this invoice buys; saving the Purchase marks them done. */
  planLineIds: z.array(idSchema).max(200).optional(),
  /** The offer closed by this Purchase, even when buying fewer than the available units. */
  issueId: idSchema.optional(),
});
export type PurchaseInput = z.infer<typeof purchaseInputSchema>;
/** Several Supplier invoices saved together, all or none. An offer or plan line is bought through a single Purchase instead. */
export const bulkPurchaseInputSchema = z.object({
  purchases: z.array(purchaseInputSchema.omit({ planLineIds: true, issueId: true })).min(1, 'Add at least one purchase').max(BULK_PURCHASE_MAX, `Save at most ${BULK_PURCHASE_MAX} purchases at once`),
}).refine((b) => b.purchases.reduce((n, p) => n + p.lines.length, 0) <= BULK_PURCHASE_MAX_LINES, { path: ['purchases'], message: `Save at most ${BULK_PURCHASE_MAX_LINES} lines at once` });
export type BulkPurchaseInput = z.infer<typeof bulkPurchaseInputSchema>;
/** The Supplier's goods arrived; they wait for the quality check. */
export const purchaseReceiveSchema = z.object({ note: trimmed(500).nullish() });
export type PurchaseReceiveInput = z.infer<typeof purchaseReceiveSchema>;
/** The quality check, with every line of the Purchase in it. One damaged unit holds the whole Purchase. */
export const purchaseQaSchema = z.object({
  lines: z.array(z.object({ lineId: idSchema, damagedQuantity: z.number().int('Use a whole number').min(0, 'Enter 0 or more'), note: trimmed(300).nullish() })).min(1).max(200),
  note: trimmed(500).nullish(),
});
export type PurchaseQaInput = z.infer<typeof purchaseQaSchema>;
/**
 * The Supplier replaced every damaged unit. `lines` changes a damaged line's Batch number or expiry; a field left out stays as it is, and a null `expiresAt` clears it.
 * A line becomes one Batch, so the new values count for all its units.
 */
export const purchaseReplaceSchema = z.object({
  lines: z.array(z.object({ lineId: idSchema, batchCode: trimmed(60).min(1).optional(), expiresAt: dayText.nullish(), note: trimmed(300).nullish() })).max(200).default([]),
  note: trimmed(500).nullish(),
});
export type PurchaseReplaceInput = z.infer<typeof purchaseReplaceSchema>;
/** Approval puts the stock in and the total on the Supplier's ledger. `paidNow` pays part or all of it in the same step; the rest stays owed. */
export const purchaseApproveSchema = z.object({
  note: trimmed(500).nullish(),
  paidNow: moneySchema.default('0'),
  paymentMethod: z.enum(SUPPLIER_PAYMENT_METHODS).default('CASH'),
  paymentReference: trimmed(120).nullish(),
  accountId: walletId,
});
export type PurchaseApproveInput = z.infer<typeof purchaseApproveSchema>;
export const purchaseCancelSchema = z.object({ reason: trimmed(500).min(1, 'Say why this purchase is cancelled') });
export type PurchaseCancelInput = z.infer<typeof purchaseCancelSchema>;
const aboveZero = moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero');
/** A balance: like money, but it may be below zero (a bank overdraft). */
const balanceSchema = z.union([z.string(), z.number()]).transform((v) => String(v).replace(/,/g, '').trim()).refine((v) => /^-?\d{1,10}(\.\d{1,2})?$/.test(v), 'Enter an amount with at most 2 decimals');
/** Every reversal, reopening and cancellation says why. */
export const reasonSchema = z.object({ note: trimmed(500).min(1, 'Say why') });
/** A wallet. The opening balance is what was counted at the start of the opening date; both are locked once money has moved. */
export const financialAccountInputSchema = z.object({
  name: trimmed(80).min(1, 'Enter a name'),
  type: z.enum(ACCOUNT_TYPES),
  provider: trimmed(80).nullish().transform((v) => v || null),
  accountNumber: trimmed(60).nullish().transform((v) => v || null),
  openingBalance: balanceSchema.default('0'),
  openingDate: dayText,
  defaultForMethod: z.union([z.enum(MONEY_METHODS), z.literal('')]).nullish().transform((v) => v || null),
  isActive: z.boolean().default(true),
});
export type FinancialAccountInput = z.infer<typeof financialAccountInputSchema>;
/** Money moved between two wallets. `amount` arrives; `fee` is taken from the sender on top of it. */
export const accountTransferInputSchema = z.object({
  fromAccountId: idSchema,
  toAccountId: idSchema,
  amount: aboveZero,
  fee: moneySchema.default('0'),
  reference: trimmed(120).nullish(),
  note: trimmed(500).nullish(),
  /** The Bangladesh day it was moved; today when left out. */
  transferredAt: dayText.nullish(),
}).refine((v) => v.fromAccountId !== v.toAccountId, { path: ['toAccountId'], message: 'Choose two different wallets' });
export type AccountTransferInput = z.infer<typeof accountTransferInputSchema>;
/** Corrects a locked opening balance: a signed amount and why. */
export const openingAdjustmentSchema = z.object({ amount: balanceSchema.refine((v) => /[1-9]/.test(v), 'Enter an amount other than zero'), note: trimmed(500).min(1, 'Say why the opening balance was wrong') });
export type OpeningAdjustmentInput = z.infer<typeof openingAdjustmentSchema>;
/** The count at the end of a day. A difference needs a note; `postDifference` also moves the wallet to what was counted. */
export const cashClosingInputSchema = z.object({ accountId: idSchema, day: dayText, countedBalance: balanceSchema, note: trimmed(500).nullish(), postDifference: z.boolean().default(false) });
export type CashClosingInput = z.infer<typeof cashClosingInputSchema>;
/** Money paid to a Supplier outside a Purchase. Paying more than the balance needs `confirmAdvance`; BANK and BKASH need a reference. */
export const supplierPaymentInputSchema = z.object({
  amount: moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero'),
  method: z.enum(SUPPLIER_PAYMENT_METHODS),
  accountId: walletId,
  reference: trimmed(120).optional().nullable(),
  note: trimmed(500).optional().nullable(),
  /** The calendar day it was paid (Bangladesh time); today when left out. */
  paidAt: dayText.optional().nullable(),
  confirmAdvance: z.boolean().default(false),
}).refine((v) => v.method === 'CASH' || !!v.reference, { path: ['reference'], message: 'Enter the bank or mobile banking reference' });
export type SupplierPaymentInput = z.infer<typeof supplierPaymentInputSchema>;
/** A wrong payment is cancelled by a second row, never edited or deleted, so the reason is required. */
export const supplierPaymentReversalSchema = z.object({ note: trimmed(500).min(1, 'Say why this payment is reversed') });
/** Puts one Pathao invoice's payout in the wallet Pathao paid into. */
export const pathaoDepositSchema = z.object({ accountId: idSchema, receivedAt: dayText.optional().nullable() });
export type PathaoDepositInput = z.infer<typeof pathaoDepositSchema>;
/** Cash a Delivery man hands to the office. Paid off against his oldest unpaid orders first; whatever is left stays as his credit. */
export const cashReceiptInputSchema = z.object({
  amount: moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero'),
  note: trimmed(500).optional().nullable(),
  method: z.enum(MONEY_METHODS).default('CASH'),
  accountId: walletId,
  reference: trimmed(120).optional().nullable(),
  /** The Bangladesh day it was received; today when left out. */
  receivedAt: dayText.optional().nullable(),
}).refine((v) => v.method === 'CASH' || !!v.reference, { path: ['reference'], message: 'Enter the bank or mobile banking reference' });
export type CashReceiptInput = z.infer<typeof cashReceiptInputSchema>;
/** A wrong Cash receipt is cancelled by a second row, never edited or deleted, so the reason is required. */
export const cashReceiptReversalSchema = z.object({ note: trimmed(500).min(1, 'Say why this cash receipt is reversed') });
/** An Advance: money a Customer sent before delivery. The transaction ID is what stops one payment being claimed twice. */
export const advanceInputSchema = z.object({
  method: z.enum(MONEY_METHODS),
  transactionId: trimmed(120).min(1, 'Enter the transaction ID'),
  amount: moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero'),
  senderPhone: z.union([z.literal(''), phoneSchema]).nullish().transform((v) => (v ? normalizeBdPhone(v) : null)),
});
export type AdvanceInput = z.infer<typeof advanceInputSchema>;
/** Verifying puts the money in a wallet. */
export const advanceVerifySchema = z.object({ accountId: walletId });
export const advanceBulkVerifySchema = z.object({ ids: z.array(idSchema).min(1, 'Choose at least one Advance').max(100), accountId: walletId });
/** Rejecting an Advance needs the reason, which goes to the Order log. */
export const advanceRejectSchema = z.object({ reason: trimmed(500).min(1, 'Say why this Advance is rejected') });
/** Money given back to a Customer outside the system. `reference` is the transfer or voucher number. */
export const refundInputSchema = z.object({
  amount: moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero'),
  method: z.enum(MONEY_METHODS),
  reference: trimmed(120).optional().nullable(),
  note: trimmed(500).optional().nullable(),
  /** PENDING records a refund still to be paid. */
  status: z.enum(['PENDING', 'PAID']).default('PAID'),
  accountId: walletId,
}).refine((v) => v.status === 'PENDING' || !!v.reference, { path: ['reference'], message: 'Enter the transfer or voucher reference' });
/** Pays a pending Refund. */
export const refundPaySchema = z.object({ method: z.enum(MONEY_METHODS), reference: trimmed(120).min(1, 'Enter the transfer or voucher reference'), accountId: walletId });
export type RefundPayInput = z.infer<typeof refundPaySchema>;
export type RefundInput = z.infer<typeof refundInputSchema>;
/** A hand-added Purchase plan line: a variant, or free text for something not in the catalog. Lines for Product requests come from the requests themselves. */
export const purchasePlanLineInputSchema = z.object({
  variantId: idSchema.optional().nullable(),
  label: trimmed(200).optional().nullable(),
  quantity: z.number().int().min(1).max(1_000_000),
  note: trimmed(500).optional().nullable(),
}).refine((v) => v.variantId || v.label, { message: 'Choose a product or type a name', path: ['label'] });
export type PurchasePlanLineInput = z.infer<typeof purchasePlanLineInputSchema>;
/** Editing a line changes its quantity and note; a request or free-text line also gets the variant it will be bought as, so it can move into a Purchase. */
export const purchasePlanLinePatchSchema = z.object({
  quantity: z.number().int().min(1).max(1_000_000).optional(),
  note: trimmed(500).optional().nullable(),
  label: trimmed(200).optional().nullable(),
  variantId: idSchema.optional(),
});
export type PurchasePlanLinePatch = z.infer<typeof purchasePlanLinePatchSchema>;
export const attributeInputSchema = z.object({
  name: trimmed(80).min(1),
  slug: slugSchema.optional(),
  type: z.enum(['SELECT', 'COLOR', 'TEXT']).default('SELECT'),
  isFilterable: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  values: z.array(z.object({ id: idSchema.optional(), value: trimmed(80).min(1), slug: slugSchema.optional(), colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().nullable() })).default([]),
});

/* ---------- admin: orders / promotions / shipping / content ---------- */
export const orderStatusUpdateSchema = z.object({ status: z.enum(ORDER_STATUSES), note: trimmed(1000).optional(), notifyCustomer: z.boolean().default(true) });
const confirmLocation = z.object({ divisionId: idSchema, districtId: idSchema, policeStationId: idSchema });
export const confirmDeliveryQuery = confirmLocation.extend({ subtotal: moneySchema });
/** Only the order's shipping snapshot is editable. The station supplies the district name. */
export const orderConfirmSchema = z.object({
  items: z.array(z.object({ itemId: idSchema, quantity: z.number().int().min(1).max(100_000) })).max(200).optional(),
  shippingAddress: addressSchema.pick({ fullName: true, phone: true, line1: true, line2: true, area: true, city: true, postcode: true }).partial({ fullName: true, phone: true }).extend(confirmLocation.shape).optional(),
  packingPartnerId: idSchema.optional(),
  discount: moneySchema.optional(), deliveryCharge: moneySchema.optional(), deliveryDate: dayText.optional(), note: trimmed(1000).optional(),
});
export const orderRejectSchema = z.object({ reason: trimmed(120).min(1), note: trimmed(1000).optional() });
/** Cancel a Confirmed or Packed order with a reason from the `order.cancelReasons` setting. */
export const orderCancelSchema = orderRejectSchema;
export type OrderConfirmInput = z.infer<typeof orderConfirmSchema>;
/** Open a Handover for one in-house Delivery partner and the day he takes the parcels out (YYYY-MM-DD). */
export const handoverCreateSchema = z.object({ partnerId: idSchema, deliveryDate: dayText });
/** One scan: the invoice number printed on the label barcode (a scanner types it, then Enter). */
export const handoverScanSchema = z.object({ code: trimmed(40).min(1) });
/** The Delivery man's answer: the parcels he did not receive are listed, every other parcel is accepted. */
export const handoverAcceptSchema = z.object({ flagged: z.array(z.object({ orderId: idSchema, reason: trimmed(200).optional() })).max(500).default([]) });
export type HandoverCreateInput = z.infer<typeof handoverCreateSchema>;
/** What the Delivery man (or Store, for another order) reports for a Handed-over order: the outcome, the quantity the Customer kept per line, and the cash taken at the door. */
export const deliveryOutcomeSchema = z.object({
  outcome: z.enum(['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED']),
  /** Needed for Partial delivery only: every line of the order with the quantity kept (0 to the ordered quantity). Delivered and Returned ignore it. */
  lines: z.array(z.object({ itemId: idSchema, keptQuantity: z.number().int().min(0).max(100_000) })).max(200).default([]),
  cashCollected: z.union([z.string(), z.number()]).transform((v) => String(v).replace(/,/g, '').trim()).refine((v) => /^\d{1,10}(\.\d{1,2})?$/.test(v), 'Enter the cash collected, 0 or more, with at most 2 decimals'),
  note: trimmed(500).optional(),
});
export type DeliveryOutcomeInput = z.infer<typeof deliveryOutcomeSchema>;
/** A Manager changes an outcome that was already set: same fields, and the reason is required. */
export const outcomeChangeSchema = deliveryOutcomeSchema.extend({ note: trimmed(500).min(3, 'Write the reason for the change') });
/** Store records refused goods that were not brought back: one order line and how many units. */
export const missingGoodsSchema = z.object({ orderItemId: idSchema, quantity: z.number().int().min(1).max(100_000), note: trimmed(500).optional() });
export type MissingGoodsInput = z.infer<typeof missingGoodsSchema>;
/** Receive at least one unit. On a Partial delivery with an unknown split, 0 explicitly records that the Customer kept that whole line. */
export const returnIntakeSchema = z.object({
  lines: z.array(z.object({ orderItemId: idSchema, quantity: z.number().int().min(0).max(100_000) })).min(1, 'Add at least one line').max(200)
    .refine((lines) => lines.some((l) => l.quantity > 0), 'At least one unit must have come back'),
  reason: trimmed(80).min(1, 'Choose a reason'),
  note: trimmed(500).optional(),
});
export type ReturnIntakeInput = z.infer<typeof returnIntakeSchema>;
/**
 * Store's check of a Return: every line of it, with how many units are fit to sell again and how many are Unfit (a reason for those, or `opened`: opened cosmetics
 * are always Unfit). Units that are neither are missing and become Missing goods.
 */
export const returnCheckSchema = z.object({
  lines: z.array(z.object({
    lineId: idSchema,
    fit: z.number().int().min(0).max(100_000),
    unfit: z.number().int().min(0).max(100_000),
    opened: z.boolean().default(false),
    reason: trimmed(120).optional(),
  })).min(1).max(200),
});
export type ReturnCheckInput = z.infer<typeof returnCheckSchema>;
/** Write off Unfit stock: the reason is one of the Adjustment reasons in App settings. */
export const unfitWriteOffSchema = z.object({ quantity: z.number().int().min(1).max(100_000), reason: trimmed(80).min(1, 'Choose a reason'), note: trimmed(500).min(1, 'Write a note') });
export type UnfitWriteOffInput = z.infer<typeof unfitWriteOffSchema>;
/** Send Unfit stock back to the Supplier that sold the Batch. */
export const supplierReturnSchema = z.object({ quantity: z.number().int().min(1).max(100_000), note: trimmed(500).optional() });
export type SupplierReturnInput = z.infer<typeof supplierReturnSchema>;
/**
 * An order taken by phone or Facebook. The phone identifies the Customer (created from `name` when unknown); the address is a Police station plus a street line.
 * Without `deliveryCharge` the Police station's charge applies. `confirm` also runs Confirm, for staff who may.
 */
export const manualOrderSchema = z.object({
  phone: phoneSchema, name: trimmed(120).min(2), policeStationId: idSchema, line1: trimmed(255).min(3),
  items: z.array(z.object({ variantId: idSchema, quantity: z.number().int().min(1).max(1000) })).min(1, 'Add at least one item').max(100),
  discount: moneySchema.default('0'), deliveryCharge: moneySchema.optional(),
  source: z.enum(ORDER_SOURCES).exclude(['WEBSITE']), confirm: z.boolean().default(false),
  /** An existing Customer staff picked for a number nobody has yet: the number becomes one of theirs. */
  customerId: idSchema.optional(),
  email: emailSchema.optional(), area: trimmed(120).optional(), customerNote: trimmed(1000).optional(),
});
export type ManualOrderInput = z.infer<typeof manualOrderSchema>;
/**
 * Accept an incomplete order: any field left out keeps what the customer typed; the result must still be a valid manual order.
 * The discount is the exception: left out means none.
 */
export const incompleteConvertSchema = z.object({
  fullName: trimmed(120).optional(), phone: phoneSchema.optional(), email: z.union([z.literal(''), emailSchema]).nullish(), line1: trimmed(255).optional(), area: trimmed(120).optional(),
  policeStationId: idSchema.optional(), items: manualOrderSchema.shape.items.optional(), discount: moneySchema.optional(), deliveryCharge: moneySchema.optional(),
  customerNote: trimmed(1000).optional(), confirm: z.boolean().default(false),
});
export type IncompleteConvertInput = z.infer<typeof incompleteConvertSchema>;
export const shipmentInputSchema = z.object({ carrier: trimmed(80).min(1), trackingNumber: trimmed(120).optional(), trackingUrl: z.url({ protocol: /^https?$/, error: 'Enter a link that starts with https://' }).max(500).optional(), notifyCustomer: z.boolean().default(true) });
export const courierInputSchema = z.object({ carrier: trimmed(80), trackingNumber: trimmed(120).optional(), trackingUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/, error: 'Enter a link that starts with https://' }).max(500)]).optional(), notifyCustomer: z.boolean().default(false) });
/** Assigns an existing Delivery partner or a custom delivery man (name + phone) directly to an order, or clears it when both partnerId and name are empty. */
export const customDeliveryManSchema = z.object({
  partnerId: z.union([z.literal(''), idSchema]).nullish().transform((v) => (v ? v : null)),
  name: trimmed(120).nullish().transform((v) => (v ? v : null)),
  phone: trimmed(30).nullish().transform((v) => (v ? v : null)),
  note: trimmed(500).nullish().transform((v) => (v ? v : null)),
  deliveryStatus: z.enum(CUSTOM_DELIVERY_PROGRESS_STATUSES).optional(),
  notifyCustomer: z.boolean().default(false),
});
export type CustomDeliveryManInput = z.infer<typeof customDeliveryManSchema>;
/** Updates the in-progress delivery status of an order with an assigned Custom Delivery Man. Final outcomes use deliveryOutcomeSchema. */
export const customDeliveryStatusUpdateSchema = z.object({
  status: z.enum(CUSTOM_DELIVERY_PROGRESS_STATUSES),
  note: trimmed(500).optional(),
  notifyCustomer: z.boolean().default(false),
});
export type CustomDeliveryStatusUpdateInput = z.infer<typeof customDeliveryStatusUpdateSchema>;
/** Hands a Packed order directly to its assigned Custom Delivery Man (without barcode Handover scanning). */
export const directHandOverSchema = z.object({
  note: trimmed(500).optional(),
  notifyCustomer: z.boolean().default(false),
});
export type DirectHandOverInput = z.infer<typeof directHandOverSchema>;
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
/** An automatic Discount: applies by itself once the items total reaches `minSubtotal`; `maxDiscount` caps a PERCENT one. */
export const discountInputSchema = z.object({
  name: trimmed(80).min(1),
  minSubtotal: moneySchema,
  type: z.enum(['PERCENT', 'FIXED']),
  value: moneySchema.refine((v) => Number(v) > 0, 'Enter an amount above 0'),
  maxDiscount: moneySchema.optional().nullable(),
  isActive: z.boolean().default(true),
}).refine((d) => d.type !== 'PERCENT' || Number(d.value) <= 100, { path: ['value'], message: 'Percent cannot exceed 100' });
export const zoneInputSchema = z.object({
  name: trimmed(80).min(1),
  charge: moneySchema,
  freeOverAmount: moneySchema.optional().nullable(),
  estimatedDays: trimmed(40).optional().nullable(),
  codAllowed: z.boolean().default(true),
  isFallback: z.boolean().default(false),
  /** The default Delivery partner for the Zone's Police stations; null clears it. */
  deliveryPartnerId: idSchema.nullable().optional(),
});
export const stationInputSchema = z.object({ districtId: idSchema, name: trimmed(120).min(2), bnName: trimmed(120).optional().nullable() });
const pathaoId = z.number().int().positive().nullable().optional();
export const stationUpdateSchema = z.object({
  name: trimmed(120).min(2).optional(),
  bnName: trimmed(120).optional().nullable(),
  isActive: z.boolean().optional(),
  /** null clears the override so the Zone charge applies again. */
  chargeOverride: moneySchema.nullable().optional(),
  zoneId: idSchema.nullable().optional(),
  /** Wins over the Zone's default Delivery partner; null clears the override. */
  deliveryPartnerId: idSchema.nullable().optional(),
  /** Pathao's city, zone and area, chosen from the lists fetched from Pathao. All three are sent together; null clears (a zone needs its city, an area its zone). */
  pathaoCityId: pathaoId,
  pathaoZoneId: pathaoId,
  pathaoAreaId: pathaoId,
}).superRefine((s, ctx) => {
  const given = [s.pathaoCityId, s.pathaoZoneId, s.pathaoAreaId].filter((v) => v !== undefined).length;
  if (given > 0 && given < 3) ctx.addIssue({ code: 'custom', path: ['pathaoCityId'], message: 'Send the Pathao city, zone and area together (null clears one)' });
});
const partnerFields = z.object({
  kind: z.enum(PARTNER_KINDS),
  name: trimmed(120).min(1),
  phone: phoneSchema.transform(normalizeBdPhone).optional().nullable(),
  employeeId: idSchema.optional().nullable(),
  courierCode: trimmed(30).regex(/^[A-Za-z0-9_-]+$/, 'Letters, numbers, _ and - only').transform((v) => v.toUpperCase()).optional().nullable(),
  isActive: z.boolean().default(true),
});
/** An in-house partner is an Employee with the Delivery man Role; a courier is not linked to one. */
export const partnerInputSchema = partnerFields.superRefine((p, ctx) => {
  if (p.kind === 'IN_HOUSE') {
    if (!p.employeeId) ctx.addIssue({ code: 'custom', path: ['employeeId'], message: 'Choose the Delivery man Employee' });
    if (p.courierCode) ctx.addIssue({ code: 'custom', path: ['courierCode'], message: 'Only a courier has a courier code' });
  } else if (p.employeeId) ctx.addIssue({ code: 'custom', path: ['employeeId'], message: 'A courier is not linked to an Employee' });
});
/** Kind and Employee are fixed once a partner exists. */
export const partnerUpdateSchema = partnerFields.omit({ kind: true, employeeId: true });
/** A page of this store ("/sale"), never another site written as "//host". */
export const BANNER_STORE_PATH = /^\/(?!\/)\S*$/;
export const BANNER_WEB_URL = /^https?:\/\/[^\s/]+\S*$/i;
export const zoneStationsSchema = z.object({ stationIds: z.array(idSchema).min(1).max(1000).optional(), districtId: idSchema.optional() })
  .refine((d) => !!d.stationIds !== !!d.districtId, { path: ['stationIds'], message: 'Choose Police stations or one district' });
export const bannerInputSchema = z.object({
  title: trimmed(200).optional().nullable(),
  subtitle: trimmed(400).optional().nullable(),
  eyebrow: trimmed(100).optional().nullable(),
  imageUrl: z.string().max(500).min(1),
  mobileImageUrl: z.string().max(500).optional().nullable(),
  linkType: z.enum(BANNER_LINK_TYPES).optional().nullable(),
  linkValue: trimmed(500).optional().nullable(),
  ctaLabel: trimmed(60).optional().nullable(),
  placement: z.enum(BANNER_PLACEMENTS),
  position: z.number().int().default(0),
  isActive: z.boolean().default(true),
  startsAt: z.coerce.date().optional().nullable(),
  endsAt: z.coerce.date().optional().nullable(),
}).superRefine((b, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: 'custom', path: ['linkValue'], message });
  if (!b.linkType) return;
  const v = b.linkValue ?? '';
  if (!v) return bad('Choose where the banner goes');
  if (b.linkType === 'OFFER_PAGE' && !BANNER_STORE_PATH.test(v)) bad('Use a page of this store, starting with /');
  if (b.linkType === 'URL' && !BANNER_STORE_PATH.test(v) && !BANNER_WEB_URL.test(v)) bad('Use a web address starting with http:// or https://, or a page starting with /');
}).transform((b) => ({ ...b, linkType: b.linkType ?? null, linkValue: b.linkType ? b.linkValue : null }));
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

/* ---------- expenses: templates, budgets, months, policy ---------- */
export const recurringExpenseSchema = z.object({
  category: trimmed(80).min(1, 'Choose a category'),
  defaultAmount: moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero'),
  paymentMethod: z.preprocess((v) => v || null, z.enum(MONEY_METHODS).nullable()),
  accountId: walletId,
  dayOfMonth: z.coerce.number().int('Use a whole number').min(1).max(31),
  paidBy: trimmed(120).min(1, 'Enter who pays'),
  note: trimmed(500).nullish().transform((v) => v || null),
  isActive: z.boolean().default(true),
});
export type RecurringExpenseInput = z.infer<typeof recurringExpenseSchema>;
/** A month's budgets, replacing the ones it had. */
export const expenseBudgetsSchema = z.object({
  month: monthSchema,
  items: z.array(z.object({ category: trimmed(80).min(1), limitAmount: moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero') })).max(60).refine((l) => new Set(l.map((x) => x.category)).size === l.length, 'A category is listed twice'),
});
export const expensePolicySchema = z.object({
  /** Expenses above it wait for approval; null for none. */
  approvalThreshold: z.preprocess((v) => (v === '' ? null : v), moneySchema.nullable()),
  courierCategories: z.array(trimmed(60).min(1)).max(30),
});
export const expenseMonthSchema = z.object({ month: monthSchema, open: z.boolean(), note: trimmed(500).nullish() }).refine((v) => !v.open || !!v.note, { path: ['note'], message: 'Say why the month is reopened' });
/** Puts a record that reached no wallet into one. */
export const placeInWalletSchema = z.object({ type: z.enum(['advance', 'refund', 'cash-receipt', 'supplier-payment', 'expense', 'payment']), id: idSchema, accountId: idSchema });
export type PlaceInWalletInput = z.infer<typeof placeInWalletSchema>;

/* ---------- daily operations cutoff ---------- */
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time as HH:mm');
const cutoffFields = {
  enabled: z.boolean(),
  cutoffTime: clockTime,
  reopenTime: clockTime,
  activeDays: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one day').max(7).transform((d) => [...new Set(d)].sort((a, b) => a - b)),
  lockScope: z.strictObject({ dispatch: z.boolean(), packing: z.boolean(), confirm: z.boolean() }).refine((s) => s.dispatch || s.packing || s.confirm, 'Choose at least one operation to lock'),
  allowSuperAdminBypass: z.boolean(),
};
/** The whole `operations.cutoff` setting, as stored. */
export const cutoffSettingsSchema = z
  .strictObject({
    ...cutoffFields,
    override: z.strictObject({ date: dayText, mode: z.enum(CUTOFF_OVERRIDE_MODES), extendedCutoffTime: clockTime.optional(), reason: z.string(), updatedByName: z.string(), updatedAt: z.iso.datetime() }).nullable(),
  })
  .refine((s) => s.cutoffTime !== s.reopenTime, { path: ['reopenTime'], message: 'The reopen time must differ from the cutoff time' });
/** What the settings form changes: any part of the schedule, never today's override. */
export const cutoffUpdateSchema = z.strictObject(cutoffFields).partial();
export type CutoffUpdateInput = z.infer<typeof cutoffUpdateSchema>;
export const cutoffOverrideSchema = z
  .strictObject({ mode: z.enum(CUTOFF_OVERRIDE_MODES), extendedCutoffTime: clockTime.optional(), reason: trimmed(300).min(1, 'Give a reason') })
  .refine((o) => (o.mode === 'EXTENDED') === (o.extendedCutoffTime !== undefined), { path: ['extendedCutoffTime'], message: 'Give the new cutoff time for an extension, and only then' });
export type CutoffOverrideInput = z.infer<typeof cutoffOverrideSchema>;
