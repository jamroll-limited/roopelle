import { MigrationDetail } from '@/components/migration';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <MigrationDetail id={(await params).id} />; }
