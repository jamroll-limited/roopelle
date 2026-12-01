import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getPage } from '@/lib/api';
export const revalidate = 300;
export const generateStaticParams = () => [];
type Props = { params: Promise<{ page: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> { const { page } = await params; const p = await getPage(page); return p ? { title: p.seoTitle ?? p.title, description: p.seoDescription ?? undefined, alternates: { canonical: `/${page}` } } : {}; }
export default async function Page({ params }: Props) { const p = await getPage((await params).page); if (!p) notFound(); return <article className="wrap py-10"><h1 className="h-page mb-6">{p.title}</h1><div className="prose-rp max-w-[75ch]" dangerouslySetInnerHTML={{ __html: p.content }} /></article>; }
