import { HandoverDetail } from '@/components/handovers';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <HandoverDetail id={(await params).id} />; }
