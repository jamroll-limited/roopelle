import { Suspense } from 'react';
import { Contact } from '@/components/account-views';
export const metadata = { title: 'Contact us', alternates: { canonical: '/contact-us' } };
export default function Page() { return <div className="wrap py-10"><div className="mx-auto max-w-xl"><h1 className="h-page mb-8">Contact us</h1><Suspense><Contact /></Suspense></div></div>; }
