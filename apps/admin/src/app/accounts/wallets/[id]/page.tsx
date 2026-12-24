import { Suspense } from 'react';
import { WalletStatement } from '@/components/accounts';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <Suspense><WalletStatement id={id} /></Suspense>; }
