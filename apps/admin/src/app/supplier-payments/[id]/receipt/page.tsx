import { SupplierReceipt } from '@/components/supplier-payments';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <SupplierReceipt id={(await params).id} />; }
