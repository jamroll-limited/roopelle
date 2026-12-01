import { Urbanist } from 'next/font/google';
import { Suspense } from 'react';
import { Shell } from '@/components/shell';
import './globals.css';
const urbanist = Urbanist({ subsets: ['latin'], weight: ['400', '600', '800'], variable: '--font-urbanist', display: 'swap' });
export const metadata = { title: 'Roopelle admin', robots: { index: false, follow: false } };
export default function Layout({ children }: { children: React.ReactNode }) { return <html lang="en" className={urbanist.variable}><body><Suspense><Shell>{children}</Shell></Suspense></body></html>; }
