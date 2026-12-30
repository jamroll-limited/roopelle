import type { DeliveryInfoDTO, HomepageSectionInput, Paginated, ProductCardDTO, ProductDetailDTO, PublicMarketingConfigDTO } from '@roopelle/shared';

const BASE = `${process.env.API_INTERNAL_URL ?? 'http://localhost:4000'}/api/v1`;
export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Server-side reads of public data only. Cached by Next; never carries cookies. */
async function get<T>(path: string, revalidate = 60, tags = ['products', 'taxonomy']): Promise<T> {
  const r = await fetch(BASE + path, { next: { revalidate, tags } });
  if (!r.ok) throw new ApiError(r.status, `API ${r.status} ${path}`);
  return r.json() as Promise<T>;
}
/** `next build` may run without the API. Pages then fill in on first revalidation; at runtime errors still surface. */
async function buildSafe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try { return await p; } catch (e) { if (process.env.NEXT_PHASE === 'phase-production-build') return fallback; throw e; }
}
export interface Category { id: string; parentId: string | null; name: string; slug: string; path: string; depth: number; description: string | null; imageUrl: string | null; showInMenu: boolean; productCount: number; seoTitle: string | null; seoDescription: string | null }
export interface Brand { id: string; name: string; slug: string; logoUrl: string | null; description: string | null; productCount: number; seoTitle: string | null; seoDescription: string | null }
export interface Facets { brands: { slug: string; name: string; count: number }[]; price: { min: string; max: string }; attributes: { slug: string; name: string; values: { slug: string; value: string; count: number }[] }[] }
export interface StoreBanner { id: string; title: string | null; subtitle: string | null; eyebrow: string | null; imageUrl: string; mobileImageUrl: string | null; linkType: 'PRODUCT' | 'CATEGORY' | 'BRAND' | 'OFFER_PAGE' | 'URL' | null; ctaLabel: string | null; placement: 'HERO' | 'OFFER' | 'STRIP' | 'PROMO' | 'CATEGORY' | 'POPUP' }
export interface Section { id: string; key: string | null; type: string; title: string | null; subtitle: string | null; eyebrow: string | null; endsAt: string | null; config: HomepageSectionInput['config']; products?: ProductCardDTO[]; categories?: Category[]; brands?: Brand[]; banners?: StoreBanner[] }
export interface Review { id: string; name: string; rating: number; title: string | null; body: string; isVerifiedPurchase: boolean; createdAt: string }
export type Listing = Paginated<ProductCardDTO> & { facets: Facets };

export const getCategories = () => buildSafe(get<Category[]>('/categories', 300, ['taxonomy']), []);
export const getBrands = () => buildSafe(get<Brand[]>('/brands', 300, ['taxonomy']), []);
export const getSettings = () => buildSafe(get<Record<string, unknown>>('/settings', 300, ['content']), {});
const EMPTY_MARKETING: PublicMarketingConfigDTO = { gtmId: '', gtmEnabled: false, ga4Id: '', ga4Enabled: false, ga4DebugMode: false, metaPixelId: '', metaEnabled: false, metaCapiEnabled: false, tiktokPixelId: '', tiktokEnabled: false, tiktokEventsApiEnabled: false, clarityId: '', clarityEnabled: false };
export const getMarketingConfig = () => get<PublicMarketingConfigDTO>('/marketing/config', 60, ['content']).catch(() => EMPTY_MARKETING);
export const getHomepage = () => buildSafe(get<Section[]>('/homepage', 60, ['content', 'products', 'taxonomy']), []);
export const getBanners = (placement: StoreBanner['placement']) => buildSafe(get<StoreBanner[]>(`/banners?placement=${placement}`, 60, ['content']), []);
export const getDelivery = () => buildSafe(get<DeliveryInfoDTO[]>('/delivery', 60, ['content']), []);
export const getSitemap = () => buildSafe(get<{ slug: string; updatedAt: string }[]>('/sitemap', 900), []);
export const getListing = (qs: string, search = false) => get<Listing>(`/${search ? 'search' : 'products'}?${qs}`, 60);
const orNull = <T>(p: Promise<T>) => p.catch((e) => { if (e instanceof ApiError && e.status === 404) return null; throw e; });
export const getProduct = (slug: string) => orNull(get<ProductDetailDTO>(`/products/${encodeURIComponent(slug)}`));
export const getRelated = (slug: string) => get<ProductCardDTO[]>(`/products/${encodeURIComponent(slug)}/related`, 300);
export const getReviews = (slug: string) => get<Review[]>(`/products/${encodeURIComponent(slug)}/reviews`);
export const getPage = (slug: string) => orNull(get<{ title: string; content: string; seoTitle: string | null; seoDescription: string | null }>(`/pages/${encodeURIComponent(slug)}`, 300, ['content']));
export const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';
export const canonical = (path: string) => ({ alternates: { canonical: path } });
/** Escapes "<" so catalogue text can never close the script element. */
export const jsonLd = (o: unknown) => ({ __html: JSON.stringify(o).replace(/</g, '\\u003c') });
