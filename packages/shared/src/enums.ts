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

/** A checkout a customer started but did not place. CONVERTED: it became an Order, through staff or by the customer. */
export const INCOMPLETE_ORDER_STATUSES = ['NEW', 'CONTACTED', 'CONVERTED', 'DISMISSED'] as const;
export type IncompleteOrderStatus = (typeof INCOMPLETE_ORDER_STATUSES)[number];
/** Offered in the Dismiss dialog; staff can also type their own. */
export const INCOMPLETE_DISMISS_REASONS = ['Not interested', 'Fake or wrong number', 'Duplicate', 'Out of stock'] as const;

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
/** The queues of the Dashboard's Action center, the most pressing first. */
export const DASHBOARD_QUEUES = ['pending', 'pathaoSend', 'pathaoCheck', 'handovers', 'incomplete', 'qa', 'requests', 'belowCost', 'returns', 'expiry', 'adjustments', 'cash', 'pathao', 'advances', 'refunds', 'expenses', 'reviews'] as const;
export type DashboardQueueName = (typeof DASHBOARD_QUEUES)[number];
/** One bulk purchase save: how many invoices it may hold, and how many lines between them (they share one transaction). */
export const BULK_PURCHASE_MAX = 20;
export const BULK_PURCHASE_MAX_LINES = 200;
/**
 * Where a Purchase stands: invoice entered, goods here and waiting for the quality check, held for damaged units, checked, approved, or called off.
 * Stock, cost prices and what is owed to the Supplier change only on the step to APPROVED.
 */
export const PURCHASE_STATUSES = ['INVOICED', 'RECEIVED', 'QA_PASSED', 'APPROVED', 'CANCELLED'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];
/** What staff see: the status, with APPROVED (in stock and owed) split by whether the Supplier is paid. The split is worked out from the payments, never stored, so a reversed payment opens it again. */
export const PURCHASE_STAGES = ['INVOICED', 'RECEIVED', 'QA_PASSED', 'PAYMENT_PENDING', 'CLOSED', 'CANCELLED'] as const;
export type PurchaseStage = (typeof PURCHASE_STAGES)[number];
/** Entered but not in stock yet: these can still be cancelled. */
export const PURCHASE_OPEN_STATUSES = ['INVOICED', 'RECEIVED', 'QA_PASSED'] as const satisfies readonly PurchaseStatus[];
export const PURCHASE_LINE_QA_STATUSES = ['PENDING', 'PASSED', 'DAMAGED'] as const;
export type PurchaseLineQaStatus = (typeof PURCHASE_LINE_QA_STATUSES)[number];
/** The steps on a Purchase's timeline. */
export const PURCHASE_ACTIVITY_KINDS = ['INVOICED', 'RECEIVED', 'QA_FAILED', 'REPLACED', 'QA_PASSED', 'APPROVED', 'CANCELLED'] as const;
export type PurchaseActivityKind = (typeof PURCHASE_ACTIVITY_KINDS)[number];
/** How a Supplier was paid. */
export const SUPPLIER_PAYMENT_METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD'] as const;
/** Days a Delivery partner has held an order's cash, or a Supplier has waited: 0-1, 2-3, 4-7, 8 and more. */
export const AGING_BUCKETS = ['0-1', '2-3', '4-7', '8+'] as const;
export const agingBucket = (days: number) => (days <= 1 ? 0 : days <= 3 ? 1 : days <= 7 ? 2 : 3);
export type SupplierPaymentMethod = (typeof SUPPLIER_PAYMENT_METHODS)[number];
/** Where Roopelle's own money sits. */
export const ACCOUNT_TYPES = ['CASH', 'BANK', 'MFS', 'GATEWAY'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = { CASH: 'Cash', BANK: 'Bank', MFS: 'Mobile banking', GATEWAY: 'Payment gateway' };
/** An Expense above the approval limit waits: it is in no wallet and no report until somebody with `expense.manage` approves it. */
export const EXPENSE_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];
/** Categories nobody may enter by hand: Net profit already takes Pathao's fees from its payouts. Kept in the `expense.courierCategories` setting. */
export const COURIER_CATEGORY_DEFAULTS = ['Courier', 'Pathao'];
/** A budget warns from this percent of its limit. */
export const BUDGET_WARN_PERCENT = 90;
/** Why money moved in or out of a wallet. */
export const ACCOUNT_CATEGORIES = ['ADVANCE', 'CASH_RECEIPT', 'PATHAO_PAYOUT', 'ONLINE_PAYMENT', 'SUPPLIER_PAYMENT', 'EXPENSE', 'REFUND', 'TRANSFER_IN', 'TRANSFER_OUT', 'TRANSFER_FEE', 'GATEWAY_FEE', 'OPENING_ADJUSTMENT', 'CASH_DIFFERENCE'] as const;
export type AccountCategory = (typeof ACCOUNT_CATEGORIES)[number];
/** How a Customer sent an Advance, or got a Refund back. */
export const MONEY_METHODS = ['BKASH', 'NAGAD', 'BANK', 'CASH'] as const;
export type MoneyMethod = (typeof MONEY_METHODS)[number];
export const ADVANCE_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
/** A Refund record promised, paid, or called off. */
export const REFUND_STATUSES = ['PENDING', 'PAID', 'CANCELLED'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];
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
/** Delivery progress statuses for a Custom Delivery Man assigned directly on an order. */
export const CUSTOM_DELIVERY_PROGRESS_STATUSES = ['ASSIGNED', 'PICKED_UP', 'OUT_FOR_DELIVERY', 'ON_HOLD', 'DELIVERY_FAILED'] as const;
export type CustomDeliveryProgressStatus = (typeof CUSTOM_DELIVERY_PROGRESS_STATUSES)[number];
export const CUSTOM_DELIVERY_STATUSES = [...CUSTOM_DELIVERY_PROGRESS_STATUSES, 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'] as const;
export type CustomDeliveryStatus = (typeof CUSTOM_DELIVERY_STATUSES)[number];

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
  PURCHASE_MANAGE: 'purchase.manage', // invoices, receiving, quality check, putting checked goods in stock, opening stock
  PURCHASE_APPROVE: 'purchase.approve', // cancel a Purchase that is not in stock yet; Admin only by default
  RETURN_CREATE: 'return.create',
  RETURN_CHECK: 'return.check', // fit / Unfit check, Unfit list
  ADJUSTMENT_CREATE: 'adjustment.create',
  ADJUSTMENT_APPROVE: 'adjustment.approve', // approve, or apply at once
  LEDGER_VIEW: 'ledger.view', // Partner and Supplier ledgers, receivable, payable
  LEDGER_RECEIVE: 'ledger.receive', // Cash receipts, Pathao payouts, reversals
  LEDGER_PAY: 'ledger.pay', // Supplier payments, reversals
  LEDGER_OWN: 'ledger.own', // Delivery man: own Partner ledger
  ACCOUNT_VIEW: 'account.view', // wallets with balances, cashbook, accounts overview
  ACCOUNT_MANAGE: 'account.manage', // wallets, transfers, daily closing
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
      P.ADJUSTMENT_CREATE, P.ADJUSTMENT_APPROVE, P.LEDGER_VIEW, P.ACCOUNT_VIEW, P.EXPENSE_CREATE, P.REPORT_VIEW, P.REPORT_AREA, P.CUSTOMER_VIEW, P.CUSTOMER_EDIT,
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
      P.LEDGER_PAY, P.ACCOUNT_VIEW, P.ACCOUNT_MANAGE, P.EXPENSE_CREATE, P.EXPENSE_MANAGE, P.REPORT_VIEW, P.REPORT_AREA, P.CUSTOMER_VIEW, P.PRODUCT_VIEW, P.PRODUCT_COST,
    ],
  },
  DELIVERY_MAN: {
    description: 'Accepts own Handovers, records outcomes and returns, sees own ledger',
    permissions: [P.DELIVERY_OWN, P.HANDOVER_ACCEPT, P.RETURN_CREATE, P.LEDGER_OWN],
  },
};
