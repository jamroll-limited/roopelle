import { Injectable, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { cookieOptions, hashToken, newToken, WISHLIST_COOKIE, type AppRequest } from '../../common/auth.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { cardInclude, toCard, VISIBLE } from '../catalog/catalog.service.js';

@Injectable()
export class WishlistService {
  constructor(private readonly db: PrismaService) {}
  private where(req: AppRequest) {
    if (req.user) return { userId: req.user.id };
    const t = (req.cookies as Record<string, string>)[WISHLIST_COOKIE];
    return t ? { guestTokenHash: hashToken(t) } : null;
  }
  async get(req: AppRequest) {
    const where = this.where(req);
    const w = where && (await this.db.wishlist.findUnique({ where, include: { items: { where: { product: VISIBLE }, orderBy: { createdAt: 'desc' }, include: { product: { include: cardInclude } } } } }));
    return { items: w ? w.items.map((i) => toCard(i.product)) : [] };
  }
  async add(req: AppRequest, res: Response, productId: string) {
    if (!(await this.db.product.findFirst({ where: { id: productId, ...VISIBLE } }))) throw new NotFoundException('Product not found');
    const where = this.where(req);
    let w = where && (await this.db.wishlist.findUnique({ where }));
    if (!w) {
      if (req.user) w = await this.db.wishlist.create({ data: { userId: req.user.id } });
      else { const t = newToken(); res.cookie(WISHLIST_COOKIE, t, cookieOptions(180)); w = await this.db.wishlist.create({ data: { guestTokenHash: hashToken(t) } }); }
    }
    await this.db.wishlistItem.upsert({ where: { wishlistId_productId: { wishlistId: w.id, productId } }, create: { wishlistId: w.id, productId }, update: {} });
    return this.ids(w.id);
  }
  async remove(req: AppRequest, productId: string) {
    const where = this.where(req);
    const w = where && (await this.db.wishlist.findUnique({ where }));
    if (!w) return { productIds: [] };
    await this.db.wishlistItem.deleteMany({ where: { wishlistId: w.id, productId } });
    return this.ids(w.id);
  }
  private async ids(wishlistId: string) {
    return { productIds: (await this.db.wishlistItem.findMany({ where: { wishlistId }, select: { productId: true } })).map((i) => i.productId) };
  }
  async merge(token: string, userId: string) {
    await this.db.$transaction(async (tx) => {
      const guest = await tx.wishlist.findUnique({ where: { guestTokenHash: hashToken(token) }, include: { items: true } });
      if (!guest) return;
      const w = await tx.wishlist.upsert({ where: { userId }, update: {}, create: { userId } });
      await tx.wishlistItem.createMany({ data: guest.items.map((i) => ({ wishlistId: w.id, productId: i.productId })), skipDuplicates: true });
      await tx.wishlist.delete({ where: { id: guest.id } });
    });
  }
}
