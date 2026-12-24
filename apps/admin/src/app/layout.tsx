import { Belleza, Urbanist } from 'next/font/google';
import { Suspense } from 'react';
import { Shell } from '@/components/shell';
import './globals.css';
const urbanist = Urbanist({ subsets: ['latin'], weight: ['400', '500', '600', '800'], variable: '--font-urbanist', display: 'swap' });
/** The heading font of printed documents. */
const belleza = Belleza({ subsets: ['latin'], weight: '400', variable: '--font-belleza', display: 'swap' });
export const metadata = { title: 'Roopelle admin', robots: { index: false, follow: false } };
export default function Layout({ children }: { children: React.ReactNode }) { return <html lang="en" className={`${urbanist.variable} ${belleza.variable}`}><body><Suspense><Shell>{children}</Shell></Suspense></body></html>; }
