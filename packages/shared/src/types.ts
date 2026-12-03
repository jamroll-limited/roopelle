/** API response shapes shared by backend, storefront and admin. Money is always a 2-decimal string. */
export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}

export interface ImageDTO { id: string; url: string; alt: string | null; width: number | null; height: number | null }

export interface ProductCardDTO {
  id: string;
  slug: string;
  name: string;
  type: 'SIMPLE' | 'VARIABLE';
  brand: { name: string; slug: string } | null;
  price: string; // current lowest price
  regularPrice: string; // regular price for the variant with lowest current price
  maxPrice: string;
  onSale: boolean;
  discountPercent: number;
  inStock: boolean;
  image: ImageDTO | null;
  hoverImage: ImageDTO | null;
  defaultVariantId: string | null; // for 1-click add to cart on simple products
  ratingAvg: number;
  ratingCount: number;
  /** Showcase tiles only: first tag (or brand) and the short description as plain text. */
  kind?: string | null;
  tagline?: string | null;
}

export interface VariantDTO {
  id: string;
  sku: string | null;
  name: string | null;
  price: string;
  regularPrice: string;
  onSale: boolean;
  inStock: boolean;
  stockQuantity: number | null; // null when inventory not tracked
  maxPurchasable: number;
  imageId: string | null;
  attributes: Record<string, string>; // attribute slug → value slug
}

export interface ProductDetailDTO extends ProductCardDTO {
  sku: string | null;
  shortDescription: string | null;
  description: string | null;
  images: ImageDTO[];
  categories: { id: string; name: string; path: string }[];
  breadcrumbs: { name: string; href: string }[];
  variationAttributes: { slug: string; name: string; type: string; values: { slug: string; value: string; colorHex: string | null }[] }[];
  specs: { name: string; values: string[] }[];
  variants: VariantDTO[];
  tags: string[];
  soldLast30Days: number;
  /** Neighbours in the order the shop lists products. */
  previous: { slug: string; name: string } | null;
  next: { slug: string; name: string } | null;
  seoTitle: string | null;
  seoDescription: string | null;
  /** This product's own returns text; null means the store's settings apply. */
  returnWindow: string | null;
  returnRules: string | null;
  updatedAt: string;
}

export interface CartLineDTO {
  id: string;
  variantId: string;
  productId: string;
  slug: string;
  name: string;
  variantName: string | null;
  attributes: Record<string, string>;
  sku: string | null;
  image: ImageDTO | null;
  unitPrice: string;
  regularPrice: string;
  quantity: number;
  lineTotal: string;
  maxPurchasable: number;
  available: boolean;
  issue: string | null;
}

export interface CartDTO {
  id: string;
  items: CartLineDTO[];
  itemCount: number;
  subtotal: string;
  discountTotal: string;
  shippingTotal: string | null;
  grandTotal: string;
  coupon: { code: string; description: string | null; discount: string; freeShipping: boolean } | null;
  couponError: string | null;
  shippingOptions: { id: string; name: string; cost: string; estimatedDays: string | null; codAllowed: boolean; isFree: boolean }[];
  selectedShippingMethodId: string | null;
  /** Every delivery zone with its lowest charge; the customer's district decides which one applies. */
  deliveryZones: { id: string; name: string; cost: string; isFree: boolean; isSelected: boolean }[];
  packagingOptions: { id: string; name: string; imageUrl: string | null; cost: string; price: string; freeOverAmount: string | null; features: string[] }[];
  selectedPackagingId: string | null;
  packagingTotal: string;
  district: string | null;
  freeShippingThreshold: string | null;
  issues: string[];
}

export interface SessionUserDTO {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  isStaff: boolean;
  roles: string[];
  permissions: string[];
}

export interface PaymentMethodDTO { id: string; label: string; description: string | null; available: boolean }

export interface DeliveryInfoDTO { name: string; cost: string; freeOver: string | null; estimatedDays: string | null; codAllowed: boolean }
