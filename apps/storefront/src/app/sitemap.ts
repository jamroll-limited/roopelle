import type { MetadataRoute } from 'next';
import { getBrands, getCategories, getSitemap, SITE } from '@/lib/api';
export const revalidate = 900;
export default async function sitemap(): Promise<MetadataRoute.Sitemap> { const [p, c, b] = await Promise.all([getSitemap(), getCategories(), getBrands()]); return [{ url: SITE }, { url: `${SITE}/shop` }, ...c.map((x) => ({ url: `${SITE}/product-category/${x.path}` })), ...b.map((x) => ({ url: `${SITE}/brand/${x.slug}` })), ...p.map((x) => ({ url: `${SITE}/product/${x.slug}`, lastModified: x.updatedAt }))]; }
