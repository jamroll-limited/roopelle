import { SITE } from '@/lib/api';
export default function robots() { return { rules: { userAgent: '*', allow: '/', disallow: ['/cart', '/checkout', '/account', '/my-account', '/register', '/order/', '/wishlist', '/search', '/api/'] }, sitemap: `${SITE}/sitemap.xml` }; }
