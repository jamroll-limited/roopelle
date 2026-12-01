import { Suspense } from 'react';
import { Verify } from '@/components/account-views';
export const metadata = { title: 'Verify your email', robots: { index: false } };
export default function Page() { return <div className="wrap py-10"><div className="mx-auto max-w-md"><h1 className="h-page mb-8">Verify your email</h1><Suspense><Verify /></Suspense></div></div>; }
