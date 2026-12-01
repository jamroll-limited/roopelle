import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { slugify, type ProductInput } from '@roopelle/shared';
import sanitizeHtml from 'sanitize-html';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { OrdersService } from '../orders/orders.service.js';

export const cleanHtml = (h: string | null | undefined) => (h ? sanitizeHtml(h, { allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'h2', 'h3', 'h4', 'a', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th'], allowedAttributes: { a: ['href', 'title', 'rel'] }, allowedSchemes: ['http', 'https', 'mailto', 'tel'] }) : h);

export const adminProductInclude = { brand: true, images: { orderBy: { position: 'asc' } }, categories: true, tags: { include: { tag: true } }, attributes: { include: { attribute: true, value: true } }, variants: { orderBy: { position: 'asc' }, include: { inventory: true, attributes: { include: { attribute: true, value: true } } } } } satisfies Prisma.ProductInclude;

@Injectable()
export class ProductsService {
  constructor(private readonly db: PrismaService, private readonly aggregates: AggregateService, private readonly redis: RedisService, private readonly orders: OrdersService) {}

  async uniqueSlug(tx: Tx, base: string, exceptId?: string) {
    const root = slugify(base) || 'product';
    for (let i = 1; ; i++) {
      const slug = i === 1 ? root : `${root}-${i}`;
      const hit = await tx.product.findUnique({ where: { slug }, select: { id: true } });
      if (!hit || hit.id === exceptId) return slug;
    }
  }

  /** Create or update in one transaction. Variants missing from the input are deactivated (kept for order history). */
  async save(input: ProductInput, id: string | null, actorId: string | null, tx: Tx): Promise<string> {
    const existing = id ? await tx.product.findFirst({ where: { id, deletedAt: null }, include: { variants: true } }) : null;
    if (id && !existing) throw new NotFoundException('Product not found');
    const slug = input.slug ?? existing?.slug ?? (await this.uniqueSlug(tx, input.name));
    const data = {
      name: input.name, slug, sku: input.sku ?? null, type: input.type, status: input.status, shortDescription: cleanHtml(input.shortDescription), description: cleanHtml(input.description), brandId: input.brandId ?? null,
      isFeatured: input.isFeatured, isNew: input.isNew, seoTitle: input.seoTitle, seoDescription: input.seoDescription, lengthMm: input.lengthMm, widthMm: input.widthMm, heightMm: input.heightMm,
      publishedAt: existing?.publishedAt ?? (input.status === 'ACTIVE' ? new Date() : null),
    };
    const p = existing ? await tx.product.update({ where: { id: existing.id }, data }) : await tx.product.create({ data });

    await tx.productCategory.deleteMany({ where: { productId: p.id } });
    if (input.categoryIds.length) await tx.productCategory.createMany({ data: [...new Set(input.categoryIds)].map((categoryId, i) => ({ productId: p.id, categoryId, isPrimary: input.primaryCategoryId ? categoryId === input.primaryCategoryId : i === 0 })) });
    await tx.productTag.deleteMany({ where: { productId: p.id } });
    for (const name of new Set(input.tags)) {
      const tag = await tx.tag.upsert({ where: { slug: slugify(name) }, create: { name, slug: slugify(name) }, update: {} });
      await tx.productTag.upsert({ where: { productId_tagId: { productId: p.id, tagId: tag.id } }, create: { productId: p.id, tagId: tag.id }, update: {} });
    }
    await tx.productImage.updateMany({ where: { productId: p.id, id: { notIn: input.imageIds } }, data: { position: 999 } });
    for (const [position, imageId] of input.imageIds.entries()) await tx.productImage.updateMany({ where: { id: imageId, productId: p.id }, data: { position } });

    await tx.productAttributeAssignment.deleteMany({ where: { productId: p.id } });
    const valueOf = async (attr: string, value: string) => {
      const v = await tx.productAttributeValue.findFirst({ where: { slug: value, attribute: { slug: attr } } });
      if (!v) throw new BadRequestException(`Unknown attribute value ${attr}=${value}`);
      return v;
    };
    const assign = (attributeId: string, valueId: string, usedForVariation: boolean) => tx.productAttributeAssignment.upsert({ where: { productId_valueId: { productId: p.id, valueId } }, create: { productId: p.id, attributeId, valueId, usedForVariation }, update: {} });
    for (const [attr, values] of Object.entries(input.specs)) for (const value of values) { const v = await valueOf(attr, value); await assign(v.attributeId, v.id, false); }

    if (input.type === 'VARIABLE') {
      const keys = input.variants.map((v) => Object.keys(v.attributes).sort().join(','));
      if (!keys[0] || keys.some((k) => k !== keys[0])) throw new BadRequestException('Every variation must define the same attributes');
      const combos = input.variants.map((v) => JSON.stringify(Object.entries(v.attributes).sort()));
      if (new Set(combos).size !== combos.length) throw new BadRequestException('Two variations have the same attribute combination');
    }
    // Clear the default first: a partial unique index allows only one per product.
    await tx.productVariant.updateMany({ where: { productId: p.id }, data: { isDefault: false } });
    const kept: string[] = [];
    for (const [position, v] of input.variants.entries()) {
      const match = existing?.variants.find((x) => (v.id ? x.id === v.id : !!v.sku && x.sku?.toLowerCase() === v.sku.toLowerCase()));
      if (v.id && !match) throw new BadRequestException(`Unknown variant ${v.id}`);
      if (v.imageId && !(await tx.productImage.findFirst({ where: { id: v.imageId, productId: p.id } }))) throw new BadRequestException('Variant image does not belong to this product');
      const vd = { sku: v.sku ?? null, name: v.name ?? null, regularPrice: v.regularPrice, salePrice: v.salePrice ?? null, saleStartsAt: v.saleStartsAt ?? null, saleEndsAt: v.saleEndsAt ?? null, ...(v.costPrice !== undefined ? { costPrice: v.costPrice } : {}), weightGrams: v.weightGrams ?? null, imageId: v.imageId ?? null, isActive: v.isActive, position, isDefault: position === 0 };
      const row = match ? await tx.productVariant.update({ where: { id: match.id }, data: vd }) : await tx.productVariant.create({ data: { ...vd, productId: p.id } });
      kept.push(row.id);
      const inv = { trackInventory: v.trackInventory, allowBackorder: v.allowBackorder, lowStockThreshold: v.lowStockThreshold ?? null };
      const before = await tx.inventory.findUnique({ where: { variantId: row.id } });
      await tx.inventory.upsert({ where: { variantId: row.id }, create: { variantId: row.id, ...inv, stockStatus: v.trackInventory ? 'OUT_OF_STOCK' : 'IN_STOCK' }, update: inv });
      // Stock is only seeded here. Later changes go through inventory adjustments, so saving a stale form cannot overwrite sales.
      if (!before && v.stockQuantity) await this.orders.moveStock(tx, row.id, v.stockQuantity, 'INITIAL', undefined, actorId ?? undefined);
      await tx.productVariantAttribute.deleteMany({ where: { variantId: row.id } });
      for (const [attr, value] of Object.entries(v.attributes)) {
        const av = await valueOf(attr, value);
        await tx.productVariantAttribute.create({ data: { variantId: row.id, attributeId: av.attributeId, valueId: av.id } });
        await assign(av.attributeId, av.id, true);
      }
    }
    await tx.productVariant.updateMany({ where: { productId: p.id, id: { notIn: kept } }, data: { isActive: false } });
    await this.aggregates.refreshProduct(p.id, tx);
    return p.id;
  }

  async saveAndPublish(input: ProductInput, id: string | null, actorId: string) {
    try {
      const pid = await this.db.$transaction((tx) => this.save(input, id, actorId, tx), { timeout: 20_000 });
      await this.changed();
      return this.db.product.findUniqueOrThrow({ where: { id: pid }, include: adminProductInclude });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('That SKU or slug is already in use');
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') throw new BadRequestException('A selected brand or category does not exist');
      throw e;
    }
  }
  async changed() {
    await this.aggregates.refreshCounts();
    await this.redis.invalidate('products');
  }
}
