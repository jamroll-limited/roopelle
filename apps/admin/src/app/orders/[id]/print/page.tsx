import { OrderPrint } from '@/components/orders';
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) { return <OrderPrint id={(await params).id} slip={(await searchParams).slip !== undefined} />; }
