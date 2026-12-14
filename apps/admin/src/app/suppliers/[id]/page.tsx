import { SupplierLedger } from '@/components/suppliers';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <SupplierLedger id={(await params).id} />; }
