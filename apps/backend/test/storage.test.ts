import { BadRequestException, NotFoundException } from '@nestjs/common';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalDriver, S3Driver, type StorageDriver } from '../src/infra/storage-drivers.js';

/** Minimal S3 stand-in: enough to check the requests our driver sends. It is not a real S3 service. */
const objects = new Map<string, { body: Buffer; type?: string }>();
const seen: { method: string; url: string; auth?: string }[] = [];
let down = false; let server: Server; let s3: S3Driver; let dir: string; let local: LocalDriver;
beforeAll(async () => {
  server = createServer((req, res) => {
    const parts: Buffer[] = []; req.on('data', (c: Buffer) => parts.push(c)).on('end', () => {
      const key = req.url!.split('?')[0]; seen.push({ method: req.method!, url: key, auth: req.headers.authorization });
      if (down) return void res.writeHead(403, { 'content-type': 'application/xml' }).end('<Error><Code>AccessDenied</Code><Message>no</Message></Error>');
      if (req.method === 'PUT') { objects.set(key, { body: Buffer.concat(parts), type: req.headers['content-type'] }); return void res.writeHead(200, { etag: '"x"' }).end(); }
      if (req.method === 'DELETE') { objects.delete(key); return void res.writeHead(204).end(); }
      const o = objects.get(key);
      if (!o) return void res.writeHead(404, { 'content-type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>');
      res.writeHead(200, { 'content-type': o.type ?? 'application/octet-stream', 'content-length': o.body.length }).end(o.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s3 = new S3Driver({ bucket: 'shop', region: 'us-east-1', endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, accessKeyId: 'KEY', secretAccessKey: 'SECRET', forcePathStyle: true, prefix: 'store/' });
  dir = await mkdtemp(path.join(tmpdir(), 'rp-storage-')); local = new LocalDriver(dir);
});
afterAll(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });

describe.each([['local', () => local], ['s3', () => s3]] as [string, () => StorageDriver][])('%s storage', (_n, get) => {
  it('writes, reads back the same bytes, deletes, and reports a missing file as not found', async () => {
    const d = get(); const bytes = Buffer.from([0, 255, 13, 10, 7]);
    await d.put('public/products/a.webp', bytes, 'image/webp');
    expect((await d.read('public/products/a.webp')).equals(bytes)).toBe(true);
    await d.remove('public/products/a.webp'); await d.remove('public/products/a.webp');
    await expect(d.read('public/products/a.webp')).rejects.toBeInstanceOf(NotFoundException);
  });
  it.each(['../x', 'a/../../x', '/etc/passwd', 'a//b', '', 'a\\..\\b'])('refuses the key %j', async (k) => {
    await expect((async () => get().read(k))()).rejects.toBeInstanceOf(BadRequestException);
  });
});
it('s3: signs requests, uses the bucket and prefix, and stores the content type', async () => {
  await s3.put('imports/f.csv', Buffer.from('a,b')); await s3.put('public/c.webp', Buffer.from('x'), 'image/webp');
  expect(objects.get('/shop/store/imports/f.csv')!.body.toString()).toBe('a,b');
  expect(objects.get('/shop/store/public/c.webp')!.type).toBe('image/webp');
  expect(seen.every((r) => r.auth?.startsWith('AWS4-HMAC-SHA256 Credential=KEY/'))).toBe(true);
});
it('s3: a refused request is an error, not "file not found"', async () => {
  down = true;
  try { const e = await s3.read('public/c.webp').catch((x: Error) => x); expect(e).toBeInstanceOf(Error); expect(e).not.toBeInstanceOf(NotFoundException); } finally { down = false; }
});
