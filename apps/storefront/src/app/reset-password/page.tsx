import { Suspense } from 'react';
import { Reset } from '@/components/account-views';
export const metadata = { title: 'Choose a new password', robots: { index: false } };
export default function Page() { return <div className="wrap py-10"><div className="mx-auto max-w-md"><h1 className="h-page mb-8">Choose a new password</h1><Suspense><Reset /></Suspense></div></div>; }
