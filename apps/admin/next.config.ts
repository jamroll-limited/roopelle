import type { NextConfig } from 'next';
const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
const csp = ["default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`, "connect-src 'self'", "font-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"].join('; ');
const config: NextConfig = {
  poweredByHeader: false,
  experimental: { proxyTimeout: 90_000 },
  images: { localPatterns: [{ pathname: '/media/**' }, { pathname: '/api/v1/admin/**' }] },
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  async redirects() { return [{ source: '/imports/:path*', destination: '/product-migration/:path*', permanent: false }]; },
  async rewrites() { return [{ source: '/api/v1/:path*', destination: `${api}/api/v1/:path*` }, { source: '/media/:path*', destination: `${api}/media/:path*` }]; },
  async headers() { return [{ source: '/:path*', headers: [{ key: 'Content-Security-Policy', value: csp }, { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }, { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }, { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }] }]; },
};
export default config;
