import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BannerImage } from '@/components/banner';
import { Breadcrumbs } from '@/components/breadcrumbs';
import { Listing, listingRobots, type SP } from '@/components/listing';
import { getBanners, getCategories } from '@/lib/api';
type Props = { params: Promise<{ path: string[] }>; searchParams: Promise<SP> };
async function load(params: Props['params']) { const path = (await params).path.join('/'); const all = await getCategories(); return { all, c: all.find((x) => x.path === path) }; }
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { c } = await load(params); if (!c) return {}; const sp = await searchParams; const base = `/product-category/${c.path}`;
  return { title: c.seoTitle ?? c.name, description: c.seoDescription ?? `Shop ${c.name} products with delivery across Bangladesh.`, alternates: { canonical: typeof sp.page === 'string' ? `${base}?page=${encodeURIComponent(sp.page)}` : base }, ...listingRobots(sp) };
}
export default async function Page({ params, searchParams }: Props) {
  const { all, c } = await load(params); if (!c) notFound();
  const banners = await getBanners('CATEGORY');
  const parts = c.path.split('/'); const crumbs = parts.map((_, i) => all.find((x) => x.path === parts.slice(0, i + 1).join('/'))).filter((x) => !!x).map((x) => ({ name: x!.name, href: `/product-category/${x!.path}` }));
  return <div className="wrap"><Breadcrumbs items={[{ name: 'Shop', href: '/shop' }, ...crumbs]} />{banners.length > 0 && <ul className="mb-6 grid gap-5 md:grid-cols-2">{banners.map((b) => <li key={b.id}><BannerImage b={b} sizes="(min-width:768px) 590px, 100vw" className="aspect-[590/400]" /></li>)}</ul>}<h1 className="h-page">{c.name}</h1>{c.description && <p className="mt-2 max-w-[70ch]">{c.description}</p>}<div className="mt-8"><Listing base={`/product-category/${c.path}`} sp={await searchParams} fixed={{ category: c.path }} category={c} /></div></div>;
}
