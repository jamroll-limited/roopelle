import { SupplierReturnDetail } from '@/components/suppliers';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <SupplierReturnDetail id={(await params).id} />; }
