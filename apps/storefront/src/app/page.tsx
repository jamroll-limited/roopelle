import { ArrowUpRight } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { Countdown } from '@/components/countdown';
import { Cta, CTA_BAND } from '@/components/cta';
import { Hero } from '@/components/hero';
import { ProductCard, ProductGrid } from '@/components/product-card';
import { ProductRequestForm } from '@/components/product-request';
import { Rail } from '@/components/rail';
import { SectionHead } from '@/components/section-head';
import { canonical, getHomepage, type Section } from '@/lib/api';

export const revalidate = 60;
export const metadata = canonical('/');
const compact = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);
type Banner = NonNullable<Section['banners']>[number];
function BannerImage({ b, sizes, className }: { b: Banner; sizes: string; className: string }) {
  const im = <Image src={b.imageUrl} alt={b.title ?? ''} fill sizes={sizes} className="object-cover" />; const cls = `relative block overflow-hidden ${className}`;
  return b.linkUrl ? <Link href={b.linkUrl} className={cls} aria-label={b.title ?? undefined}>{im}</Link> : <span className={cls}>{im}</span>;
}
const ViewMore = ({ s }: { s: Section }) => s.config.viewMoreUrl ? <div className="mt-8 text-center lg:mt-10"><Link href={s.config.viewMoreUrl} className="btn btn-lg min-w-43" aria-label={`View more: ${s.title ?? 'products'}`}>View more</Link></div> : null;
const name = (s: Section, fallback: string) => s.title?.replace(/\n/g, ' ') ?? fallback;

function Block({ s }: { s: Section }) {
  const cta = s.config.ctaUrl ? { url: s.config.ctaUrl, label: s.config.ctaLabel ?? 'Shop now' } : null;
  switch (s.type) {
    case 'HERO': return <Hero slides={s.banners?.length ? s.banners : s.config.imageUrl ? [{ id: 'one', imageUrl: s.config.imageUrl }] : []} eyebrow={s.eyebrow} title={s.title} subtitle={s.subtitle} cta={cta} />;
    case 'CATEGORY_GRID': return s.categories?.length ? <Rail eyebrow={s.eyebrow} title={s.title} label={name(s, 'Categories')} gap="gap-6.25">{s.categories.map((c) => <li key={c.id} className="w-[min(220px,72vw)]"><Link href={`/product-category/${c.path}`} className="group flex h-32 bg-tile p-2.5 hover:bg-soft"><span className="grid size-27 shrink-0 place-items-center bg-soft group-hover:bg-white">{c.imageUrl ? <Image src={c.imageUrl} alt="" width={60} height={60} className="size-15 object-contain" /> : <span aria-hidden className="font-display text-4xl text-brand">{c.name.charAt(0)}</span>}</span><span className="grid min-w-0 flex-1 content-center pl-2.5 text-center leading-6"><span className="truncate text-lg font-medium text-ink">{c.name}</span><span>{compact(c.productCount)}<br />{c.productCount === 1 ? 'product' : 'products'}</span></span></Link></li>)}</Rail> : null;
    case 'BANNER_GRID': {
      if (!s.banners?.length) return null; const strips = s.banners.filter((b) => b.placement === 'STRIP'); const promos = s.banners.filter((b) => b.placement === 'PROMO'); const squares = s.banners.filter((b) => b.placement !== 'STRIP' && b.placement !== 'PROMO');
      const tiles = squares.map((b) => <li key={b.id} className="w-[min(285px,72vw)]"><BannerImage b={b} sizes="285px" className="aspect-square" /></li>);
      return <>{squares.length > 0 && <Rail eyebrow={s.eyebrow} title={s.title} label={name(s, 'Offers')}>{tiles}</Rail>}{squares.length === 0 && s.title && <div className="wrap"><SectionHead eyebrow={s.eyebrow} title={s.title} /></div>}<div className="wrap">{strips.map((b) => <BannerImage key={b.id} b={b} sizes="(min-width:1232px) 1200px, 100vw" className="mt-5 aspect-[5/1] md:aspect-[8/1]" />)}{promos.length > 0 && <ul className={`grid gap-5 md:grid-cols-2 ${squares.length || strips.length ? 'mt-5' : ''}`}>{promos.map((b) => <li key={b.id}><BannerImage b={b} sizes="(min-width:768px) 590px, 100vw" className="aspect-[590/400]" /></li>)}</ul>}</div></>;
    }
    case 'PRODUCT_COLLECTION': {
      if (!s.products?.length) return null;
      if (s.config.layout === 'showcase') return <Rail bleed eyebrow={s.eyebrow} title={s.title} label={name(s, 'Products')}>{s.products.map((p) => <li key={p.id} className="w-[min(400px,86vw)] border-l border-line first:border-l-0"><Link href={`/product/${p.slug}`} className="group flex h-full flex-col bg-mist p-9 hover:bg-soft focus-visible:-outline-offset-2"><span className="block truncate text-2xl leading-8 font-medium text-ink">{p.name}</span><span className="block min-h-6">{p.kind}</span><span className="relative mt-4 block aspect-square bg-white">{p.image && <Image src={p.image.url} alt="" fill sizes="328px" className="object-contain" />}<span aria-hidden className="btn btn-lg absolute top-1/2 left-1/2 -translate-1/2 gap-3.5 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">Shop now<ArrowUpRight size={20} strokeWidth={1.75} /></span></span>{p.tagline && <span className="mt-4 block px-4 text-center font-accent text-[30px] leading-[33px] group-hover:text-brand">{p.tagline}</span>}</Link></li>)}</Rail>;
      if (s.config.layout === 'carousel') return <><Rail eyebrow={s.eyebrow} title={s.title} label={name(s, 'Products')}>{s.products.map((p) => <li key={p.id} className="w-[calc((100%-20px)/2)] md:w-[calc((100%-40px)/3)] lg:w-[calc((100%-60px)/4)]"><ProductCard p={p} /></li>)}</Rail><ViewMore s={s} /></>;
      return <div className="wrap">{(s.title || s.endsAt) && <SectionHead eyebrow={s.eyebrow} title={s.title}>{s.endsAt && <Countdown endsAt={s.endsAt} />}</SectionHead>}<ProductGrid products={s.products} columns={s.config.columns ?? 4} /><ViewMore s={s} /></div>;
    }
    case 'BRAND_CAROUSEL': return s.brands?.length ? <div className="wrap"><SectionHead eyebrow={s.eyebrow} title={s.title} /><ul className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-6">{s.brands.map((b) => <li key={b.id}><Link href={`/brand/${b.slug}`} className="grid h-21 place-items-center border border-line bg-mist px-5 text-center font-semibold text-ink hover:border-brand">{b.logoUrl ? <Image src={b.logoUrl} alt={b.name} width={137} height={52} className="max-h-13 w-auto max-w-full object-contain mix-blend-multiply" /> : b.name}</Link></li>)}</ul></div> : null;
    case 'STATS': case 'FEATURE_LIST': return s.config.items?.length ? <div className="wrap">{s.title && <SectionHead eyebrow={s.eyebrow} title={s.title} />}<ul className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">{s.config.items.map((i) => <li key={i.title}>{i.value && <p className="font-display text-4xl text-brand">{i.value}</p>}<h3 className="font-semibold">{i.title}</h3>{i.text && <p>{i.text}</p>}</li>)}</ul></div> : null;
    case 'PRODUCT_REQUEST': return <div className="bg-soft py-16"><div className="wrap grid items-center gap-10 lg:grid-cols-2"><div><h2 className="h-page">{s.title}</h2><p className="mt-3 max-w-[50ch] text-ink">{s.subtitle}</p></div><ProductRequestForm /></div></div>;
    case 'PROMO_BANNER': { const img = s.banners?.[0]?.imageUrl ?? s.config.imageUrl; return <div className={`relative overflow-hidden ${img ? 'bg-[#7a4a86] text-white' : 'bg-soft text-ink'}`}>{img && <><Image src={img} alt="" fill sizes="100vw" className="object-cover object-[80%_50%]" /><div aria-hidden className="absolute inset-0 bg-linear-to-r from-black/60 via-black/35 to-transparent lg:from-black/15 lg:via-black/10 lg:to-60%" /></>}<div className="wrap relative grid min-h-[320px] content-center py-12 lg:min-h-[400px]">{s.eyebrow && <p className="mb-2">{s.eyebrow}</p>}<h2 className={`font-display text-[clamp(34px,4.2vw,60px)] leading-none whitespace-pre-line ${img ? 'text-white' : ''}`}>{s.title}</h2>{s.subtitle && <p className="mt-3 max-w-[48ch] text-lg">{s.subtitle}</p>}{cta && <div className="mt-7"><Link href={cta.url} className={`btn btn-lg min-w-39 ${img ? 'btn-white' : ''}`}>{cta.label}</Link></div>}</div></div>; }
    case 'CTA': return <Cta s={s} />;
    default: return null;
  }
}
/** Space above a section, from the design: tight around full-width bands, widest after the category and offer blocks. */
function gap(prev: Section | undefined, s: Section) {
  if (!prev) return ''; const band = (x: Section) => x.type === 'HERO' || x.type === 'PROMO_BANNER';
  if (band(prev) || band(s)) return 'mt-15'; if (prev.type === 'CATEGORY_GRID' || (prev.type === 'BANNER_GRID' && prev.title) || s.type === 'CTA') return 'mt-16 lg:mt-30';
  return 'mt-15 lg:mt-22';
}
export default async function Home() {
  const all = await getHomepage();
  const sections = all.filter((s) => !(s.type === 'PRODUCT_COLLECTION' && !s.products?.length) && !(s.type === 'BANNER_GRID' && !s.banners?.length) && !(s.type === 'BRAND_CAROUSEL' && !s.brands?.length));
  return sections.map((s, i) => s.type === 'HERO' ? <Block key={s.id} s={s} /> : <section key={s.id} data-section={s.type} data-cta={s.type === 'CTA' ? '' : undefined} className={`${gap(sections[i - 1], s)} ${s.type === 'CTA' && i === sections.length - 1 ? CTA_BAND : ''}`}><Block s={s} /></section>);
}
