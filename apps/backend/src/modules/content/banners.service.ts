import { Injectable } from '@nestjs/common';
import { BANNER_PLACEMENTS, BANNER_STORE_PATH, BANNER_WEB_URL } from '@roopelle/shared';
import { createHash } from 'node:crypto';
import type { Banner } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { VISIBLE } from '../catalog/catalog.service.js';
import { PUBLIC_BANNER, scheduled } from './content.service.js';

/** One visitor counts once per banner in this window, however often they click. */
export const BANNER_CLICK_WINDOW_SECONDS = 30 * 60;
/** Crawlers, link previewers, scripts and clients that send no user-agent at all. */
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|monitor|curl|wget|python-requests|httpclient|go-http-client|node-fetch|axios|scrapy|^$/i;

@Injectable()
export class BannersService {
  constructor(private readonly db: PrismaService, private readonly redis: RedisService) {}

  /** Banners whose start/end window contains now. */
  list(placement?: (typeof BANNER_PLACEMENTS)[number]) {
    return this.db.banner.findMany({ where: { ...scheduled(new Date()), ...(placement ? { placement } : {}) }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], take: 20, select: PUBLIC_BANNER });
  }

  /** Storefront path (or address) a click on the banner leads to; the home page when the target is gone. */
  async go(id: string, visit: { ip: string; userAgent: string; method: string }): Promise<string> {
    const banner = await this.db.banner.findUnique({ where: { id }, select: { id: true, linkType: true, linkValue: true } });
    if (!banner) return '/';
    if (visit.method === 'GET' && !BOT.test(visit.userAgent)) await this.count(banner.id, visit);
    return this.target(banner);
  }

  private async count(id: string, visit: { ip: string; userAgent: string }) {
    const visitor = createHash('sha256').update(`${visit.ip}|${visit.userAgent}`).digest('hex').slice(0, 32);
    // Redis unreachable: leave the count alone rather than count every click.
    const first = await this.redis.client.set(`banner-click:${id}:${visitor}`, '1', 'EX', BANNER_CLICK_WINDOW_SECONDS, 'NX').catch(() => null);
    if (first) await this.db.banner.update({ where: { id }, data: { clickCount: { increment: 1 } } });
  }

  private async target(b: Pick<Banner, 'linkType' | 'linkValue'>): Promise<string> {
    const v = b.linkValue ?? '';
    switch (b.linkType) {
      case 'PRODUCT': {
        const p = await this.db.product.findFirst({ where: { id: v, ...VISIBLE }, select: { slug: true } });
        return p ? `/product/${p.slug}` : '/';
      }
      case 'CATEGORY': {
        const c = await this.db.category.findFirst({ where: { id: v, isActive: true }, select: { path: true } });
        return c ? `/product-category/${c.path}` : '/';
      }
      case 'BRAND': {
        const br = await this.db.brand.findFirst({ where: { id: v, isActive: true }, select: { slug: true } });
        return br ? `/brand/${br.slug}` : '/';
      }
      case 'OFFER_PAGE': return BANNER_STORE_PATH.test(v) ? v : '/';
      case 'URL': return BANNER_STORE_PATH.test(v) || BANNER_WEB_URL.test(v) ? v : '/';
      default: return '/';
    }
  }
}
