import type { Metadata } from 'next';
import { Belleza, Gilda_Display, Urbanist } from 'next/font/google';
import { BackToTop } from '@/components/back-to-top';
import { BannerPopup } from '@/components/banner-popup';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { MarketingScripts } from '@/components/marketing-scripts';
import { StoreProvider } from '@/components/store-provider';
import { getCategories, getMarketingConfig, getSettings, jsonLd, SITE } from '@/lib/api';
import './globals.css';

const urbanist = Urbanist({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-urbanist', display: 'swap' });
const belleza = Belleza({ subsets: ['latin'], weight: '400', variable: '--font-belleza', display: 'swap' });
/** Stand-in for the design's licensed heading font. To use the real one, put the file in src/fonts and replace this line with
 *  localFont({ src: '../fonts/heading.woff2', variable: '--font-heading', display: 'swap' }) from 'next/font/local'. */
const heading = Gilda_Display({ subsets: ['latin'], weight: '400', variable: '--font-heading', display: 'swap' });
export async function generateMetadata(): Promise<Metadata> {
  const name = String((await getSettings())['store.name'] ?? 'Roopelle');
  return { metadataBase: new URL(SITE), title: { default: `${name} | Skincare, makeup and beauty in Bangladesh`, template: `%s | ${name}` }, description: 'Shop original skincare, makeup, hair and body care with cash on delivery across Bangladesh.', openGraph: { siteName: name, type: 'website', locale: 'en_BD' } };
}
export default async function Layout({ children }: { children: React.ReactNode }) {
  const [categories, s, marketing] = await Promise.all([getCategories(), getSettings(), getMarketingConfig()]);
  const name = String(s['store.name'] ?? 'Roopelle');
  return (
    // data-scroll-behavior: links on a page scroll smoothly, but a new page opens at its top at once.
    <html lang="en" data-scroll-behavior="smooth" className={`${urbanist.variable} ${belleza.variable} ${heading.variable}`}><body className="pb-14 md:pb-0">
      <StoreProvider><MarketingScripts config={marketing} /><Header categories={categories} announcement={String(s['store.announcement'] ?? '')} name={name} /><main id="main" tabIndex={-1} className="outline-none">{children}</main><Footer settings={s} /><BackToTop /><BannerPopup /></StoreProvider>
      <script type="application/ld+json" dangerouslySetInnerHTML={jsonLd({ '@context': 'https://schema.org', '@type': 'Organization', name, url: SITE })} />
    </body></html>
  );
}
