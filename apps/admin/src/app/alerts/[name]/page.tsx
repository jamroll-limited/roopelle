import { AlertList } from '@/components/alerts';
export default async function Page({ params }: { params: Promise<{ name: string }> }) { return <AlertList name={(await params).name} />; }
