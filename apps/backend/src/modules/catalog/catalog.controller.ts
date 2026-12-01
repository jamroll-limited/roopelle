import { BadRequestException, Controller, Get, Post, Param, NotFoundException } from '@nestjs/common';
import { productListQuerySchema, reviewSchema, searchSuggestQuerySchema, type ProductListQuery, type SessionUserDTO } from '@roopelle/shared';
import type { z } from 'zod';
import { CurrentUser, RateLimit, RequireAuth } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { CatalogService, VISIBLE } from './catalog.service.js';

@Controller()
export class CatalogController {
  constructor(private readonly catalog: CatalogService, private readonly db: PrismaService) {}

  @Get('products') list(@ZQuery(productListQuerySchema) q: ProductListQuery) { return this.catalog.list(q); }
  @Get('products/:slug') detail(@Param('slug') slug: string) { return this.catalog.detail(slug); }
  @Get('products/:slug/related') related(@Param('slug') slug: string) { return this.catalog.related(slug); }
  @Get('products/:slug/reviews') async reviews(@Param('slug') slug: string) {
    return this.db.productReview.findMany({ where: { product: { slug, ...VISIBLE }, status: 'APPROVED' }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, name: true, rating: true, title: true, body: true, isVerifiedPurchase: true, createdAt: true } });
  }
  @RequireAuth() @RateLimit(5, 3600)
  @Post('products/:slug/reviews') async review(@Param('slug') slug: string, @ZBody(reviewSchema) b: z.infer<typeof reviewSchema>, @CurrentUser() u: SessionUserDTO) {
    const p = await this.db.product.findFirst({ where: { slug, ...VISIBLE }, select: { id: true } });
    if (!p) throw new NotFoundException();
    if (await this.db.productReview.findFirst({ where: { productId: p.id, userId: u.id } })) throw new BadRequestException('You have already reviewed this product');
    const bought = await this.db.orderItem.findFirst({ where: { productId: p.id, order: { userId: u.id, status: 'DELIVERED' } } });
    await this.db.productReview.create({ data: { productId: p.id, userId: u.id, name: u.name, email: u.email, rating: b.rating, title: b.title, body: b.body, isVerifiedPurchase: !!bought } });
    return { status: 'PENDING' };
  }
  @Get('search/suggest') suggest(@ZQuery(searchSuggestQuerySchema) q: { q: string; limit: number }) { return this.catalog.suggest(q.q, q.limit); }
  @Get('search') async search(@ZQuery(productListQuerySchema) q: ProductListQuery) {
    const r = await this.catalog.list(q);
    if (q.q && q.page === 1) await this.db.searchLog.create({ data: { query: q.q, normalized: q.q.toLowerCase().trim(), resultsCount: r.total } });
    return r;
  }
  @Get('categories') categories() { return this.catalog.categories(); }
  @Get('brands') brands() { return this.catalog.brands(); }
  @Get('sitemap') sitemap() { return this.catalog.sitemap(); }
}
