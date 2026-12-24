import { Suspense } from 'react';
import { PartnerLedger } from '@/components/partner-ledger';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <Suspense><PartnerLedger id={(await params).id} /></Suspense>; }
