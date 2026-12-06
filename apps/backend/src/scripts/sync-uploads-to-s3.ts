/**
 * Uploads all files from local UPLOAD_DIR (preserving relative keys such as `public/products/...`)
 * into the configured S3 / Cloudflare R2 bucket, skipping keys that already exist.
 *
 * Run from apps/backend:
 *   pnpm exec tsx --env-file=.env src/scripts/sync-uploads-to-s3.ts
 */
import { ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';

const MIME: Record<string, string> = {
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.avif': 'image/avif',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
};

async function walk(dir: string, root: string, out: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, root, out);
    else if (e.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return out;
}

async function listExisting(s3: S3Client, bucket: string, prefix: string): Promise<Set<string>> {
  const keys = new Set<string>();
  let ContinuationToken: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix || undefined, ContinuationToken }));
    for (const obj of res.Contents ?? []) {
      if (obj.Key) keys.add(obj.Key);
    }
    ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return keys;
}

async function main() {
  if (config.STORAGE_DRIVER !== 's3' || !config.S3_BUCKET) {
    throw new Error('Set STORAGE_DRIVER=s3 and S3_* variables in apps/backend/.env before syncing');
  }

  const root = path.resolve(config.UPLOAD_DIR);
  const prefix = config.S3_PREFIX ?? '';
  const files = await walk(root, root);
  console.log(`Found ${files.length} local files in ${root}`);

  const s3 = new S3Client({
    region: config.S3_REGION,
    endpoint: config.S3_ENDPOINT,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    ...(config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY
      ? { credentials: { accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY } }
      : {}),
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  const existing = await listExisting(s3, config.S3_BUCKET, prefix);
  console.log(`Bucket "${config.S3_BUCKET}" already has ${existing.size} object(s)`);

  const missing = files.filter((rel) => !existing.has(`${prefix}${rel}`));
  const skipped = files.length - missing.length;
  console.log(`Uploading ${missing.length} file(s) (${skipped} skipped)...`);

  let uploaded = 0;
  let failed = 0;
  const concurrency = 12;
  let cursor = 0;

  async function worker() {
    while (cursor < missing.length) {
      const idx = cursor++;
      const rel = missing[idx];
      const key = `${prefix}${rel}`;
      const ext = path.extname(rel).toLowerCase();
      try {
        const body = await readFile(path.join(root, rel));
        await s3.send(
          new PutObjectCommand({
            Bucket: config.S3_BUCKET,
            Key: key,
            Body: body,
            ContentType: MIME[ext] ?? 'application/octet-stream',
          }),
        );
        uploaded++;
        if (uploaded % 100 === 0 || uploaded === missing.length) {
          console.log(`Progress: ${uploaded}/${missing.length} uploaded`);
        }
      } catch (err) {
        failed++;
        console.error(`Failed ${key}: ${(err as Error).message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  console.log(`Done. total=${files.length} skipped=${skipped} uploaded=${uploaded} failed=${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
