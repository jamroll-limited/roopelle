import { Suspense } from 'react';
import { Forgot } from '@/components/account-views';
export const metadata = { title: 'Reset your password', robots: { index: false } };
export default function Page() { return <div className="wrap py-10"><div className="mx-auto max-w-md"><h1 className="h-page mb-8">Reset your password</h1><Suspense><Forgot /></Suspense></div></div>; }
