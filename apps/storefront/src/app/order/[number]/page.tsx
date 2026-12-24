import { Cta, CTA_BAND } from '@/components/cta';
import { OrderView } from '@/components/order-view';
import { docStore } from '@roopelle/shared/document';
import { getDelivery, getHomepage, getSettings } from '@/lib/api';
export const metadata = { title: 'Your order', robots: { index: false } };
export default async function Page({ params, searchParams }: { params: Promise<{ number: string }>; searchParams: Promise<{ payment?: string | string[] }> }) {
  // The banner and delivery times are extras: the order is shown without them if they cannot be loaded.
  const [{ number }, { payment }, s, zones, cta] = await Promise.all([params, searchParams, getSettings(), getDelivery().catch(() => []), getHomepage().then((x) => x.find((y) => y.type === 'CTA'), () => undefined)]);
  return <><div className="wrap py-8 lg:py-12"><OrderView number={number} payment={typeof payment === 'string' ? payment : undefined} store={{ ...docStore(s), email: typeof s['store.email'] === 'string' ? s['store.email'] : '' }} days={Object.fromEntries(zones.flatMap((z) => (z.estimatedDays ? [[z.name, z.estimatedDays]] : [])))} /></div>{cta && <section data-cta="" className={`mt-6 ${CTA_BAND}`}><Cta s={cta} /></section>}</>;
}
