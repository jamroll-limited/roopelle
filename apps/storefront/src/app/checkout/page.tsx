import { CheckoutSteps } from '@/components/checkout-steps';
import { CheckoutView } from '@/components/checkout-view';
import { Cta, CTA_BAND } from '@/components/cta';
import { getHomepage } from '@/lib/api';
export const metadata = { title: 'Checkout', robots: { index: false } };
export default async function Page() {
  // The same closing banner as the homepage, managed in the same place. The checkout never depends on it.
  const cta = await getHomepage().then((s) => s.find((x) => x.type === 'CTA'), () => undefined);
  return <><div className="wrap py-8 lg:py-10"><h1 className="sr-only">Checkout</h1><CheckoutSteps current={1} /><CheckoutView /></div>{cta && <section data-cta="" className={`mt-6 ${CTA_BAND}`}><Cta s={cta} /></section>}</>;
}
