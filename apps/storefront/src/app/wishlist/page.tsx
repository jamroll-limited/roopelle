import { Suspense } from 'react';
import { WishlistView } from '@/components/account-views';
export const metadata = { title: 'Wishlist', robots: { index: false } };
export default function Page() { return <div className="wrap py-10"><div className="mx-auto max-w-none"><h1 className="h-page mb-8">Wishlist</h1><Suspense><WishlistView /></Suspense></div></div>; }
