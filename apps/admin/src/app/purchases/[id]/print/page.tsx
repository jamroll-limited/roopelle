import { PurchasePrint } from '@/components/purchase-print';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <PurchasePrint id={(await params).id} />; }
