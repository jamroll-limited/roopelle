import { formatBDT } from '@roopelle/shared/money';
import { ChevronLeft, ChevronRight, LayoutGrid, Star } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/breadcrumbs';
import { Cta, CTA_BAND } from '@/components/cta';
import { BoxedCard } from '@/components/product-card';
import { EditSlot, EditSlots, ProductEditProvider } from '@/components/product-edit';
import { ProductView } from '@/components/product-view';
import { Rail } from '@/components/rail';
import { ReviewForm } from '@/components/review-form';
import { autop } from '@/lib/autop';
import { getDelivery, getHomepage, getProduct, getRelated, getReviews, getSettings, jsonLd, SITE } from '@/lib/api';

export const revalidate = 60;
export const generateStaticParams = () => [];
type Props = { params: Promise<{ slug: string }> };
const plain = (h: string | null) => (h ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const p = await getProduct((await params).slug); if (!p) return {};
  const description = p.seoDescription ?? (plain(p.shortDescription ?? p.description).slice(0, 160) || `Buy ${p.name} in Bangladesh.`);
  return { title: p.seoTitle ?? p.name, description, alternates: { canonical: `/product/${p.slug}` }, openGraph: { title: p.name, description, images: p.image ? [p.image.url] : [] } };
}
const LIST = 'list-disc pl-5 grid gap-2 my-3'; const RETURN_RULES = ['Contact us within 3 days for damaged, defective, expired, or incorrect products.', 'Items must generally be unused and unopened and in original packaging.', 'Photo/video evidence may be required.', 'Opened or used cosmetics, skincare, perfumes, and personal-preference returns are not accepted.'];
function Section({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return <details open={open} className="group border-b border-line"><summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-4 text-xl font-semibold text-brand [&::-webkit-details-marker]:hidden"><h2 className="text-xl text-brand">{title}</h2><span aria-hidden className="relative block size-4"><i className="absolute top-1/2 left-0 h-0.5 w-full -translate-y-1/2 bg-brand" /><i className="absolute top-0 left-1/2 h-full w-0.5 -translate-x-1/2 bg-brand group-open:hidden" /></span></summary><div className="pb-7">{children}</div></details>;
}
export default async function Page({ params }: Props) {
  const { slug } = await params; const p = await getProduct(slug); if (!p) notFound();
  const [related, reviews, settings, delivery, home] = await Promise.all([getRelated(slug), getReviews(slug), getSettings(), getDelivery().catch(() => []), getHomepage().catch(() => [])]);
  const cta = home.find((x) => x.type === 'CTA'); const text = (k: string) => (typeof settings[k] === 'string' ? (settings[k] as string) : null); // A product's own returns text wins; otherwise the store's, then the built-in default.
  const storeWindow = text('store.returnWindow') ?? 'Within 45 days of purchase'; const storeRules = text('store.returnRules') ?? RETURN_RULES.join('\n');
  const rules = (p.returnRules ?? storeRules).split('\n').map((x) => x.trim()).filter(Boolean); const cod = delivery.filter((d) => d.codAllowed).length;
  const crumbs = [...(p.breadcrumbs.length ? p.breadcrumbs : [{ name: 'Shop', href: '/shop' }]), { name: p.name, href: `/product/${p.slug}` }];
  const url = `${SITE}/product/${p.slug}`; const availability = (s: boolean) => `https://schema.org/${s ? 'InStock' : 'OutOfStock'}`;
  const schema = { '@context': 'https://schema.org', '@type': 'Product', name: p.name, sku: p.sku ?? p.variants[0]?.sku ?? undefined, description: plain(p.description ?? p.shortDescription), image: p.images.map((i) => SITE + i.url), ...(p.brand ? { brand: { '@type': 'Brand', name: p.brand.name } } : {}), offers: p.variants.map((v) => ({ '@type': 'Offer', sku: v.sku, price: v.price, priceCurrency: 'BDT', availability: availability(v.inStock), url })), ...(p.ratingCount > 0 ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: p.ratingAvg, reviewCount: p.ratingCount } } : {}) };
  const step = 'grid size-9 place-items-center hover:text-brand';
  const top = <div className="flex items-start justify-between gap-4"><Breadcrumbs className="leading-6" items={crumbs} /><nav aria-label="Other products" className="-mt-1.5 flex shrink-0">{p.previous && <Link href={`/product/${p.previous.slug}`} className={step} aria-label={`Previous product: ${p.previous.name}`} title={p.previous.name}><ChevronLeft size={18} aria-hidden /></Link>}<Link href={p.breadcrumbs.at(-1)?.href ?? '/shop'} className={step} aria-label="All products" title="All products"><LayoutGrid size={15} aria-hidden /></Link>{p.next && <Link href={`/product/${p.next.slug}`} className={step} aria-label={`Next product: ${p.next.name}`} title={p.next.name}><ChevronRight size={18} aria-hidden /></Link>}</nav></div>;
  return (<>
    <ProductEditProvider product={p} returns={{ storeWindow, storeRules }}><div className="wrap pt-8 lg:pt-10"><div className="mx-auto max-w-[1092px]">
      {/* Remounts when the variations change (staff editing), so the chosen options start over. */}
      <ProductView key={`${p.id}:${p.type}:${p.variants.map((v) => v.id).join()}`} p={p} top={top} url={url} returns={p.returnWindow ?? storeWindow} social={(settings['store.social'] ?? {}) as Record<string, string>} />
      <div className="mt-12 border-t border-line lg:mt-16">
        {p.description ? <Section title="Product description" open><EditSlots className="mb-3"><EditSlot target="description" label="Edit description" /></EditSlots><div className="prose-rp" dangerouslySetInnerHTML={{ __html: autop(p.description) }} /></Section> : <EditSlots className="border-b border-line py-4"><EditSlot target="description" label="Add description" /></EditSlots>}
        {p.specs.length > 0 && <Section title="Specifications"><dl className="max-w-[75ch]">{p.specs.map((s) => <div key={s.name} className="grid grid-cols-[160px_1fr] border-b border-line py-2"><dt className="font-semibold text-ink">{s.name}</dt><dd>{s.values.join(', ')}</dd></div>)}</dl></Section>}
        <Section title="Shipping and Returns"><EditSlots className="mb-3"><EditSlot target="returns" label="Edit shipping and returns" /></EditSlots><h3 className="text-ink">Shipping</h3><ul className={LIST}><li>Nationwide delivery across Bangladesh.</li>{delivery.map((d) => <li key={d.name}>{d.name}: <b className="text-ink">{formatBDT(d.cost)}{d.estimatedDays && `, ${d.estimatedDays}`}</b>{d.freeOver && ` (free over ${formatBDT(d.freeOver)})`}</li>)}{cod > 0 && <li><b className="text-ink">Cash on Delivery (COD)</b> available{cod < delivery.length ? ' in most areas' : ''}.</li>}</ul>{rules.length > 0 && <><h3 className="mt-5 text-ink">Returns</h3><ul className={LIST}>{rules.map((r) => <li key={r}>{r}</li>)}</ul></>}<p>For full details please see our <Link className="font-semibold text-brand hover:underline" href="/refund-returns">Refund &amp; Return Policy</Link> and <Link className="font-semibold text-brand hover:underline" href="/shipping-delivery">Shipping &amp; Delivery Policy</Link>.</p></Section>
      </div>
      <div className="mt-8 grid gap-10 lg:grid-cols-2" id="reviews"><section aria-labelledby="rv"><h2 id="rv" className="font-semibold">Reviews{reviews.length > 0 && ` (${reviews.length})`}</h2><div className="mt-4 grid gap-6">{reviews.length ? reviews.map((r) => <article key={r.id}><p className="flex flex-wrap items-center gap-x-2 font-semibold text-ink">{r.name}<span className="flex" role="img" aria-label={`${r.rating} out of 5 stars`}>{[1, 2, 3, 4, 5].map((n) => <Star key={n} size={14} aria-hidden className={n <= r.rating ? 'fill-star text-star' : 'text-line'} />)}</span>{r.isVerifiedPurchase && <span className="text-sm font-normal">Verified purchase</span>}</p>{r.title && <h3 className="font-semibold">{r.title}</h3>}<p>{r.body}</p></article>) : <p>There are no reviews yet.</p>}</div></section><section aria-labelledby="rf"><h2 id="rf" className="mb-4 font-semibold">{reviews.length ? 'Write a review' : `Be the first to review “${p.name}”`}</h2><ReviewForm slug={p.slug} /></section></div>
      <script type="application/ld+json" dangerouslySetInnerHTML={jsonLd(schema)} />
    </div></div></ProductEditProvider>
    {related.length > 0 && <section className="mt-16 lg:mt-22"><Rail eyebrow="Most Popular" title="You Might Also Like" label="You might also like" gap="gap-3.5" action={<Link href={p.breadcrumbs.at(-1)?.href ?? '/shop?sort=popularity'} className="btn btn-lg">View more</Link>}>{related.map((x) => <li key={x.id} className="w-[calc((100%-14px)/2)] md:w-[calc((100%-28px)/3)] lg:w-[calc((100%-56px)/5)]"><BoxedCard p={x} /></li>)}</Rail></section>}
    {cta && <section data-cta="" className={`mt-12 ${CTA_BAND}`}><Cta s={cta} /></section>}
  </>);
}
