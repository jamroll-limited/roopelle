import { Suspense } from 'react';
import { Track } from '@/components/account-views';
export const metadata = { title: 'Track order', alternates: { canonical: '/track-order' } };
export default function Page() { return <div className="wrap py-10"><div className="mx-auto max-w-xl"><h1 className="h-page mb-8">Track order</h1><Suspense><Track /></Suspense></div></div>; }
