import { DropBatch } from '@/components/drop';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <DropBatch id={(await params).id} />; }
