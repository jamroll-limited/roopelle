import { Listing, type SP } from '@/components/listing';
import { redirect } from 'next/navigation';
export const metadata = { title: 'Search', robots: { index: false, follow: true } };
export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams; const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, 120) : '';
  if (!q) redirect('/shop');
  return <div className="wrap py-8"><h1 className="h-page mb-8">Results for “{q}”</h1><Listing base="/search" sp={sp} fixed={{ q }} search /></div>;
}
