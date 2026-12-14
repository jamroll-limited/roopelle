import { Suspense } from 'react';
import { SmsCampaign } from '@/components/sms-campaigns';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <Suspense><SmsCampaign id={(await params).id} /></Suspense>; }
