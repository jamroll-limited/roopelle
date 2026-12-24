import { Suspense } from 'react';
import { SignUp } from '@/components/auth-views';
export const metadata = { title: 'Register', robots: { index: false } };
export default function Page() { return <div className="wrap py-14 md:py-20"><Suspense><SignUp /></Suspense></div>; }
