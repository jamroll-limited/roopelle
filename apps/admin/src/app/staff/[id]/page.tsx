import { Employee } from '@/components/employee';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <Employee id={(await params).id} />; }
