import { CartView } from '@/components/cart-view';
import { CheckoutSteps } from '@/components/checkout-steps';
export const metadata = { title: 'Cart', robots: { index: false } };
export default function Page() { return <div className="wrap py-8 lg:py-10"><h1 className="sr-only">Cart</h1><CheckoutSteps current={0} /><CartView /></div>; }
