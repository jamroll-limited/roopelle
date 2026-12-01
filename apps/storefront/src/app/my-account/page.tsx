import { Suspense } from 'react';
import { AuthForms } from '@/components/account-views';
export const metadata = { title: 'My account', robots: { index: false } };
export default function Page() { return <div className="wrap py-10"><div className="mx-auto max-w-5xl"><h1 className="h-page mb-8">My account</h1><Suspense><AuthForms /></Suspense></div></div>; }
