import { Suspense } from 'react';
import { SignIn } from '@/components/auth-views';
export const metadata = { title: 'Login', robots: { index: false } };
export default function Page() { return <div className="wrap py-14 md:py-20"><Suspense><SignIn /></Suspense></div>; }
