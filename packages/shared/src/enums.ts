export const ORDER_STATUSES = [
  'PENDING',
  'REJECTED',
  'CONFIRMED',
  'PACKED',
  'HANDED_OVER',
  'DELIVERED',
  'PARTIAL_DELIVERY',
  'RETURNED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Allowed order status transitions (docs/admin-upgrade/02-spec.md "Order lifecycle"). Enforced by OrdersService.assertMove.
 * Anything not listed is rejected. Rejected, Delivered, Partial delivery, Returned and Cancelled are final.
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['REJECTED', 'CONFIRMED'],
  REJECTED: [],
  CONFIRMED: ['PACKED', 'CANCELLED'],
  PACKED: ['HANDED_OVER', 'CANCELLED'],
  HANDED_OVER: ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'],
  DELIVERED: [],
  PARTIAL_DELIVERY: [],
  RETURNED: [],
  CANCELLED: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Confirming and rejecting are decisions for staff with Confirm orders, whichever endpoint they use. */
export const needsConfirmPermission = (to: OrderStatus) => to === 'CONFIRMED' || to === 'REJECTED';

/** Pending online orders stay out of the staff queue until the gateway confirms payment. */
export const isUnpaidOnline = (o: { status: string; paymentMethod: string; paymentStatus: string }) => o.status === 'PENDING' && o.paymentMethod !== 'cod' && o.paymentStatus !== 'PAID';

/** Where an order came from: the website checkout, or staff entering a phone or Facebook order. */
export const ORDER_SOURCES = ['WEBSITE', 'PHONE', 'FACEBOOK'] as const;
export type OrderSource = (typeof ORDER_SOURCES)[number];

export const PAYMENT_STATUSES = ['UNPAID', 'PENDING', 'PAID', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const CUSTOMER_TAGS = ['NEW', 'REGULAR', 'LOYAL', 'RISKY'] as const;
export type CustomerTag = (typeof CUSTOMER_TAGS)[number];
/**
 * Defaults for the Setting keys `customers.<name>`. Rates are whole percents of delivered / (delivered + returned).
 * Risky: at least riskyMinOrders finished orders and a success rate under riskyRate. Loyal: loyalMin delivered at loyalRate or better.
 * Regular: regularMin delivered. Anything else is New.
 */
export const CUSTOMER_TAG_DEFAULTS = { regularMin: 2, loyalMin: 5, loyalRate: 80, riskyRate: 60, riskyMinOrders: 2 };
/**
 * Defaults for the Setting keys `dashboard.<name>` (ticket 25), whole numbers from 1 to 1000. pendingHours: a Pending order older than this is listed. cashDays: a Delivery partner whose
 * oldest unpaid order is more than this many days old is listed. pathaoDays: a delivered Pathao order unpaid for this many days or more. expiryDays: a Batch with stock expiring within
 * this many days (or already expired). belowCostDays: orders placed in the last this many days are checked for lines sold below their Batch cost.
 */
export const DASHBOARD_ALERT_DEFAULTS = { pendingHours: 2, cashDays: 1, pathaoDays: 7, expiryDays: 90, belowCostDays: 30 };
/** The seven Dashboard alerts, in the order they are shown. */
export const DASHBOARD_ALERTS = ['pending', 'handovers', 'cash', 'pathao', 'lowStock', 'expiry', 'belowCost'] as const;
export type DashboardAlertName = (typeof DASHBOARD_ALERTS)[number];
/** How a Supplier was paid. */
export const SUPPLIER_PAYMENT_METHODS = ['CASH', 'BANK', 'BKASH'] as const;
export type SupplierPaymentMethod = (typeof SUPPLIER_PAYMENT_METHODS)[number];
/** How a Customer sent an Advance, or got a Refund back. */
export const MONEY_METHODS = ['BKASH', 'NAGAD', 'BANK', 'CASH'] as const;
export type MoneyMethod = (typeof MONEY_METHODS)[number];
export const ADVANCE_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
export type AdvanceStatus = (typeof ADVANCE_STATUSES)[number];

export const PRODUCT_SORTS = ['default', 'popularity', 'rating', 'latest', 'price-asc', 'price-desc', 'relevance'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const HOMEPAGE_SECTION_TYPES = [
  'HERO',
  'STATS',
  'CATEGORY_GRID',
  'BANNER_GRID',
  'PRODUCT_COLLECTION',
  'FEATURE_LIST',
  'PROMO_BANNER',
  'BRAND_CAROUSEL',
  'PRODUCT_REQUEST',
  'CTA',
] as const;
export type HomepageSectionType = (typeof HOMEPAGE_SECTION_TYPES)[number];

export const BANNER_PLACEMENTS = ['HERO', 'OFFER', 'STRIP', 'PROMO', 'CATEGORY', 'POPUP'] as const;
export const BANNER_LINK_TYPES = ['PRODUCT', 'CATEGORY', 'BRAND', 'OFFER_PAGE', 'URL'] as const;
export type BannerLinkType = (typeof BANNER_LINK_TYPES)[number];
/** Who carries an Order to the Customer: an in-house Delivery man (an Employee) or a courier such as Pathao. */
export const PARTNER_KINDS = ['IN_HOUSE', 'COURIER'] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];
/** Which level of the Zone/Police station lookup supplied a Delivery partner. */
export type PartnerSource = 'station' | 'zone' | 'fallback';
/** A booked Pathao consignment or its delivery outcome. */
export const SHIPMENT_STATUSES = ['BOOKED', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'] as const;

export const PRODUCT_COLLECTION_SOURCES = ['manual', 'featured', 'bestsellers', 'latest', 'on_sale', 'trending', 'category', 'promotion'] as const;
export type ProductCollectionSource = (typeof PRODUCT_COLLECTION_SOURCES)[number];

/**
 * RBAC permission keys, module.action. Roles are sets of these keys; checked on every admin endpoint.
 * Admin holds every key. Old keys were mapped in migration 20261213190000_permission_catalogue.
 */
export const PERMISSIONS = {
  DASHBOARD_VIEW: 'dashboard.view',
  TARGET_MANAGE: 'target.manage',
  ORDER_VIEW: 'order.view',
  ORDER_CREATE: 'order.create', // manual phone / Facebook orders
  ORDER_EDIT: 'order.edit', // edit lines, notes, status moves not covered below
  ORDER_CONFIRM: 'order.confirm', // confirm or reject Pending orders
  ORDER_CANCEL: 'order.cancel',
  ORDER_REFUND: 'order.refund', // gateway refunds and Refund records
  ADVANCE_CREATE: 'advance.create',
  ADVANCE_VERIFY: 'advance.verify',
  DROP_ASSIGN: 'drop.assign', // build and assign Drop batches
  DROP_CALL: 'drop.call', // call and log outcomes on own Drop contacts
  PACK_MANAGE: 'pack.manage', // packing list, invoice, label
  HANDOVER_MANAGE: 'handover.manage', // scan Handovers, book Pathao Consignments
  HANDOVER_ACCEPT: 'handover.accept', // Delivery man accepts his own Handovers
  DELIVERY_VIEW: 'delivery.view',
  DELIVERY_UPDATE: 'delivery.update', // record delivery outcome on any order
  DELIVERY_OWN: 'delivery.own', // Delivery man: own orders and outcomes
  ORDER_OUTCOME_CHANGE: 'order.outcome.change', // Manager: change a delivery outcome after it was set (note required)
  PURCHASE_VIEW: 'purchase.view',
  PURCHASE_MANAGE: 'purchase.manage', // purchases, opening stock, Purchase plan
  RETURN_CREATE: 'return.create',
  RETURN_CHECK: 'return.check', // fit / Unfit check, Unfit list
  ADJUSTMENT_CREATE: 'adjustment.create',
  ADJUSTMENT_APPROVE: 'adjustment.approve', // approve, or apply at once
  LEDGER_VIEW: 'ledger.view', // Partner and Supplier ledgers, receivable, payable
  LEDGER_RECEIVE: 'ledger.receive', // Cash receipts, Pathao payouts, reversals
  LEDGER_PAY: 'ledger.pay', // Supplier payments, reversals
  LEDGER_OWN: 'ledger.own', // Delivery man: own Partner ledger
  EXPENSE_CREATE: 'expense.create',
  EXPENSE_MANAGE: 'expense.manage', // edit, delete, categories
  REPORT_VIEW: 'report.view',
  REPORT_AREA: 'report.area', // Area-wise sales only
  CUSTOMER_VIEW: 'customer.view',
  CUSTOMER_EDIT: 'customer.edit',
  PRODUCT_VIEW: 'product.view', // products, categories, brands, suppliers
  PRODUCT_EDIT: 'product.edit',
  PRODUCT_DELETE: 'product.delete',
  PRODUCT_COST: 'product.cost',
  CATALOG_EDIT: 'catalog.edit', // categories, brands, attributes
  SUPPLIER_EDIT: 'supplier.edit',
  IMPORT_RUN: 'import.run',
  PROMOTION_EDIT: 'promotion.edit', // coupons, promotions
  CONTENT_EDIT: 'content.edit', // homepage, pages
  BANNER_MANAGE: 'banner.manage',
  REQUEST_MANAGE: 'request.manage', // contact + product requests, reviews moderation
  SMS_VIEW: 'sms.view',
  SMS_CAMPAIGN: 'sms.campaign',
  LOCATION_MANAGE: 'location.manage', // divisions, districts, Police stations, Zones
  PARTNER_MANAGE: 'partner.manage', // Delivery partners
  SETTINGS_EDIT: 'settings.edit',
  EMPLOYEE_MANAGE: 'employee.manage', // Employees and Roles
  AUDIT_VIEW: 'audit.view',
} as const;
export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export const ALL_PERMISSIONS = Object.values(PERMISSIONS) as Permission[];

const P = PERMISSIONS;
/** The six PRD Roles (PRD role matrix). Admin is the super-role. Admins can add more Roles. */
export const DEFAULT_ROLES: Record<string, { description: string; permissions: Permission[] }> = {
  ADMIN: { description: 'Full access including Employees and Roles', permissions: ALL_PERMISSIONS },
  MANAGER: {
    description: 'Runs the store day to day; approves Adjustments',
    permissions: [
      P.DASHBOARD_VIEW, P.TARGET_MANAGE, P.ORDER_VIEW, P.ORDER_CREATE, P.ORDER_EDIT, P.ORDER_CONFIRM, P.ORDER_CANCEL, P.ORDER_OUTCOME_CHANGE, P.ADVANCE_CREATE,
      P.DROP_ASSIGN, P.PACK_MANAGE, P.HANDOVER_MANAGE, P.DELIVERY_VIEW, P.PURCHASE_VIEW, P.PURCHASE_MANAGE, P.RETURN_CREATE, P.RETURN_CHECK,
      P.ADJUSTMENT_CREATE, P.ADJUSTMENT_APPROVE, P.LEDGER_VIEW, P.EXPENSE_CREATE, P.REPORT_VIEW, P.REPORT_AREA, P.CUSTOMER_VIEW, P.CUSTOMER_EDIT,
      P.PRODUCT_VIEW, P.PRODUCT_EDIT, P.PRODUCT_DELETE, P.PRODUCT_COST, P.CATALOG_EDIT, P.SUPPLIER_EDIT, P.IMPORT_RUN, P.PROMOTION_EDIT,
      P.CONTENT_EDIT, P.BANNER_MANAGE, P.REQUEST_MANAGE, P.SMS_VIEW, P.SMS_CAMPAIGN,
    ],
  },
  ORDER_TEAM: {
    description: 'Confirms or rejects orders, enters phone orders, calls Drop customers',
    permissions: [
      P.DASHBOARD_VIEW, P.ORDER_VIEW, P.ORDER_CREATE, P.ORDER_EDIT, P.ORDER_CONFIRM, P.ORDER_CANCEL, P.ADVANCE_CREATE, P.DROP_CALL,
      P.DELIVERY_VIEW, P.RETURN_CREATE, P.REPORT_AREA, P.CUSTOMER_VIEW, P.CUSTOMER_EDIT, P.PRODUCT_VIEW, P.REQUEST_MANAGE,
    ],
  },
  STORE: {
    description: 'Purchases, packing, Handovers, return checks; Adjustments wait for approval',
    permissions: [
      P.DASHBOARD_VIEW, P.ORDER_VIEW, P.PACK_MANAGE, P.HANDOVER_MANAGE, P.PURCHASE_VIEW, P.PURCHASE_MANAGE, P.RETURN_CHECK, P.ADJUSTMENT_CREATE,
      P.PRODUCT_VIEW, P.PRODUCT_EDIT, P.PRODUCT_COST, P.CATALOG_EDIT, P.SUPPLIER_EDIT,
    ],
  },
  ACCOUNTS: {
    description: 'Ledgers, Cash receipts, Supplier payments, Expenses and reports',
    permissions: [
      P.DASHBOARD_VIEW, P.ORDER_VIEW, P.ORDER_REFUND, P.ADVANCE_VERIFY, P.DELIVERY_VIEW, P.PURCHASE_VIEW, P.LEDGER_VIEW, P.LEDGER_RECEIVE,
      P.LEDGER_PAY, P.EXPENSE_CREATE, P.EXPENSE_MANAGE, P.REPORT_VIEW, P.REPORT_AREA, P.CUSTOMER_VIEW, P.PRODUCT_VIEW, P.PRODUCT_COST,
    ],
  },
  DELIVERY_MAN: {
    description: 'Accepts own Handovers, records outcomes and returns, sees own ledger',
    permissions: [P.DELIVERY_OWN, P.HANDOVER_ACCEPT, P.RETURN_CREATE, P.LEDGER_OWN],
  },
};
