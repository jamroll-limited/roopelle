import { BadRequestException, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { attributeInputSchema, brandInputSchema, categoryInputSchema, dayText, PERMISSIONS as P, productInputSchema, productPatchSchema, slugify, type ProductInput, type ProductPatch, variantPriceSchema, type VariantPriceInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { AuditService } from '../../common/audit.service.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { imageUpload } from '../content/content.controller.js';
import { InventoryExportService } from '../demand/inventory-export.service.js';
import { StockService } from '../stock/stock.service.js';
import { adminProductInclude, ProductsService } from './products.service.js';

export const pageQuery = z.object({ q: z.string().trim().max(120).optional(), page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25), status: z.string().max(30).optional() });
export type PageQuery = z.infer<typeof pageQuery>;
const productQuery = pageQuery.extend({ type: z.enum(['SIMPLE', 'VARIABLE']).optional().catch(undefined), brandId: z.string().max(64).optional(), categoryId: z.string().max(64).optional() });
const inventoryQuery = pageQuery.extend({
  brandId: z.string().max(64).optional(),
  categoryId: z.string().max(64).optional(),
  stock: z.enum(['all', 'in', 'low', 'out']).default('all').catch('all'),
  batch: z.enum(['all', 'active', 'purchased', 'expiring']).default('all').catch('all'),
  from: dayText.optional().catch(undefined),
  to: dayText.optional().catch(undefined),
  sort: z.enum(['brand_asc', 'brand_desc', 'name_asc', 'name_desc', 'stock_desc', 'stock_asc', 'expiry_asc', 'recent_purchase']).default('brand_asc').catch('brand_asc'),
});
const lookupQuery = z.object({ q: z.string().trim().max(120).optional(), ids: z.string().max(4000).transform((v) => v.split(',').filter(Boolean)).pipe(z.array(z.string()).max(100)).optional() });
const bulkSchema = z.object({ ids: z.array(z.string()).min(1).max(200), action: z.enum(['activate', 'draft', 'archive', 'feature', 'unfeature']) });
const productStatus = z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED']);

@Controller('admin')
export class AdminCatalogController {
  constructor(private readonly db: PrismaService, private readonly products: ProductsService, private readonly audit: AuditService, private readonly storage: StorageService, private readonly aggregates: AggregateService, private readonly stock: StockService, private readonly redis: RedisService, private readonly exports: InventoryExportService) {}

  private hideCost<T extends { variants: { costPrice: unknown }[] }>(p: T, req: AppRequest): T {
    if (!req.user!.permissions.includes(P.PRODUCT_COST)) p.variants.forEach((v) => { v.costPrice = null; });
    return p;
  }
  private guardCost(b: ProductInput, req: AppRequest) {
    if (!req.user!.permissions.includes(P.PRODUCT_COST)) b.variants.forEach((v) => { delete v.costPrice; });
    return b;
  }

  @RequirePermission(P.PRODUCT_VIEW) @Get('products')
  async list(@ZQuery(productQuery) q: z.infer<typeof productQuery>, @Req() req: AppRequest) {
    // A category filter includes its subcategories.
    const cat = q.categoryId ? await this.db.category.findUnique({ where: { id: q.categoryId }, select: { path: true } }) : null;
    const st = productStatus.safeParse(q.status);
    const where: Prisma.ProductWhereInput = { deletedAt: null, ...(st.success ? { status: st.data } : {}), ...(q.type ? { type: q.type } : {}), ...(q.brandId ? { brandId: q.brandId } : {}), ...(q.categoryId ? { categories: { some: { category: cat ? { OR: [{ path: cat.path }, { path: { startsWith: `${cat.path}/` } }] } : { id: q.categoryId } } } } : {}), ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { variants: { some: { sku: { contains: q.q, mode: 'insensitive' } } } }] } : {}) };
    const [total, items] = await Promise.all([this.db.product.count({ where }), this.db.product.findMany({ where, orderBy: { updatedAt: 'desc' }, skip: (q.page - 1) * q.perPage, take: q.perPage, include: { brand: { select: { name: true } }, categories: { select: { categoryId: true, isPrimary: true, category: { select: { name: true } } } }, images: { take: 1, orderBy: { position: 'asc' } }, variants: { where: { isActive: true }, include: { inventory: true } } } })]);
    return { items: items.map((i) => ({ ...this.hideCost(i, req), categoryNames: i.categories.map((c) => c.category.name), variationCount: i.variants.length })), total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }
  /** Short rows for product pickers: search by name or SKU, or resolve saved ids. */
  @RequirePermission(P.PRODUCT_VIEW) @Get('products/lookup')
  async lookup(@ZQuery(lookupQuery) { q, ids }: z.infer<typeof lookupQuery>) {
    const rows = await this.db.product.findMany({
      where: { deletedAt: null, ...(ids ? { id: { in: ids } } : q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { variants: { some: { sku: { contains: q, mode: 'insensitive' } } } }] } : {}) },
      orderBy: [{ name: 'asc' }, { id: 'asc' }], take: ids ? 100 : 20, select: { id: true, name: true, sku: true, status: true, variants: { take: 1, select: { sku: true } } },
    });
    return rows.map(({ variants, ...p }) => ({ ...p, sku: p.sku ?? variants[0]?.sku ?? null }));
  }
  @RequirePermission(P.PRODUCT_VIEW) @Get('products/:id')
  async get(@Param('id') id: string, @Req() req: AppRequest) {
    const p = await this.db.product.findFirst({ where: { id, deletedAt: null }, include: adminProductInclude });
    if (!p) throw new NotFoundException();
    return this.hideCost(p, req);
  }
  @RequirePermission(P.PRODUCT_EDIT) @Post('products')
  async create(@ZBody(productInputSchema) b: ProductInput, @Req() req: AppRequest) {
    const p = await this.products.saveAndPublish(this.guardCost(b, req), null, req.user!.id);
    await this.audit.log(req.user!.id, 'product.create', 'Product', p.id, undefined, { name: p.name, sku: p.sku }, req.ip);
    return this.hideCost(p, req);
  }
  @RequirePermission(P.PRODUCT_EDIT) @Put('products/:id')
  async update(@Param('id') id: string, @ZBody(productInputSchema) b: ProductInput, @Req() req: AppRequest) {
    const before = await this.db.product.findUnique({ where: { id }, include: { variants: true } });
    const p = await this.products.saveAndPublish(this.guardCost(b, req), id, req.user!.id);
    await this.audit.log(req.user!.id, 'product.update', 'Product', id, before, p, req.ip);
    return this.hideCost(p, req);
  }
  /** Changes only the fields sent; everything else keeps its saved value. Used by the storefront's on-page editor. */
  @RequirePermission(P.PRODUCT_EDIT) @Patch('products/:id')
  async patch(@Param('id') id: string, @ZBody(productPatchSchema) b: ProductPatch, @Req() req: AppRequest) {
    const before = await this.db.product.findUnique({ where: { id }, include: { variants: true } });
    const p = await this.products.patchAndPublish(id, b, req.user!.id);
    await this.audit.log(req.user!.id, 'product.update', 'Product', id, before, p, req.ip);
    return this.hideCost(p, req);
  }
  @RequirePermission(P.PRODUCT_DELETE) @HttpCode(204) @Delete('products/:id')
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    const r = await this.db.product.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date(), status: 'ARCHIVED' } });
    if (!r.count) throw new NotFoundException();
    await this.audit.log(req.user!.id, 'product.delete', 'Product', id, undefined, undefined, req.ip);
    await this.products.changed();
  }
  @RequirePermission(P.PRODUCT_EDIT) @HttpCode(200) @Post('products/bulk')
  async bulk(@ZBody(bulkSchema) b: z.infer<typeof bulkSchema>, @Req() req: AppRequest) {
    const data = { activate: { status: 'ACTIVE' as const }, draft: { status: 'DRAFT' as const }, archive: { status: 'ARCHIVED' as const }, feature: { isFeatured: true }, unfeature: { isFeatured: false } }[b.action];
    if (b.action === 'activate') await this.db.product.updateMany({ where: { id: { in: b.ids }, publishedAt: null }, data: { publishedAt: new Date() } });
    const r = await this.db.product.updateMany({ where: { id: { in: b.ids }, deletedAt: null }, data });
    await this.audit.log(req.user!.id, `product.bulk.${b.action}`, 'Product', null, undefined, b.ids, req.ip);
    await this.products.changed();
    return { updated: r.count };
  }
  @RequirePermission(P.PRODUCT_EDIT) @Post('products/:id/images') @UseInterceptors(imageUpload())
  async image(@Param('id') id: string, @UploadedFile() f?: Express.Multer.File) {
    if (!f) throw new BadRequestException('No image uploaded');
    const p = await this.db.product.findFirst({ where: { id, deletedAt: null }, include: { _count: { select: { images: true } } } });
    if (!p) throw new NotFoundException();
    const s = await this.storage.putImage(f.buffer, 'products');
    const img = await this.db.productImage.create({ data: { productId: id, url: s.url, storageKey: s.storageKey, width: s.width, height: s.height, alt: p.name, position: p._count.images } });
    await this.redis.invalidate('products');
    return img;
  }
  @RequirePermission(P.PRODUCT_EDIT) @HttpCode(204) @Delete('products/:id/images/:imageId')
  async removeImage(@Param('id') id: string, @Param('imageId') imageId: string) {
    const r = await this.db.productImage.deleteMany({ where: { id: imageId, productId: id } });
    if (!r.count) throw new NotFoundException();
    await this.redis.invalidate('products'); // file is kept: past order items may show it
  }

  /* ---------- inventory ---------- */
  @RequirePermission(P.PRODUCT_VIEW) @Get('inventory')
  inventory(@ZQuery(inventoryQuery) q: z.infer<typeof inventoryQuery>, @Req() req: AppRequest) {
    return this.stock.inventory(q, req.user!.permissions.includes(P.PRODUCT_COST));
  }
  @RequirePermission(P.PRODUCT_VIEW) @Get('inventory/export.csv')
  async inventoryCsv(@ZQuery(inventoryQuery) q: z.infer<typeof inventoryQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const body = await this.exports.csv(q, req.user!.permissions.includes(P.PRODUCT_COST));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="inventory.csv"', 'Cache-Control': 'no-store' }).send(body);
  }
  @RequirePermission(P.PRODUCT_VIEW) @Get('inventory/export.xlsx')
  async inventoryXlsx(@ZQuery(inventoryQuery) q: z.infer<typeof inventoryQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const may = req.user!.permissions;
    const body = await this.exports.xlsx(q, { cost: may.includes(P.PRODUCT_COST), customers: may.includes(P.CUSTOMER_VIEW), requests: may.includes(P.REQUEST_MANAGE) });
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="inventory.xlsx"', 'Cache-Control': 'no-store' }).send(body);
  }
  @RequirePermission(P.PRODUCT_EDIT) @Put('inventory/:variantId/price')
  async setPrice(@Param('variantId') variantId: string, @ZBody(variantPriceSchema) b: VariantPriceInput, @Req() req: AppRequest) {
    const { before, after } = await this.products.setPrice(variantId, b);
    await this.audit.log(req.user!.id, 'product.price', 'ProductVariant', variantId, before, after, req.ip);
    return { variantId, regularPrice: after.regularPrice.toFixed(2), salePrice: after.salePrice?.toFixed(2) ?? null };
  }
  @RequirePermission(P.PRODUCT_VIEW) @Get('inventory/low-stock')
  lowStock() { return this.stock.lowStock(1000); }
  @RequirePermission(P.PRODUCT_VIEW) @Get('inventory/:variantId/stock-card')
  stockCard(@Param('variantId') variantId: string, @Req() req: AppRequest) { return this.stock.card(variantId, req.user!.permissions.includes(P.PRODUCT_COST)); }

  /* ---------- taxonomy ---------- */
  @RequirePermission(P.PRODUCT_VIEW) @Get('categories') categories() { return this.db.category.findMany({ orderBy: [{ path: 'asc' }] }); }
  @RequirePermission(P.CATALOG_EDIT) @Post('categories') createCategory(@ZBody(categoryInputSchema) b: z.infer<typeof categoryInputSchema>, @Req() req: AppRequest) { return this.saveCategory(null, b, req); }
  @RequirePermission(P.CATALOG_EDIT) @Put('categories/:id') updateCategory(@Param('id') id: string, @ZBody(categoryInputSchema) b: z.infer<typeof categoryInputSchema>, @Req() req: AppRequest) { return this.saveCategory(id, b, req); }
  private async saveCategory(id: string | null, b: z.infer<typeof categoryInputSchema>, req: AppRequest) {
    try {
      const saved = await this.db.$transaction(async (tx) => {
        const existing = id ? await tx.category.findUnique({ where: { id } }) : null;
        if (id && !existing) throw new NotFoundException();
        const parent = b.parentId ? await tx.category.findUnique({ where: { id: b.parentId } }) : null;
        if (b.parentId && !parent) throw new BadRequestException('Parent category does not exist');
        if (existing && parent && (parent.id === existing.id || parent.path.startsWith(`${existing.path}/`))) throw new BadRequestException('A category cannot be moved inside itself');
        const slug = b.slug ?? slugify(b.name);
        const path = parent ? `${parent.path}/${slug}` : slug;
        const data = { ...b, parentId: b.parentId ?? null, slug, path, depth: parent ? parent.depth + 1 : 0 };
        const c = existing ? await tx.category.update({ where: { id: existing.id }, data }) : await tx.category.create({ data });
        if (existing && existing.path !== path) {
          const kids = await tx.category.findMany({ where: { path: { startsWith: `${existing.path}/` } } });
          for (const k of kids) { const np = path + k.path.slice(existing.path.length); await tx.category.update({ where: { id: k.id }, data: { path: np, depth: np.split('/').length - 1 } }); }
        }
        return c;
      });
      await this.audit.log(req.user!.id, id ? 'category.update' : 'category.create', 'Category', saved.id, undefined, saved, req.ip);
      await this.products.changed();
      return saved;
    } catch (e) { throw dup(e); }
  }
  @RequirePermission(P.CATALOG_EDIT) @HttpCode(204) @Delete('categories/:id')
  async deleteCategory(@Param('id') id: string, @Req() req: AppRequest) {
    if (await this.db.category.count({ where: { parentId: id } })) throw new ConflictException('Move or delete the subcategories first');
    const r = await this.db.category.deleteMany({ where: { id } });
    if (!r.count) throw new NotFoundException();
    await this.audit.log(req.user!.id, 'category.delete', 'Category', id, undefined, undefined, req.ip);
    await this.products.changed();
  }
  @RequirePermission(P.PRODUCT_VIEW) @Get('brands') async brands(@Req() req: AppRequest) {
    const value = req.user!.permissions.includes(P.PRODUCT_COST) ? await this.stock.valueByBrand() : null;
    return (await this.db.brand.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { products: { where: { deletedAt: null } } } } } })).map(({ _count, ...b }) => ({ ...b, productCount: _count.products, stockValue: value ? (value.get(b.id) ?? '0.00') : null }));
  }
  @RequirePermission(P.CATALOG_EDIT) @Post('brands') createBrand(@ZBody(brandInputSchema) b: z.infer<typeof brandInputSchema>, @Req() req: AppRequest) { return this.saveBrand(null, b, req); }
  @RequirePermission(P.CATALOG_EDIT) @Put('brands/:id') updateBrand(@Param('id') id: string, @ZBody(brandInputSchema) b: z.infer<typeof brandInputSchema>, @Req() req: AppRequest) { return this.saveBrand(id, b, req); }
  private async saveBrand(id: string | null, b: z.infer<typeof brandInputSchema>, req: AppRequest) {
    try {
      const data = { ...b, slug: b.slug ?? slugify(b.name) };
      const saved = id ? await this.db.brand.update({ where: { id }, data }) : await this.db.brand.create({ data });
      await this.audit.log(req.user!.id, id ? 'brand.update' : 'brand.create', 'Brand', saved.id, undefined, saved, req.ip);
      await this.products.changed();
      return saved;
    } catch (e) { throw dup(e); }
  }
  @RequirePermission(P.CATALOG_EDIT) @HttpCode(204) @Delete('brands/:id')
  async deleteBrand(@Param('id') id: string, @Req() req: AppRequest) {
    const n = await this.db.product.count({ where: { brandId: id, deletedAt: null } });
    if (n) throw new ConflictException(`This brand has ${n} product${n === 1 ? '' : 's'}, so it cannot be deleted. Deactivate it instead to hide it from the store.`);
    await this.db.brand.deleteMany({ where: { id } });
    await this.audit.log(req.user!.id, 'brand.delete', 'Brand', id, undefined, undefined, req.ip);
    await this.redis.invalidate('taxonomy');
  }
  @RequirePermission(P.PRODUCT_VIEW) @Get('attributes') attributes() { return this.db.productAttribute.findMany({ orderBy: { sortOrder: 'asc' }, include: { values: { orderBy: { sortOrder: 'asc' } } } }); }
  @RequirePermission(P.CATALOG_EDIT) @Post('attributes') async createAttribute(@ZBody(attributeInputSchema) b: z.infer<typeof attributeInputSchema>) {
    try {
      return await this.db.productAttribute.create({ data: { name: b.name, slug: b.slug ?? slugify(b.name), type: b.type, isFilterable: b.isFilterable, sortOrder: b.sortOrder, values: { create: b.values.map((v, i) => ({ value: v.value, slug: v.slug ?? slugify(v.value), colorHex: v.colorHex, sortOrder: i })) } }, include: { values: true } });
    } catch (e) { throw dup(e); }
  }
  /** Adds and renames values. Values in use are never removed implicitly. */
  @RequirePermission(P.CATALOG_EDIT) @Put('attributes/:id') async updateAttribute(@Param('id') id: string, @ZBody(attributeInputSchema) b: z.infer<typeof attributeInputSchema>) {
    try {
      await this.db.$transaction(async (tx) => {
        await tx.productAttribute.update({ where: { id }, data: { name: b.name, type: b.type, isFilterable: b.isFilterable, sortOrder: b.sortOrder } });
        for (const [i, v] of b.values.entries()) {
          // An id means rename in place: the slug stays, so products and filter links keep working.
          if (v.id) { const r = await tx.productAttributeValue.updateMany({ where: { id: v.id, attributeId: id }, data: { value: v.value, colorHex: v.colorHex, sortOrder: i } }); if (!r.count) throw new BadRequestException('Unknown attribute value'); continue; }
          const slug = v.slug ?? slugify(v.value);
          await tx.productAttributeValue.upsert({ where: { attributeId_slug: { attributeId: id, slug } }, create: { attributeId: id, value: v.value, slug, colorHex: v.colorHex, sortOrder: i }, update: { value: v.value, colorHex: v.colorHex, sortOrder: i } });
        }
      });
      await this.redis.invalidate('products');
      return this.db.productAttribute.findUnique({ where: { id }, include: { values: true } });
    } catch (e) { throw dup(e); }
  }
}
export function dup(e: unknown) {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2002') return new ConflictException('That name, slug or code is already in use');
    if (e.code === 'P2025') return new NotFoundException();
    if (e.code === 'P2003') return new BadRequestException('A referenced record does not exist');
  }
  return e;
}
