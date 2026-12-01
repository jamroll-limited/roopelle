import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { importOptionsSchema, productInputSchema, slugify, type ImportOptions } from '@roopelle/shared';
import { randomUUID } from 'node:crypto';
import { csv } from '../../common/csv.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { QueueService } from '../../infra/queue.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { adminProductInclude, ProductsService } from '../admin/products.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { MigrationImagesService } from './migration-images.service.js';
import { autoMap, categoryPaths, cleanPrice, group, imageUrls, parseFile, toRecord, validateRecords, type Issue, type Mapping, type Record_ } from './parse.js';

const BATCH = 50;
const LEASE_SECONDS = 60;
type Outcome = 'created' | 'updated' | 'skipped';
interface Counts { categories: number; brands: number; variationsCreated: number; variationsUpdated: number }
type Group = { parent: Record_; variations: Record_[] };
const SOURCE = 'woocommerce';
const text = (s: string) => s.replace(/\\r/g, '').replace(/\\n/g, '\n').replace(/\r/g, '');
/** Tags and spaces removed: "<p><br></p>" counts as empty. */
const hasText = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim().length > 0;
const yes = (s: string) => /^(1|yes|true|active|publish(ed)?|instock|in stock)$/i.test(s);

@Injectable()
export class ImportsService implements OnModuleInit {
  private readonly log = new Logger('Import');
  constructor(private readonly db: PrismaService, private readonly queue: QueueService, private readonly storage: StorageService, private readonly products: ProductsService, private readonly orders: OrdersService, private readonly aggregates: AggregateService, private readonly redis: RedisService, private readonly images: MigrationImagesService) {}

  onModuleInit() {
    // attemptsStarted > 1 means BullMQ redelivered the job after its worker died.
    this.queue.process<{ jobId: string; retry?: boolean }>('import', (d, job) => this.run(d.jobId, d.retry ?? false, job.attemptsStarted > 1), 1);
  }

  async upload(fileName: string, data: Buffer, userId: string) {
    let parsed;
    try { parsed = await parseFile(fileName, data); } catch (e) { throw new BadRequestException(`File could not be read: ${(e as Error).message}`); }
    const storageKey = `imports/${randomUUID()}.${/\.xlsx$/i.test(fileName) ? 'xlsx' : 'csv'}`;
    await this.storage.put(storageKey, data);
    const mapping = autoMap(parsed.headers);
    const job = await this.db.importJob.create({ data: { fileName: fileName.slice(0, 200), storageKey, mapping, totalRows: parsed.rows.length, createdById: userId, preview: { headers: parsed.headers, sample: parsed.rows.slice(0, 5) } } });
    return job;
  }
  private async records(job: { fileName: string; storageKey: string; mapping: unknown }) {
    const { rows } = await parseFile(job.storageKey, await this.storage.read(job.storageKey));
    return rows.map((r, i) => toRecord(r, i + 2, job.mapping as Mapping));
  }
  private async job(id: string) {
    const j = await this.db.importJob.findUnique({ where: { id } });
    if (!j) throw new NotFoundException('Import not found');
    return j;
  }

  /** Dry run: no catalogue writes. */
  async validate(id: string, mapping: Mapping | undefined, options: ImportOptions) {
    const job = await this.job(id);
    if (!['UPLOADED', 'VALIDATED'].includes(job.status)) throw new ConflictException('This import has already started');
    const m = mapping ?? (job.mapping as Mapping);
    const records = await this.records({ ...job, mapping: m });
    const issues = validateRecords(records);
    const badRows = new Set(issues.filter((i) => i.level === 'ERROR').map((i) => i.row));
    const { groups: all } = group(records);
    const groups = options.limit ? all.slice(0, options.limit) : all;
    const known = await this.known(groups);
    let create = 0, update = 0, skip = 0, invalid = 0;
    for (const g of groups) {
      if ([g.parent, ...g.variations].some((r) => badRows.has(r.row))) { invalid++; continue; }
      if (known(g)) { if (options.mode === 'create_only') skip++; else update++; } else if (options.mode === 'update_only') skip++; else create++;
    }
    const paths = new Set(records.flatMap((r) => categoryPaths(r.get('categories')).map((p) => p.map(slugify).join('/'))));
    const haveCats = new Set((await this.db.category.findMany({ select: { path: true } })).map((c) => c.path));
    const brands = new Map(records.filter((r) => r.get('brand')).map((r) => [slugify(r.get('brand').split(',')[0]), r.get('brand').split(',')[0].trim()]));
    const haveBrands = new Set((await this.db.brand.findMany({ select: { slug: true } })).map((b) => b.slug));
    const urls = records.flatMap(imageUrls); const n = (f: (r: Record_) => boolean) => records.filter(f).length;
    const analysis = {
      records: records.length, simple: n((r) => r.type === 'SIMPLE'), variable: n((r) => r.type === 'VARIABLE'), variations: n((r) => r.type === 'VARIATION'), published: n((r) => r.type !== 'VARIATION' && yes(r.get('published'))), drafts: n((r) => r.type !== 'VARIATION' && !!r.get('published') && !yes(r.get('published'))),
      images: urls.length, uniqueImages: new Set(urls).size, imageHosts: [...new Set(urls.map((u) => new URL(u).host))].slice(0, 10), withoutSku: n((r) => !r.sku), withoutImages: n((r) => r.type !== 'VARIATION' && !imageUrls(r).length), withoutPrice: n((r) => r.type !== 'VARIABLE' && !cleanPrice(r.get('regularPrice'))),
      onSale: n((r) => !!r.get('salePrice')), withAttributes: n((r) => r.attrs.length > 0), categories: paths.size, newCategories: [...paths].filter((c) => !haveCats.has(c)).length, brands: brands.size, newBrands: [...brands.keys()].filter((b) => !haveBrands.has(b)).length, duplicateIds: issues.filter((i) => i.field === 'id').length, warnings: issues.filter((i) => i.level === 'WARNING').length, errors: issues.filter((i) => i.level === 'ERROR').length,
    };
    const prev = job.preview as Prisma.JsonObject;
    const ordered = [...issues].sort((a, b) => Number(a.level === 'WARNING') - Number(b.level === 'WARNING'));
    const preview = { ...prev, plan: { create, update, skip, invalid }, analysis, newCategories: [...paths].filter((c) => !haveCats.has(c)).slice(0, 200), newBrands: [...brands].filter(([b]) => !haveBrands.has(b)).map(([, v]) => v).slice(0, 300), issueCount: issues.length, issues: ordered.slice(0, 200) } as unknown as Prisma.InputJsonValue;
    return this.db.importJob.update({ where: { id }, data: { mapping: m, options, preview, status: 'VALIDATED' } });
  }
  /** Which products of the file already exist: by source id first, then by SKU. */
  private async known(groups: Group[]) {
    const rows = groups.flatMap((g) => [g.parent, ...g.variations]);
    const ids = new Set((await this.db.productMigration.findMany({ where: { source: SOURCE, sourceVariationId: '', sourceProductId: { in: groups.map((g) => g.parent.id).filter(Boolean) }, product: { deletedAt: null } }, select: { sourceProductId: true } })).map((m) => m.sourceProductId));
    const skuList = rows.map((r) => r.sku).filter(Boolean);
    const skus = new Set([...(await this.db.productVariant.findMany({ where: { sku: { in: skuList, mode: 'insensitive' }, product: { deletedAt: null } }, select: { sku: true } })), ...(await this.db.product.findMany({ where: { sku: { in: skuList, mode: 'insensitive' }, deletedAt: null }, select: { sku: true } }))].map((v) => v.sku!.toLowerCase()));
    return (g: Group) => ids.has(g.parent.id) || [g.parent, ...g.variations].some((r) => r.sku && skus.has(r.sku.toLowerCase()));
  }
  /** Products of the file as they would be imported. Reads the file, never the catalogue tables of other products. */
  async previewProducts(id: string, q: { page: number; perPage: number; type?: string; q?: string }) {
    const { groups } = group(await this.records(await this.job(id)));
    const term = q.q?.toLowerCase();
    const list = groups.filter((g) => (!q.type || g.parent.type === q.type) && (!term || g.parent.get('name').toLowerCase().includes(term) || g.parent.id === term || g.parent.sku.toLowerCase().includes(term)));
    const page = list.slice((q.page - 1) * q.perPage, q.page * q.perPage); const known = await this.known(page);
    const row = (r: Record_) => ({ row: r.row, sourceId: r.id, sku: r.sku, name: r.get('name'), regularPrice: cleanPrice(r.get('regularPrice')), salePrice: cleanPrice(r.get('salePrice')), attributes: r.attrs.map((a) => `${a.name}: ${a.values.join(', ')}`) });
    return { total: list.length, page: q.page, perPage: q.perPage, totalPages: Math.ceil(list.length / q.perPage), items: page.map((g) => ({ ...row(g.parent), type: g.parent.type, published: yes(g.parent.get('published')), exists: known(g), categories: categoryPaths(g.parent.get('categories')).map((c) => c.join(' > ')), brand: g.parent.get('brand'), images: imageUrls(g.parent), variations: g.variations.map((v) => ({ ...row(v), images: imageUrls(v) })) })) };
  }

  async start(id: string) {
    const job = await this.job(id);
    const o = importOptionsSchema.parse(job.options);
    if (o.mode !== 'create_only' && !o.confirmOverwrite) throw new BadRequestException('Confirm that existing products may be overwritten');
    const r = await this.db.importJob.updateMany({ where: { id, status: 'VALIDATED' }, data: { status: 'QUEUED' } });
    if (!r.count) throw new ConflictException('Validate the import before starting it');
    await this.queue.add('import', { jobId: id }, { attempts: 5, backoff: { type: 'fixed', delay: 30_000 } });
    return this.job(id);
  }
  async retry(id: string) {
    const r = await this.db.importJob.updateMany({ where: { id, status: 'COMPLETED_WITH_ERRORS' }, data: { status: 'QUEUED' } });
    if (!r.count) throw new ConflictException('Only imports that finished with errors can be retried');
    await this.queue.add('import', { jobId: id, retry: true }, { attempts: 5, backoff: { type: 'fixed', delay: 30_000 } });
    return this.job(id);
  }
  async cancel(id: string) {
    const r = await this.db.importJob.updateMany({ where: { id, status: { in: ['UPLOADED', 'VALIDATED', 'QUEUED', 'PROCESSING'] } }, data: { status: 'CANCELLED', finishedAt: new Date(), imagesCancelled: true } });
    // Products are done, images still running: stop the images only.
    if (!r.count && (await this.images.stats(id)).pending) { await this.db.importJob.update({ where: { id }, data: { imagesCancelled: true } }); return this.job(id); }
    if (!r.count) throw new ConflictException('This import can no longer be cancelled');
    return this.job(id);
  }

  /**
   * `resume` continues a job whose worker died. Progress is committed per batch, so at most one batch is replayed, and
   * products it already created are recognised by SKU. Two workers cannot both resume: a Redis lease guards the run.
   */
  async run(id: string, retry: boolean, resume = false) {
    const lease = `import:lease:${id}`;
    if (!(await this.redis.client.set(lease, '1', 'EX', LEASE_SECONDS, 'NX'))) throw new Error('Import is still running in another worker');
    const beat = setInterval(() => void this.redis.client.expire(lease, LEASE_SECONDS).catch(() => undefined), (LEASE_SECONDS * 1000) / 3);
    try { await this.execute(id, retry, resume); } finally { clearInterval(beat); await this.redis.client.del(lease); }
  }
  private async execute(id: string, retry: boolean, resume: boolean) {
    const claimed = await this.db.importJob.updateMany({ where: { id, status: 'QUEUED' }, data: { status: 'PROCESSING', startedAt: new Date() } });
    const resuming = !claimed.count && resume && (await this.job(id)).status === 'PROCESSING';
    if (!claimed.count && !resuming) return;
    try {
      const job = await this.job(id);
      const o = importOptionsSchema.parse(job.options);
      const records = await this.records(job);
      const issues = validateRecords(records);
      let { groups } = group(records);
      if (o.limit) groups = groups.slice(0, o.limit);
      const total = groups.reduce((n, g) => n + 1 + g.variations.length, 0);
      if (o.limit && !retry) await this.db.importJob.update({ where: { id }, data: { totalRows: total } });
      const byRow = new Map(records.map((r) => [r.row, r]));
      const fail = (x: Issue) => { const r = byRow.get(x.row); return { jobId: id, rowNumber: x.row, sku: r?.sku || null, sourceId: r?.id || null, productName: r?.get('name') || null, field: x.field, category: 'VALIDATION', level: x.level, message: x.message }; };
      const rowsOf = (g: (typeof groups)[number]) => [g.parent, ...g.variations];
      if (resuming && !retry) {
        const inGroup = new Set(groups.flatMap((g) => rowsOf(g).map((r) => r.row)));
        let done = Math.max(0, job.processedRows - records.filter((r) => !inGroup.has(r.row)).length);
        while (done > 0 && groups.length) done -= rowsOf(groups.shift()!).length;
      } else if (resuming) {
        groups = []; // an interrupted retry is closed as "with errors" so staff can press Retry again
        await this.db.importError.updateMany({ where: { jobId: id, retriedAt: { not: null } }, data: { retriedAt: null } });
        await this.db.importJob.update({ where: { id }, data: { failedCount: Math.max(1, job.failedCount) } });
      } else if (retry) {
        const failed = new Set((await this.db.importError.findMany({ where: { jobId: id, retriedAt: null, level: 'ERROR', category: { not: 'IMAGE' } } })).map((e) => e.rowNumber));
        groups = groups.filter((g) => rowsOf(g).some((r) => failed.has(r.row)));
        // Records that belong to no product (a variation without its parent) cannot be retried: they stay reported.
        const tried = groups.flatMap((g) => rowsOf(g).map((r) => r.row)); const left = [...failed].filter((row) => !tried.includes(row)).length;
        await this.db.importError.updateMany({ where: { jobId: id, retriedAt: null, level: 'ERROR', category: { not: 'IMAGE' }, rowNumber: { in: tried } }, data: { retriedAt: new Date() } });
        await this.db.importJob.update({ where: { id }, data: { failedCount: left } });
      } else {
        const inGroup = new Set(groups.flatMap((g) => rowsOf(g).map((r) => r.row)));
        const warnings = issues.filter((i) => i.level === 'WARNING' && inGroup.has(i.row));
        if (warnings.length) await this.db.importError.createMany({ data: warnings.map(fail) });
        const orphans = o.limit ? [] : issues.filter((i) => i.level === 'ERROR' && !inGroup.has(i.row));
        if (orphans.length) {
          await this.db.importError.createMany({ data: orphans.map(fail) });
          const n = new Set(orphans.map((i) => i.row)).size;
          await this.db.importJob.update({ where: { id }, data: { failedCount: { increment: n }, processedRows: { increment: n } } });
        }
      }
      for (let i = 0; i < groups.length; i += BATCH) {
        if ((await this.job(id)).status === 'CANCELLED') break;
        const n = { created: 0, updated: 0, skipped: 0, failed: 0, rows: 0 }; const extra: Counts = { categories: 0, brands: 0, variationsCreated: 0, variationsUpdated: 0 };
        for (const g of groups.slice(i, i + BATCH)) {
          const rows = rowsOf(g);
          n.rows += rows.length;
          const bad = issues.filter((x) => x.level === 'ERROR' && rows.some((r) => r.row === x.row));
          if (bad.length) { n.failed++; await this.db.importError.createMany({ data: bad.map(fail) }); continue; }
          await this.redis.client.set(`import:current:${id}`, g.parent.get('name').slice(0, 200), 'EX', 120).catch(() => undefined);
          try { n[await this.importGroup(id, g, o, extra)]++; }
          catch (e) { n.failed++; await this.db.importError.create({ data: { jobId: id, rowNumber: g.parent.row, sku: g.parent.sku || null, sourceId: g.parent.id || null, productName: g.parent.get('name'), message: ((e as Error).message ?? 'Unknown error').slice(-500), raw: g.parent.raw } }); }
        }
        await this.db.importJob.update({ where: { id }, data: { createdCount: { increment: n.created }, updatedCount: { increment: n.updated }, skippedCount: { increment: n.skipped }, failedCount: { increment: n.failed }, categoriesCreated: { increment: extra.categories }, brandsCreated: { increment: extra.brands }, variationsCreated: { increment: extra.variationsCreated }, variationsUpdated: { increment: extra.variationsUpdated }, ...(retry ? {} : { processedRows: { increment: n.rows } }) } });
      }
      const done = await this.job(id);
      await this.db.importJob.updateMany({ where: { id, status: 'PROCESSING' }, data: { status: done.failedCount ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED', finishedAt: new Date() } });
    } catch (e) {
      this.log.error((e as Error).stack);
      await this.db.importJob.update({ where: { id }, data: { status: 'FAILED', finishedAt: new Date() } });
      await this.db.importError.create({ data: { jobId: id, rowNumber: 0, message: (e as Error).message.slice(0, 500) } });
    } finally {
      await this.redis.client.del(`import:current:${id}`).catch(() => undefined);
      await this.products.changed();
    }
  }

  /** One product = one transaction. A bad product never rolls back its neighbours. */
  private async importGroup(jobId: string, g: Group, o: ImportOptions, total: Counts): Promise<Outcome> {
    const p = g.parent; const rows = p.type === 'VARIABLE' ? g.variations : [p];
    const r = await this.db.$transaction(async (tx) => {
      const n: Counts = { categories: 0, brands: 0, variationsCreated: 0, variationsUpdated: 0 };
      // 1. The source id. 2. The SKU, where the file has one. SKUs are never invented.
      const maps = p.id ? await tx.productMigration.findMany({ where: { source: SOURCE, sourceProductId: p.id, product: { deletedAt: null } } }) : [];
      const skus = [p.sku, ...g.variations.map((v) => v.sku)].filter(Boolean);
      const mapped = maps.find((m) => !m.sourceVariationId);
      const found = mapped ? await tx.product.findUnique({ where: { id: mapped.productId }, include: adminProductInclude })
        : skus.length ? await tx.product.findFirst({ where: { deletedAt: null, OR: [...(p.sku ? [{ sku: { equals: p.sku, mode: 'insensitive' as const } }] : []), { variants: { some: { sku: { in: skus, mode: 'insensitive' } } } }] }, include: adminProductInclude }) : null;
      if (found && o.mode === 'create_only') return null;
      if (!found && o.mode === 'update_only') return null;
      const can = (f: NonNullable<ImportOptions['updateFields']>[number]) => !o.updateFields?.length || o.updateFields.includes(f);
      /** Name and price are always needed to create a product. */
      const must = (f: 'name' | 'prices') => !found || can(f);
      const or = <T>(allowed: boolean, value: string, map: (v: string) => T, old: T): T => (allowed && value ? map(value) : old);

      let brandId = found?.brandId ?? null;
      if (can('brand') && p.get('brand')) brandId = await this.brand(tx, p.get('brand').split(',')[0].trim(), o, n);
      let categoryIds = found?.categories.map((c) => c.categoryId) ?? [];
      if (can('categories') && p.get('categories')) categoryIds = await this.categories(tx, p.get('categories'), o, n);

      const varAttrNames = new Set(g.variations.flatMap((v) => v.attrs.map((a) => a.name.toLowerCase())));
      const specs: Record<string, string[]> = {};
      if (!can('attributes')) { for (const a of found?.attributes ?? []) if (!a.usedForVariation) (specs[a.attribute.slug] ??= []).push(a.value.slug); }
      else for (const a of p.attrs) if (!varAttrNames.has(a.name.toLowerCase())) specs[slugify(a.name)] = await this.attribute(tx, a.name, a.values, o);

      const taken = new Set<string>(); const variants: Record<string, unknown>[] = []; const fresh: boolean[] = []; let forSale = false;
      for (const r of rows) {
        const attributes: Record<string, string> = {};
        // Variation attributes are what make it a variation, so they are kept even when "attributes" is not selected.
        if (p.type === 'VARIABLE') for (const a of r.attrs) attributes[slugify(a.name)] = (await this.attribute(tx, a.name, a.values.slice(0, 1), { ...o, createAttributes: o.createAttributes || !found }))[0];
        const combo = JSON.stringify(Object.entries(attributes).sort());
        const free = (found?.variants ?? []).filter((v) => !taken.has(v.id));
        const old = free.find((v) => maps.some((m) => m.variantId === v.id && m.sourceVariationId === (p.type === 'VARIABLE' ? r.id : '') && (p.type !== 'VARIABLE' || r.id)))
          ?? (r.sku ? free.find((v) => v.sku?.toLowerCase() === r.sku.toLowerCase()) : undefined)
          ?? (p.type === 'VARIABLE' ? free.find((v) => v.attributes.length > 0 && JSON.stringify(v.attributes.map((a): [string, string] => [a.attribute.slug, a.value.slug]).sort()) === combo) : free.find((v) => v.isActive) ?? free[0]);
        if (old) taken.add(old.id);
        fresh.push(!old);
        const sale = cleanPrice(r.get('salePrice')); const reg = cleanPrice(r.get('regularPrice'));
        const tracked = can('stock') && /^\d+$/.test(r.get('stock'));
        const regularPrice = or(must('prices'), reg, (v) => v, old?.regularPrice.toFixed(2) ?? '0');
        // Without a price, or private in the source, it must not be sold. Drafts inherit that from their product.
        const isActive = old ? old.isActive : Number(regularPrice) > 0 && r.get('published') !== '0';
        if (isActive) forSale = true;
        variants.push({
          id: old?.id, sku: old ? (old.sku ?? (r.sku || null)) : r.sku || null, name: p.type === 'VARIABLE' ? r.attrs.map((a) => a.values[0]).join(' / ') : undefined, regularPrice, isActive,
          // Within "prices" the file is authoritative: an empty sale price ends the sale.
          salePrice: must('prices') ? sale || null : (old?.salePrice?.toFixed(2) ?? null), saleStartsAt: must('prices') ? null : old?.saleStartsAt, saleEndsAt: must('prices') ? null : old?.saleEndsAt, ...(old?.costPrice ? { costPrice: old.costPrice.toFixed(2) } : {}),
          stockQuantity: tracked ? Math.min(Number(r.get('stock')), 1_000_000) : 0,
          trackInventory: old && !can('stock') ? (old.inventory?.trackInventory ?? true) : old && !r.get('stock') ? (old.inventory?.trackInventory ?? true) : tracked || !yes(r.get('stockStatus')),
          allowBackorder: old?.inventory?.allowBackorder ?? false, lowStockThreshold: old?.inventory?.lowStockThreshold,
          weightGrams: r.get('weightGrams') ? Math.round(Number(r.get('weightGrams'))) || null : r.get('weightKg') ? Math.round(Number(r.get('weightKg')) * 1000) || null : old?.weightGrams, imageId: old?.imageId, attributes,
        });
      }
      // Variations staff added here that the file does not know are kept as they are.
      if (p.type === 'VARIABLE') for (const v of found?.variants ?? []) if (!taken.has(v.id) && v.isActive && v.attributes.length) variants.push({ id: v.id, sku: v.sku, name: v.name ?? undefined, regularPrice: v.regularPrice.toFixed(2), salePrice: v.salePrice?.toFixed(2) ?? null, saleStartsAt: v.saleStartsAt, saleEndsAt: v.saleEndsAt, trackInventory: v.inventory?.trackInventory ?? true, allowBackorder: v.inventory?.allowBackorder ?? false, lowStockThreshold: v.inventory?.lowStockThreshold, weightGrams: v.weightGrams, imageId: v.imageId, isActive: true, attributes: Object.fromEntries(v.attributes.map((a) => [a.attribute.slug, a.value.slug])) });

      const mm = (f: 'length' | 'width' | 'height', old?: number | null) => (p.get(f) ? Math.round(Number(p.get(f)) * 10) || null : old);
      const fileStatus = yes(p.get('published')) ? ('ACTIVE' as const) : ('DRAFT' as const);
      const wanted = found ? (can('status') && p.get('published') ? fileStatus : found.status) : o.defaultStatus === 'FILE' ? fileStatus : o.defaultStatus;
      const description = hasText(p.get('description')) ? p.get('description') : p.get('extraDescription'); const short = hasText(p.get('shortDescription')) ? p.get('shortDescription') : '';
      const input = productInputSchema.parse({
        name: or(must('name'), p.get('name'), (v) => v, found?.name ?? ''), slug: found?.slug ?? (p.get('slug') ? await this.products.uniqueSlug(tx, p.get('slug')) : undefined), sku: p.sku || found?.sku || null, type: p.type,
        status: !forSale && wanted === 'ACTIVE' && !found ? 'DRAFT' : wanted,
        description: or(can('description'), description, text, found?.description ?? ''), shortDescription: or(can('shortDescription'), short, text, found?.shortDescription ?? ''),
        brandId, categoryIds, primaryCategoryId: can('categories') ? (categoryIds[0] ?? null) : (found?.categories.find((c) => c.isPrimary)?.categoryId ?? null), tags: can('categories') && p.get('tags') ? p.get('tags').split(',').map((s) => s.trim().slice(0, 60)).filter(Boolean) : (found?.tags.map((t) => t.tag.name) ?? []),
        isFeatured: p.get('featured') ? yes(p.get('featured')) : (found?.isFeatured ?? false), isNew: found?.isNew ?? false,
        seoTitle: or(can('seo'), p.get('seoTitle'), (v) => v.slice(0, 200), found?.seoTitle ?? null as never), seoDescription: or(can('seo'), p.get('seoDescription'), (v) => v.slice(0, 400), found?.seoDescription ?? null as never),
        lengthMm: mm('length', found?.lengthMm), widthMm: mm('width', found?.widthMm), heightMm: mm('height', found?.heightMm), specs, variants, imageIds: found?.images.map((i) => i.id) ?? [],
      });
      const id = await this.products.save(input, found?.id ?? null, null, tx);
      // save() numbers variants in the order given, so the first rows are the ones from the file.
      const saved = await tx.productVariant.findMany({ where: { productId: id, position: { lt: rows.length }, ...(found ? { OR: [{ id: { in: [...taken] } }, { id: { notIn: found.variants.map((v) => v.id) } }] } : {}) }, orderBy: { position: 'asc' }, include: { inventory: true } });
      if (saved.length !== rows.length) throw new Error('The saved variations do not match the file');
      for (const [i, r] of rows.entries()) {
        const v = saved[i];
        if (found && can('stock') && !fresh[i] && /^\d+$/.test(r.get('stock')) && v.inventory && v.inventory.quantity !== Number(r.get('stock'))) await this.orders.moveStock(tx, v.id, Number(r.get('stock')) - v.inventory.quantity, 'IMPORT', undefined, undefined, `Import ${jobId}`);
        if (p.type === 'VARIABLE') { if (fresh[i]) n.variationsCreated++; else n.variationsUpdated++; }
      }
      if (found) await this.aggregates.refreshProduct(id, tx);
      const map = (sourceVariationId: string, sku: string, variantId: string | null) => tx.productMigration.upsert({ where: { source_sourceProductId_sourceVariationId: { source: SOURCE, sourceProductId: p.id, sourceVariationId } }, create: { source: SOURCE, sourceProductId: p.id, sourceVariationId, sourceSku: sku || null, productId: id, variantId, jobId, lastJobId: jobId }, update: { sourceSku: sku || null, productId: id, variantId, lastJobId: jobId } });
      if (p.id) { await map('', p.sku, p.type === 'VARIABLE' ? null : saved[0].id); if (p.type === 'VARIABLE') for (const [i, r] of rows.entries()) if (r.id) await map(r.id, r.sku, saved[i].id); }
      return { id, n, outcome: (found ? 'updated' : 'created') as Outcome, variantIds: saved.map((v) => v.id) };
    }, { timeout: 30_000 });
    if (!r) return 'skipped';
    for (const k of Object.keys(total) as (keyof Counts)[]) total[k] += r.n[k];
    if (o.importImages && (!o.updateFields?.length || o.updateFields.includes('images'))) {
      const list = new Map<string, string[]>(imageUrls(p).map((u) => [u, []]));
      if (p.type === 'VARIABLE') for (const [i, v] of rows.entries()) for (const u of imageUrls(v).slice(0, 1)) list.set(u, [...(list.get(u) ?? []), r.variantIds[i]]);
      if (list.size) await this.images.plan(jobId, r.id, [...list].map(([url, variantIds]) => ({ url, variantIds })));
    }
    return r.outcome;
  }

  private async brand(tx: Tx, name: string, o: ImportOptions, n: Counts) {
    const slug = slugify(name);
    const b = await tx.brand.findUnique({ where: { slug } });
    if (b) return b.id;
    if (!o.createBrands) throw new Error(`Brand "${name}" does not exist`);
    n.brands++;
    return (await tx.brand.create({ data: { name, slug } })).id;
  }
  private async categories(tx: Tx, value: string, o: ImportOptions, n: Counts) {
    const ids: string[] = [];
    for (const names of categoryPaths(value)) {
      let parentId: string | null = null; let path = '';
      for (const [depth, name] of names.entries()) {
        const slug = slugify(name);
        path = path ? `${path}/${slug}` : slug;
        let c: { id: string } | null = await tx.category.findUnique({ where: { path }, select: { id: true } });
        if (!c) {
          if (!o.createCategories) throw new Error(`Category "${names.join(' > ')}" does not exist`);
          n.categories++;
          c = await tx.category.create({ data: { name, slug, path, depth, parentId }, select: { id: true } });
        }
        parentId = c.id;
      }
      if (parentId) ids.push(parentId);
    }
    return [...new Set(ids)];
  }
  private async attribute(tx: Tx, name: string, values: string[], o: ImportOptions) {
    const slug = slugify(name);
    let a = await tx.productAttribute.findUnique({ where: { slug } });
    if (!a) { if (!o.createAttributes) throw new Error(`Attribute "${name}" does not exist`); a = await tx.productAttribute.create({ data: { name, slug } }); }
    const out: string[] = [];
    for (const value of values) {
      const vs = slugify(value);
      const v = await tx.productAttributeValue.findUnique({ where: { attributeId_slug: { attributeId: a.id, slug: vs } } });
      if (!v) { if (!o.createAttributes) throw new Error(`Attribute value "${value}" does not exist`); await tx.productAttributeValue.create({ data: { attributeId: a.id, value, slug: vs } }); }
      out.push(vs);
    }
    return out;
  }

  /** Everything the dashboard shows about one import. */
  async detail(id: string) {
    const { storageKey: _s, ...job } = await this.job(id);
    const [images, current, warnings] = await Promise.all([this.images.stats(id), this.redis.client.get(`import:current:${id}`).catch(() => null), this.db.importError.count({ where: { jobId: id, level: 'WARNING', retriedAt: null } })]);
    return { ...job, images, current, warnings };
  }
  async errorsCsv(id: string) {
    const rows = await this.db.importError.findMany({ where: { jobId: id }, orderBy: [{ level: 'asc' }, { rowNumber: 'asc' }] });
    return csv(['Level', 'Category', 'Row', 'Source product ID', 'Product name', 'SKU', 'Field', 'Message', 'Image URL', 'Status', 'Retried at'], rows.map((e) => [e.level, e.category, e.rowNumber || '', e.sourceId, e.productName, e.sku, e.field, e.message, e.imageUrl, e.retriedAt ? 'Retried' : e.level === 'WARNING' ? 'Imported with a warning' : 'Not resolved', e.retriedAt?.toISOString()]));
  }
  /** Where every record of this import went. */
  async reportCsv(id: string) {
    const maps = await this.db.productMigration.findMany({ where: { OR: [{ jobId: id }, { lastJobId: id }] }, orderBy: [{ sourceProductId: 'asc' }, { sourceVariationId: 'asc' }], include: { product: { select: { name: true, slug: true, status: true } } } });
    const imgs = new Map((await this.db.migrationImage.groupBy({ by: ['productId', 'status'], where: { jobId: id }, _count: true })).map((g) => [`${g.productId}:${g.status}`, g._count]));
    return csv(['Source product ID', 'Source variation ID', 'SKU', 'Product name', 'Status', 'Destination product ID', 'Destination variation ID', 'Page', 'Images stored', 'Images failed', 'Migrated at'], maps.map((m) => [m.sourceProductId, m.sourceVariationId, m.sourceSku, m.product.name, m.product.status, m.productId, m.variantId, `/product/${m.product.slug}`, m.sourceVariationId ? '' : (imgs.get(`${m.productId}:STORED`) ?? 0), m.sourceVariationId ? '' : (imgs.get(`${m.productId}:FAILED`) ?? 0), m.updatedAt.toISOString()]));
  }
}
