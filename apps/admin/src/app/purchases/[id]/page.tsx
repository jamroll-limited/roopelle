import { PurchaseDetail } from '@/components/purchase-detail';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <PurchaseDetail id={(await params).id} />; }
