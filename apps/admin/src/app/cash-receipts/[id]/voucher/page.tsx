import { CashVoucher } from '@/components/partner-ledger';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <CashVoucher id={(await params).id} />; }
