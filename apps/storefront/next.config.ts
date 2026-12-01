import type { NextConfig } from 'next';
const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
const csp = ["default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`, "connect-src 'self'", "font-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"].join('; ');
const config: NextConfig = {
  poweredByHeader: false,
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  async redirects() { return [{ source: '/refund_returns', destination: '/refund-returns', permanent: true }]; },
  images: { formats: ['image/avif', 'image/webp'], localPatterns: [{ pathname: '/media/**' }], minimumCacheTTL: 2678400, deviceSizes: [360, 430, 640, 768, 1024, 1280, 1920], imageSizes: [96, 160, 240, 320] },
  async rewrites() { return [{ source: '/api/v1/:path*', destination: `${api}/api/v1/:path*` }, { source: '/media/:path*', destination: `${api}/media/:path*` }]; },
  async headers() { return [{ source: '/:path*', headers: [{ key: 'Content-Security-Policy', value: csp }, { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }, { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }] }]; },
};
export default config;
