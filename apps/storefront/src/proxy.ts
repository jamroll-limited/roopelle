import { NextResponse, type NextRequest } from 'next/server';

const API = `${process.env.API_INTERNAL_URL ?? 'http://localhost:4000'}/api/v1`;

/**
 * Old WooCommerce addresses. Products, categories and brands whose slug changed are looked up in the Redirect table
 * (the backend decodes and normalises the path, so the 24 percent-encoded Bangla product URLs match too). A failed or slow lookup
 * never blocks the page: the request carries on and the page decides between 200 and 404. The fixed rules (tags, CartFlows, Yoast sitemaps) are in next.config.ts.
 */
export async function proxy(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;
  const url = req.nextUrl.clone();
  if (pathname === '/') {
    // WooCommerce search: /?s=<text>&post_type=product
    const q = searchParams.get('s')?.trim();
    if (!q || searchParams.get('post_type') !== 'product') return NextResponse.next();
    url.pathname = '/search'; url.search = ''; url.searchParams.set('q', q);
    return NextResponse.redirect(url, 301);
  }
  try {
    const r = await fetch(`${API}/redirects?path=${encodeURIComponent(pathname)}`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return NextResponse.next();
    const { to } = (await r.json()) as { to?: string };
    // Only a path on this site is followed, never "//host".
    if (typeof to !== 'string' || !/^\/(?![/\\])/.test(to)) return NextResponse.next();
    url.pathname = to;
    return NextResponse.redirect(url, 301);
  } catch { return NextResponse.next(); }
}

export const config = { matcher: ['/product/:path*', '/product-category/:path*', '/brand/:path*', { source: '/', has: [{ type: 'query', key: 's' }] }] };
