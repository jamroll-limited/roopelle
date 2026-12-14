import { StockCard } from '@/components/products';
export default async function Page({ params }: { params: Promise<{ variantId: string }> }) { return <StockCard id={(await params).variantId} />; }
