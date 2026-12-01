import { BadRequestException, ConflictException, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import yauzl from 'yauzl';
import { config } from '../../config.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { QueueService } from '../../infra/queue.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { imageUrls, parseFile, toRecord, type Mapping } from './parse.js';
import { FetchError, fetchImage } from './safe-fetch.js';

const IMAGE = /\.(jpe?g|png|webp|avif)$/i;
const MAX_IMAGE = 10 * 1024 * 1024;
const ZIP = { entries: 10_000, total: 2 * 1024 ** 3, ratio: 200 };
const MIN_FREE = 250 * 1024 * 1024;
const REFUSALS = 15; // this many refusals in a row and the server is left alone
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** "https://x/wp-content/uploads/2026/06/a.webp" → "2026/06/a.webp" */
const pathKey = (url: string) => { const p = safeDecode(new URL(url).pathname); return (p.split('/uploads/')[1] ?? p.replace(/^\//, '')).toLowerCase(); };
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** Brings product images over: download or ZIP, check, store once, verify, attach in order. */
@Injectable()
export class MigrationImagesService implements OnModuleInit {
  private readonly log = new Logger('MigrationImages');
  constructor(private readonly db: PrismaService, private readonly queue: QueueService, private readonly storage: StorageService, private readonly redis: RedisService) {}
  onModuleInit() {
    this.queue.process<{ jobId: string; productId: string }>('import-images', (d) => this.product(d.jobId, d.productId), 3);
    this.queue.process<{ jobId: string; key: string }>('import-zip', (d) => this.zip(d.jobId, d.key), 1);
  }

  /** Records what to bring over, skipping images the product already has, and queues the product. */
  async plan(jobId: string, productId: string, images: { url: string; variantIds: string[] }[]) {
    const have = new Set((await this.db.productImage.findMany({ where: { productId, sourceUrl: { not: null } }, select: { sourceUrl: true } })).map((i) => i.sourceUrl));
    const todo = images.map((x, position) => ({ jobId, productId, sourceUrl: x.url, variantIds: x.variantIds, position })).filter((x) => !have.has(x.sourceUrl));
    if (!todo.length) return;
    await this.db.migrationImage.createMany({ data: todo, skipDuplicates: true });
    await this.enqueue(jobId, productId);
  }
  private enqueue(jobId: string, productId: string) { return this.queue.add('import-images', { jobId, productId }, { jobId: `img-${jobId}-${productId}-${randomUUID().slice(0, 8)}`, attempts: 2, backoff: { type: 'fixed', delay: 10_000 } }); }

  private async product(jobId: string, productId: string) {
    const rows = await this.db.migrationImage.findMany({ where: { jobId, productId, status: 'PENDING' }, orderBy: { position: 'asc' } });
    for (const r of rows) {
      const [job, p] = await Promise.all([this.db.importJob.findUnique({ where: { id: jobId }, select: { status: true, imagesCancelled: true } }), this.db.product.findFirst({ where: { id: productId, deletedAt: null }, select: { name: true } })]);
      if (!job || job.imagesCancelled || job.status === 'CANCELLED') { await this.db.migrationImage.updateMany({ where: { jobId, productId, status: 'PENDING' }, data: { status: 'CANCELLED' } }); return; }
      try {
        if (!p) throw new Error('The product was deleted');
        const a = await this.asset(r.sourceUrl);
        await this.db.$transaction(async (tx) => {
          const image = (await tx.productImage.findFirst({ where: { productId, sourceUrl: r.sourceUrl } })) ?? (await tx.productImage.create({ data: { productId, url: a.url, storageKey: a.storageKey, width: a.width, height: a.height, alt: p.name, position: r.position, sourceUrl: r.sourceUrl } }));
          if (r.variantIds.length) await tx.productVariant.updateMany({ where: { id: { in: r.variantIds }, productId }, data: { imageId: image.id } });
          await tx.migrationImage.update({ where: { id: r.id }, data: { status: 'STORED', error: null, downloaded: a.downloaded, attempts: { increment: a.attempts }, productImageId: image.id } });
        });
      } catch (e) {
        const message = ((e as Error).message || 'Unknown error').slice(0, 300);
        const first = (r.error === null);
        await this.db.migrationImage.update({ where: { id: r.id }, data: { status: 'FAILED', error: message, attempts: { increment: 1 } } });
        if (first) { const m = await this.db.productMigration.findFirst({ where: { productId, sourceVariationId: '' } }); await this.db.importError.create({ data: { jobId, rowNumber: 0, sku: m?.sourceSku, sourceId: m?.sourceProductId, productName: p?.name, field: 'images', category: 'IMAGE', imageUrl: r.sourceUrl, message } }); }
      }
    }
    await this.redis.invalidate('products');
  }

  private readonly active = new Map<string, Promise<unknown>>();
  /** Work on the same image never overlaps in this process; the second caller waits and then finds it stored. */
  private async alone<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.active.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    this.active.set(key, mine);
    try { return await mine; } finally { if (this.active.get(key) === mine) this.active.delete(key); }
  }
  /** The stored copy of a source image. Same URL or same bytes: stored once. */
  private asset(url: string) { return this.alone(`url:${url}`, () => this.fetchAsset(url)); }
  private async fetchAsset(url: string) {
    const known = await this.db.importedImage.findUnique({ where: { sourceUrl: url } });
    if (known) return { ...known, downloaded: false, attempts: 0 };
    const host = new URL(url).host; const key = `import:refused:${host}`;
    if (Number((await this.redis.client.get(key)) ?? 0) >= REFUSALS) throw new Error(`${host} is refusing downloads. Upload the images as a ZIP, or retry later.`);
    for (let attempt = 1; ; attempt++) {
      try {
        const data = await fetchImage(url, MAX_IMAGE);
        await this.redis.client.del(key);
        await wait(150); // gentle on the source server
        return { ...(await this.store(url, data)), downloaded: true, attempts: attempt };
      } catch (e) {
        if (e instanceof FetchError && e.refused) { await this.redis.client.incr(key); await this.redis.client.expire(key, 3600); }
        if (!(e instanceof FetchError) || !e.transient || attempt >= 3) throw e;
        await wait(2000 * attempt ** 2);
      }
    }
  }
  private store(url: string, data: Buffer) {
    const contentHash = createHash('sha256').update(data).digest('hex');
    return this.alone(`hash:${contentHash}`, () => this.storeOnce(url, data, contentHash));
  }
  private async storeOnce(url: string, data: Buffer, contentHash: string) {
    const same = await this.db.importedImage.findFirst({ where: { contentHash } });
    let f = same && { storageKey: same.storageKey, url: same.url, width: same.width, height: same.height, sizeBytes: same.sizeBytes };
    if (!f) {
      if (config.STORAGE_DRIVER === 'local') { const d = await statfs(config.UPLOAD_DIR).catch(() => null); if (d && d.bavail * d.bsize < MIN_FREE) throw new Error('Not enough free disk space to store more images'); }
      const s = await this.storage.putImage(data, 'products'); // checks the real file type, strips metadata, re-encodes
      if ((await this.storage.read(s.storageKey)).length !== s.sizeBytes) throw new Error('The stored image could not be verified');
      f = { storageKey: s.storageKey, url: s.url, width: s.width, height: s.height, sizeBytes: s.sizeBytes };
    }
    // Another worker process may have stored the same image meanwhile: the first record wins.
    await this.db.importedImage.createMany({ data: { sourceUrl: url, contentHash, ...f }, skipDuplicates: true });
    const kept = await this.db.importedImage.findUniqueOrThrow({ where: { sourceUrl: url } });
    if (kept.storageKey !== f.storageKey && !same) await this.storage.remove(f.storageKey);
    return kept;
  }

  async retry(jobId: string) {
    const rows = await this.db.migrationImage.findMany({ where: { jobId, status: { in: ['FAILED', 'CANCELLED'] } }, select: { productId: true, sourceUrl: true } });
    if (!rows.length) throw new ConflictException('There are no failed images to retry');
    await this.db.importJob.update({ where: { id: jobId }, data: { imagesCancelled: false } });
    for (const host of new Set(rows.map((r) => new URL(r.sourceUrl).host))) await this.redis.client.del(`import:refused:${host}`);
    await this.db.importError.updateMany({ where: { jobId, category: 'IMAGE', retriedAt: null }, data: { retriedAt: new Date() } });
    await this.db.migrationImage.updateMany({ where: { jobId, status: { in: ['FAILED', 'CANCELLED'] } }, data: { status: 'PENDING', error: null } });
    for (const productId of new Set(rows.map((r) => r.productId))) await this.enqueue(jobId, productId);
  }
  async stats(jobId: string) {
    const g = await this.db.migrationImage.groupBy({ by: ['status', 'downloaded'], where: { jobId }, _count: true });
    const n = (f: (x: (typeof g)[number]) => boolean) => g.filter(f).reduce((s, x) => s + x._count, 0);
    return { planned: n(() => true), pending: n((x) => x.status === 'PENDING'), stored: n((x) => x.status === 'STORED'), downloaded: n((x) => x.status === 'STORED' && x.downloaded), failed: n((x) => x.status === 'FAILED'), cancelled: n((x) => x.status === 'CANCELLED') };
  }

  /* ---------- image ZIP ---------- */
  async addZip(jobId: string, data: Buffer) {
    if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) throw new BadRequestException('This is not a ZIP file');
    const key = `imports/${randomUUID()}.zip`;
    await this.storage.put(key, data, 'application/zip');
    await this.db.importJob.update({ where: { id: jobId }, data: { zip: { status: 'QUEUED' } } });
    await this.queue.add('import-zip', { jobId, key }, { attempts: 1 });
  }
  private async zip(jobId: string, key: string) {
    const out = { status: 'DONE', files: 0, matched: 0, unmatched: 0, rejected: [] as string[] };
    const reject = (m: string) => { if (out.rejected.length < 50) out.rejected.push(m.replace(/\p{Cc}/gu, '?').slice(0, 200)); };
    try {
      const job = await this.db.importJob.findUniqueOrThrow({ where: { id: jobId } });
      const { rows } = await parseFile(job.storageKey, await this.storage.read(job.storageKey));
      const urls = [...new Set(rows.flatMap((r, i) => imageUrls(toRecord(r, i + 2, job.mapping as Mapping))))];
      const byPath = new Map(urls.map((u) => [pathKey(u), u])); const byName = new Map<string, string[]>();
      for (const u of urls) { const n = base(pathKey(u)); byName.set(n, [...(byName.get(n) ?? []), u]); }
      // A bare file name is only trusted when one URL has it.
      const match = (name: string) => { const p = name.toLowerCase(); for (const [k, u] of byPath) if (p === k || p.endsWith(`/${k}`)) return u; const c = byName.get(base(p)); return c?.length === 1 ? c[0] : undefined; };
      await readZip(await this.storage.read(key), async (name, data) => {
        out.files++;
        const url = match(name);
        if (!url) { out.unmatched++; return; }
        try { if (!(await this.db.importedImage.findUnique({ where: { sourceUrl: url } }))) await this.store(url, data); out.matched++; } catch (e) { reject(`${name}: ${(e as Error).message}`); }
      }, reject);
      // Images that failed to download and are now available.
      const ready = await this.db.migrationImage.findMany({ where: { jobId, status: { in: ['FAILED', 'CANCELLED'] }, sourceUrl: { in: (await this.db.importedImage.findMany({ where: { sourceUrl: { in: urls } }, select: { sourceUrl: true } })).map((x) => x.sourceUrl) } } });
      if (ready.length) {
        await this.db.migrationImage.updateMany({ where: { id: { in: ready.map((r) => r.id) } }, data: { status: 'PENDING', error: null } });
        await this.db.importError.updateMany({ where: { jobId, category: 'IMAGE', retriedAt: null, imageUrl: { in: ready.map((r) => r.sourceUrl) } }, data: { retriedAt: new Date() } });
        for (const p of new Set(ready.map((r) => r.productId))) await this.enqueue(jobId, p);
      }
    } catch (e) { this.log.error((e as Error).stack); out.status = 'FAILED'; reject((e as Error).message); }
    finally { await this.db.importJob.update({ where: { id: jobId }, data: { zip: out } }); await this.storage.remove(key); }
  }
}

/** Reads image entries only. Nothing is written by the names inside the archive, and sizes are enforced while inflating. */
export async function readZip(data: Buffer, onFile: (name: string, data: Buffer) => Promise<void>, onReject: (m: string) => void, limits = ZIP) {
  const zip = await new Promise<yauzl.ZipFile>((ok, no) => yauzl.fromBuffer(data, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (e, z) => (e ? no(e) : ok(z))));
  if (zip.entryCount > limits.entries) { zip.close(); throw new Error(`The ZIP has more than ${limits.entries} files`); }
  let total = 0;
  await new Promise<void>((ok, no) => {
    zip.on('error', no); zip.on('end', ok);
    zip.on('entry', (e: yauzl.Entry) => {
      const next = () => zip.readEntry();
      if (e.fileName.endsWith('/') || /(^|\/)(__MACOSX|\.)/.test(e.fileName)) return next();
      if (!IMAGE.test(e.fileName)) { onReject(`${e.fileName}: not a supported image`); return next(); }
      if (e.generalPurposeBitFlag & 1) { onReject(`${e.fileName}: encrypted`); return next(); }
      if (e.uncompressedSize > MAX_IMAGE) { onReject(`${e.fileName}: larger than 10 MB`); return next(); }
      total += e.uncompressedSize;
      if (total > limits.total || (e.compressedSize > 0 && e.uncompressedSize / e.compressedSize > limits.ratio)) { zip.close(); return no(new Error('The ZIP expands to too much data')); }
      zip.openReadStream(e, (err, stream) => {
        if (err) { onReject(`${e.fileName}: ${err.message}`); return next(); }
        const parts: Buffer[] = []; let size = 0;
        stream.on('data', (c: Buffer) => { size += c.length; if (size > MAX_IMAGE) stream.destroy(new Error('larger than 10 MB')); else parts.push(c); });
        stream.on('error', (x: Error) => { onReject(`${e.fileName}: ${x.message}`); next(); });
        stream.on('end', () => { onFile(e.fileName, Buffer.concat(parts)).then(next, no); });
      });
    });
    zip.readEntry();
  });
}
