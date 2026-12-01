import { CheckoutSteps } from '@/components/checkout-steps';
import { OrderView } from '@/components/order-view';
export const metadata = { title: 'Your order', robots: { index: false } };
export default async function Page({ params }: { params: Promise<{ number: string }> }) { return <div className="wrap py-8 lg:py-10"><CheckoutSteps current={2} /><OrderView number={(await params).number} /></div>; }
