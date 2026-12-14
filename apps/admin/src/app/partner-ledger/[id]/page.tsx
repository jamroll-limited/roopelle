import { PartnerLedger } from '@/components/partner-ledger';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <PartnerLedger id={(await params).id} />; }
