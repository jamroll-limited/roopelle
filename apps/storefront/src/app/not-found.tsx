import Link from 'next/link';
export default function NotFound() { return <div className="wrap py-24 text-center"><h1 className="h-page">We can’t find that page</h1><p className="mt-3 mb-8">It may have moved or the product may no longer be available.</p><Link href="/shop" className="btn">Browse products</Link></div>; }
