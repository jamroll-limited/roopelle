import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/breadcrumbs';
import { Listing, listingRobots, type SP } from '@/components/listing';
import { getBrands } from '@/lib/api';
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<SP> };
const load = async (params: Props['params']) => { const { slug } = await params; return (await getBrands()).find((b) => b.slug === slug); };
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> { const b = await load(params); if (!b) return {}; return { title: b.seoTitle ?? b.name, description: b.seoDescription ?? `Shop original ${b.name} products in Bangladesh.`, alternates: { canonical: `/brand/${b.slug}` }, ...listingRobots(await searchParams) }; }
export default async function Page({ params, searchParams }: Props) { const b = await load(params); if (!b) notFound(); return <div className="wrap"><Breadcrumbs items={[{ name: 'Shop', href: '/shop' }, { name: b.name, href: `/brand/${b.slug}` }]} /><h1 className="h-page">{b.name}</h1>{b.description && <p className="mt-2 max-w-[70ch]">{b.description}</p>}<div className="mt-8"><Listing base={`/brand/${b.slug}`} sp={await searchParams} fixed={{ brand: b.slug }} /></div></div>; }
