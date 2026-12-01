import type { Metadata } from 'next';
import { Breadcrumbs } from '@/components/breadcrumbs';
import { Listing, listingRobots, type SP } from '@/components/listing';
export async function generateMetadata({ searchParams }: { searchParams: Promise<SP> }): Promise<Metadata> { const sp = await searchParams; return { title: 'Shop', alternates: { canonical: typeof sp.page === 'string' ? `/shop?page=${encodeURIComponent(sp.page)}` : '/shop' }, ...listingRobots(sp) }; }
export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  return <div className="wrap"><Breadcrumbs items={[{ name: 'Shop', href: '/shop' }]} /><h1 className="h-page mb-8">Shop</h1><Listing base="/shop" sp={await searchParams} /></div>;
}
