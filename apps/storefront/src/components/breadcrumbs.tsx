import Link from 'next/link';
import { jsonLd, SITE } from '@/lib/api';
export function Breadcrumbs({ items, className = 'py-4' }: { items: { name: string; href: string }[]; className?: string }) {
  const all = [{ name: 'Home', href: '/' }, ...items];
  return (<>
    <nav aria-label="Breadcrumb" className={`text-sm ${className}`}><ol className="flex flex-wrap gap-x-2">{all.map((c, i) => <li key={c.href} className="flex gap-2">{i > 0 && <span aria-hidden>»</span>}{i === all.length - 1 ? <span aria-current="page" className="text-ink">{c.name}</span> : <Link href={c.href} className="hover:text-brand">{c.name}</Link>}</li>)}</ol></nav>
    <script type="application/ld+json" dangerouslySetInnerHTML={jsonLd({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: all.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: SITE + c.href })) })} />
  </>);
}
