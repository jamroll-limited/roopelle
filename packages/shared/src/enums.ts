export const ORDER_STATUSES = [
  'PENDING',
  'AWAITING_PAYMENT',
  'PROCESSING',
  'CONFIRMED',
  'PACKED',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
  'REFUNDED',
  'FAILED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Allowed order status transitions. Enforced by the backend OrderStateMachine.
 * Anything not listed is rejected.
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'PROCESSING', 'CANCELLED'],
  AWAITING_PAYMENT: ['PROCESSING', 'CANCELLED', 'FAILED'],
  PROCESSING: ['CONFIRMED', 'PACKED', 'CANCELLED'],
  CONFIRMED: ['PACKED', 'CANCELLED'],
  PACKED: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['DELIVERED', 'CANCELLED'],
  DELIVERED: ['REFUNDED'],
  CANCELLED: ['REFUNDED'], // only when it had been paid; enforced by OrdersService
  REFUNDED: [],
  FAILED: ['CANCELLED'], // stock was released, so a failed order is never revived: the customer orders again
};

/** Statuses for which reserved stock has been released back to inventory. */
export const STOCK_RELEASING_STATUSES: OrderStatus[] = ['CANCELLED', 'FAILED'];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export const PAYMENT_STATUSES = ['UNPAID', 'PENDING', 'PAID', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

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

export const PRODUCT_COLLECTION_SOURCES = ['manual', 'featured', 'bestsellers', 'latest', 'on_sale', 'trending', 'category', 'promotion'] as const;
export type ProductCollectionSource = (typeof PRODUCT_COLLECTION_SOURCES)[number];

/** RBAC permission keys. Roles are sets of these keys; checked on every admin endpoint. */
export const PERMISSIONS = {
  DASHBOARD_VIEW: 'dashboard.view',
  PRODUCT_READ: 'product.read',
  PRODUCT_WRITE: 'product.write',
  PRODUCT_DELETE: 'product.delete',
  PRODUCT_COST_VIEW: 'product.cost.view',
  CATALOG_WRITE: 'catalog.write', // categories, brands, attributes
  INVENTORY_WRITE: 'inventory.write',
  ORDER_READ: 'order.read',
  ORDER_WRITE: 'order.write',
  ORDER_REFUND: 'order.refund',
  CUSTOMER_READ: 'customer.read',
  CUSTOMER_WRITE: 'customer.write',
  PROMOTION_WRITE: 'promotion.write', // coupons, promotions
  CONTENT_WRITE: 'content.write', // banners, homepage, pages
  IMPORT_RUN: 'import.run',
  REPORT_VIEW: 'report.view',
  SETTINGS_WRITE: 'settings.write',
  STAFF_MANAGE: 'staff.manage',
  AUDIT_VIEW: 'audit.view',
  REQUEST_MANAGE: 'request.manage', // contact + product requests, reviews moderation
} as const;
export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export const ALL_PERMISSIONS = Object.values(PERMISSIONS) as Permission[];

const P = PERMISSIONS;
export const DEFAULT_ROLES: Record<string, { description: string; permissions: Permission[] }> = {
  SUPER_ADMIN: { description: 'Full access including staff management', permissions: ALL_PERMISSIONS },
  ADMIN: {
    description: 'Full store access except staff management',
    permissions: ALL_PERMISSIONS.filter((p) => p !== P.STAFF_MANAGE),
  },
  MANAGER: {
    description: 'Day-to-day store management',
    permissions: [
      P.DASHBOARD_VIEW, P.PRODUCT_READ, P.PRODUCT_WRITE, P.CATALOG_WRITE, P.INVENTORY_WRITE,
      P.ORDER_READ, P.ORDER_WRITE, P.CUSTOMER_READ, P.PROMOTION_WRITE, P.CONTENT_WRITE,
      P.REPORT_VIEW, P.REQUEST_MANAGE, P.IMPORT_RUN,
    ],
  },
  PRODUCT_MANAGER: {
    description: 'Catalogue, inventory and imports',
    permissions: [P.DASHBOARD_VIEW, P.PRODUCT_READ, P.PRODUCT_WRITE, P.PRODUCT_DELETE, P.PRODUCT_COST_VIEW, P.CATALOG_WRITE, P.INVENTORY_WRITE, P.IMPORT_RUN],
  },
  ORDER_MANAGER: {
    description: 'Order processing and fulfilment',
    permissions: [P.DASHBOARD_VIEW, P.PRODUCT_READ, P.ORDER_READ, P.ORDER_WRITE, P.CUSTOMER_READ],
  },
  CUSTOMER_SUPPORT: {
    description: 'Customer service',
    permissions: [P.DASHBOARD_VIEW, P.PRODUCT_READ, P.ORDER_READ, P.CUSTOMER_READ, P.REQUEST_MANAGE],
  },
};
