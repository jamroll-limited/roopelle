import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { productInputSchema, slugify, type ProductInput, type ProductPatch, type VariantPriceInput } from '@roopelle/shared';
import sanitizeHtml from 'sanitize-html';
import type { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { OPENING_SUPPLIER_ID, StockService } from '../stock/stock.service.js';

export const cleanHtml = (h: string | null | undefined) => (h ? sanitizeHtml(h, { allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'h2', 'h3', 'h4', 'a', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th'], allowedAttributes: { a: ['href', 'title', 'rel'] }, allowedSchemes: ['http', 'https', 'mailto', 'tel'] }) : h);

export const adminProductInclude = { brand: true, images: { orderBy: { position: 'asc' } }, categories: true, tags: { include: { tag: true } }, attributes: { include: { attribute: true, value: true } }, variants: { orderBy: { position: 'asc' }, include: { inventory: true, attributes: { include: { attribute: true, value: true } } } } } satisfies Prisma.ProductInclude;
type AdminProduct = Prisma.ProductGetPayload<{ include: typeof adminProductInclude }>;
type AdminVariant = AdminProduct['variants'][number];
type RawInput = z.input<typeof productInputSchema>;
type RawVariant = RawInput['variants'][number];
const attrsOf = (v: AdminVariant) => Object.fromEntries(v.attributes.map((a) => [a.attribute.slug, a.value.slug]));
const sameAttrs = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
/** Drops keys that were not sent, so they cannot overwrite saved values. Null stays: it clears. */
const given = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as Partial<T>;

/** A saved variation as the editor would send it. Cost price is left out, so it never changes; stock only seeds new rows. */
function variantToInput(v: AdminVariant, simple: boolean): RawVariant {
  return { id: v.id, sku: v.sku, name: v.name ?? undefined, barcode: v.barcode, regularPrice: v.regularPrice.toFixed(2), salePrice: v.salePrice?.toFixed(2) ?? null, saleStartsAt: v.saleStartsAt, saleEndsAt: v.saleEndsAt, stockQuantity: 0, trackInventory: true, allowBackorder: v.inventory?.allowBackorder ?? false, lowStockThreshold: v.inventory?.lowStockThreshold ?? null, weightGrams: v.weightGrams, imageId: v.imageId, isActive: v.isActive, attributes: simple ? {} : attrsOf(v) };
}
/** The saved product as a full save request, matching what the admin editor sends for it. */
export function productToInput(p: AdminProduct): RawInput {
  const simple = p.type === 'SIMPLE';
  const kept = simple ? [p.variants.find((v) => v.isActive) ?? p.variants[0]].filter((v): v is AdminVariant => !!v) : p.variants.filter((v) => v.attributes.length > 0);
  const specs: Record<string, string[]> = {};
  for (const a of p.attributes) if (!a.usedForVariation) (specs[a.attribute.slug] ??= []).push(a.value.slug);
  const cats = [...p.categories].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map((c) => c.categoryId);
  return {
    name: p.name, slug: p.slug, sku: p.sku, type: p.type, status: p.status, shortDescription: p.shortDescription, description: p.description, brandId: p.brandId,
    categoryIds: cats, primaryCategoryId: cats[0] ?? null, tags: p.tags.map((t) => t.tag.name), isFeatured: p.isFeatured, isNew: p.isNew, seoTitle: p.seoTitle, seoDescription: p.seoDescription,
    lengthMm: p.lengthMm, widthMm: p.widthMm, heightMm: p.heightMm, specs, variants: kept.map((v) => variantToInput(v, simple)), imageIds: p.images.map((i) => i.id), returnWindow: p.returnWindow, returnRules: p.returnRules,
  };
}

@Injectable()
export class ProductsService {
  constructor(private readonly db: PrismaService, private readonly aggregates: AggregateService, private readonly redis: RedisService, private readonly stock: StockService) {}

  async uniqueSlug(tx: Tx, base: string, exceptId?: string) {
    const root = slugify(base) || 'product';
    for (let i = 1; ; i++) {
      const slug = i === 1 ? root : `${root}-${i}`;
      const hit = await tx.product.findUnique({ where: { slug }, select: { id: true } });
      if (!hit || hit.id === exceptId) return slug;
    }
  }

  /** Create or update in one transaction. Variants missing from the input are deactivated (kept for order history). */
  async save(input: ProductInput, id: string | null, actorId: string | null, tx: Tx) {
    const existing = id ? await tx.product.findFirst({ where: { id, deletedAt: null }, include: { variants: true } }) : null;
    if (id && !existing) throw new NotFoundException('Product not found');
    const slug = input.slug ?? existing?.slug ?? (await this.uniqueSlug(tx, input.name));
    const data = {
      name: input.name, slug, sku: input.sku ?? null, type: input.type, status: input.status, shortDescription: cleanHtml(input.shortDescription), description: cleanHtml(input.description), brandId: input.brandId ?? null,
      isFeatured: input.isFeatured, isNew: input.isNew, seoTitle: input.seoTitle, seoDescription: input.seoDescription, lengthMm: input.lengthMm, widthMm: input.widthMm, heightMm: input.heightMm,
      publishedAt: existing?.publishedAt ?? (input.status === 'ACTIVE' ? new Date() : null),
      // Not sent (the admin editor and imports): unchanged. Empty: the store settings apply again.
      ...(input.returnWindow !== undefined ? { returnWindow: input.returnWindow || null } : {}),
      ...(input.returnRules !== undefined ? { returnRules: input.returnRules?.trim() || null } : {}),
    };
    const p = existing ? await tx.product.update({ where: { id: existing.id }, data }) : await tx.product.create({ data });

    if (existing) await tx.productCategory.deleteMany({ where: { productId: p.id } });
    if (input.categoryIds.length) await tx.productCategory.createMany({ data: [...new Set(input.categoryIds)].map((categoryId, i) => ({ productId: p.id, categoryId, isPrimary: input.primaryCategoryId ? categoryId === input.primaryCategoryId : i === 0 })) });
    if (existing) await tx.productTag.deleteMany({ where: { productId: p.id } });
    for (const name of new Set(input.tags)) {
      const tag = await tx.tag.upsert({ where: { slug: slugify(name) }, create: { name, slug: slugify(name) }, update: {} });
      await tx.productTag.upsert({ where: { productId_tagId: { productId: p.id, tagId: tag.id } }, create: { productId: p.id, tagId: tag.id }, update: {} });
    }
    if (existing) await tx.productImage.updateMany({ where: { productId: p.id, id: { notIn: input.imageIds } }, data: { position: 999 } });
    for (const [position, imageId] of input.imageIds.entries()) await tx.productImage.updateMany({ where: { id: imageId, productId: p.id }, data: { position } });

    if (existing) await tx.productAttributeAssignment.deleteMany({ where: { productId: p.id } });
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
    if (existing) await tx.productVariant.updateMany({ where: { productId: p.id }, data: { isDefault: false } });
    const kept: string[] = [];
    for (const [position, v] of input.variants.entries()) {
      const match = existing?.variants.find((x) => (v.id ? x.id === v.id : !!v.sku && x.sku?.toLowerCase() === v.sku.toLowerCase()));
      if (v.id && !match) throw new BadRequestException(`Unknown variant ${v.id}`);
      if (v.imageId && !(await tx.productImage.findFirst({ where: { id: v.imageId, productId: p.id } }))) throw new BadRequestException('Variant image does not belong to this product');
      const vd = { sku: v.sku ?? null, name: v.name ?? null, regularPrice: v.regularPrice, salePrice: v.salePrice ?? null, saleStartsAt: v.saleStartsAt ?? null, saleEndsAt: v.saleEndsAt ?? null, ...(v.costPrice !== undefined ? { costPrice: v.costPrice } : {}), ...(v.mrp !== undefined ? { mrp: v.mrp } : {}), ...(v.barcode !== undefined ? { barcode: v.barcode || null } : {}), weightGrams: v.weightGrams ?? null, imageId: v.imageId ?? null, isActive: v.isActive, position, isDefault: position === 0 };
      const row = match ? await tx.productVariant.update({ where: { id: match.id }, data: vd }) : await tx.productVariant.create({ data: { ...vd, productId: p.id } });
      kept.push(row.id);
      // Stock is always tracked: whatever the request says, the row is saved as tracked.
      const inv = { trackInventory: true, allowBackorder: v.allowBackorder, lowStockThreshold: v.lowStockThreshold ?? null };
      const before = match && await tx.inventory.findUnique({ where: { variantId: row.id }, select: { variantId: true } });
      await tx.inventory.upsert({ where: { variantId: row.id }, create: { variantId: row.id, ...inv, stockStatus: v.allowBackorder ? 'ON_BACKORDER' : 'OUT_OF_STOCK' }, update: inv });
      // A row that was untracked, or whose backorder setting changed, gets its status from on-hand again.
      if (before) await tx.$executeRaw(Prisma.sql`UPDATE "Inventory" SET "stockStatus" = (CASE WHEN "quantity" > 0 THEN 'IN_STOCK' WHEN "allowBackorder" THEN 'ON_BACKORDER' ELSE 'OUT_OF_STOCK' END)::"StockStatus" WHERE "variantId" = ${row.id}`);
      // Stock is only seeded here, as an opening Batch. It changes later only through the stock ledger, so saving a stale form cannot overwrite sales.
      if (!before && v.stockQuantity) await this.stock.receive(tx, { variantId: row.id, quantity: v.stockQuantity, kind: 'OPENING', code: 'OPENING', supplierId: OPENING_SUPPLIER_ID, actorId });
      if (match) await tx.productVariantAttribute.deleteMany({ where: { variantId: row.id } });
      for (const [attr, value] of Object.entries(v.attributes)) {
        const av = await valueOf(attr, value);
        await tx.productVariantAttribute.create({ data: { variantId: row.id, attributeId: av.attributeId, valueId: av.id } });
        await assign(av.attributeId, av.id, true);
      }
    }
    if (existing) await tx.productVariant.updateMany({ where: { productId: p.id, id: { notIn: kept } }, data: { isActive: false } });
    await this.aggregates.refreshProduct(p.id, tx);
    return { id: p.id, variantIds: kept };
  }

  /** The saved product with a change applied: unsent fields keep their saved values. Checked by the same rules as a full save. */
  async merge(p: AdminProduct, patch: ProductPatch, tx: Tx): Promise<ProductInput> {
    const base = productToInput(p); const type = patch.type ?? p.type;
    if (type !== p.type && !patch.variants) throw new BadRequestException('Send the variations when changing the product type');
    let variants = base.variants;
    if (patch.variants) {
      const slugs = [...new Set(patch.variants.flatMap((v) => Object.keys(v.attributes ?? {})))];
      const attrs = slugs.length ? await tx.productAttribute.findMany({ where: { slug: { in: slugs } }, orderBy: { sortOrder: 'asc' }, include: { values: true } }) : [];
      const label = (a: Record<string, string>) => attrs.filter((x) => a[x.slug]).map((x) => x.values.find((y) => y.slug === a[x.slug])?.value).filter(Boolean).join(' / ') || undefined;
      variants = patch.variants.map((v) => {
        const saved = v.id ? p.variants.find((x) => x.id === v.id) : undefined;
        if (v.id && !saved) throw new BadRequestException(`Unknown variant ${v.id}`);
        const from: RawVariant = saved ? variantToInput(saved, type === 'SIMPLE') : { regularPrice: '', isActive: true, attributes: {} };
        const attributes = type === 'SIMPLE' ? {} : (v.attributes ?? from.attributes ?? {});
        // A variation is named after its options; a saved name stays while the options do.
        const name = type === 'SIMPLE' ? from.name : saved?.name && sameAttrs(attributes, attrsOf(saved)) ? saved.name : label(attributes);
        return { ...from, ...given(v), attributes, name };
      });
    }
    const varied = new Set(type === 'VARIABLE' ? variants.flatMap((v) => Object.keys(v.attributes ?? {})) : []);
    const specs = Object.fromEntries(Object.entries(base.specs ?? {}).filter(([k]) => !varied.has(k)));
    const { name, sku, shortDescription, description, brandId, imageIds, returnWindow, returnRules } = patch;
    const r = productInputSchema.safeParse({ ...base, ...given({ name, sku, shortDescription, description, brandId, imageIds, returnWindow, returnRules }), type, specs, variants });
    if (!r.success) throw new BadRequestException({ message: 'Validation failed', errors: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return r.data;
  }

  /** Changes only what the patch names. The row lock keeps two editors from saving over each other halfway. */
  patchAndPublish(id: string, patch: ProductPatch, actorId: string) {
    return this.publish(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "Product" WHERE id = ${id} FOR UPDATE`);
      const p = await tx.product.findFirst({ where: { id, deletedAt: null }, include: adminProductInclude });
      if (!p) throw new NotFoundException('Product not found');
      return this.save(await this.merge(p, patch, tx), id, actorId, tx);
    });
  }

  /** Changes one variant's prices and nothing else. A sale period that is over is dropped, or the new sale price would never show; a running or coming one stays. */
  async setPrice(variantId: string, b: VariantPriceInput) {
    const select = { regularPrice: true, salePrice: true, saleStartsAt: true, saleEndsAt: true } satisfies Prisma.ProductVariantSelect;
    const out = await this.db.$transaction(async (tx) => {
      const v = await tx.productVariant.findFirst({ where: { id: variantId, isActive: true, product: { deletedAt: null } }, select: { productId: true } });
      if (!v) throw new NotFoundException('Variant not found');
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "Product" WHERE id = ${v.productId} FOR UPDATE`);
      const before = await tx.productVariant.findUniqueOrThrow({ where: { id: variantId }, select });
      const over = !!before.saleEndsAt && before.saleEndsAt <= new Date();
      const after = await tx.productVariant.update({ where: { id: variantId }, data: { regularPrice: b.regularPrice, salePrice: b.salePrice ?? null, ...(over ? { saleStartsAt: null, saleEndsAt: null } : {}) }, select });
      await this.aggregates.refreshProduct(v.productId, tx);
      return { before, after };
    });
    await this.changed();
    return out;
  }

  saveAndPublish(input: ProductInput, id: string | null, actorId: string) {
    return this.publish((tx) => this.save(input, id, actorId, tx));
  }
  private async publish(run: (tx: Tx) => Promise<{ id: string }>) {
    try {
      const { id: pid } = await this.db.$transaction(run, { timeout: 60_000 });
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
