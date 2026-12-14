import { Customer } from '@/components/customers';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <Customer id={(await params).id} />; }
