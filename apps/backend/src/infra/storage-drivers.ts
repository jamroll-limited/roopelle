import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface StorageDriver {
  put(key: string, data: Buffer, contentType?: string): Promise<void>;
  /** Throws NotFoundException only when the file does not exist; an unreachable store is a different error. */
  read(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}
const check = (key: string) => {
  if (!key || key.startsWith('/') || key.includes('\\') || key.split('/').some((s) => s === '..' || s === '.' || !s)) throw new BadRequestException('Invalid storage key');
  return key;
};

export class LocalDriver implements StorageDriver {
  private readonly root: string;
  constructor(dir: string) { this.root = path.resolve(dir); }
  private file(key: string) { return path.join(this.root, check(key)); }
  async put(key: string, data: Buffer) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, data);
  }
  async read(key: string) {
    try { return await readFile(this.file(key)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundException();
      throw e;
    }
  }
  remove(key: string) { return rm(this.file(key), { force: true }); }
}

export interface S3Options { bucket: string; region: string; endpoint?: string; accessKeyId?: string; secretAccessKey?: string; forcePathStyle?: boolean; prefix?: string }
/** The bucket stays private: the API serves every file, so customer uploads keep their permission check. */
export class S3Driver implements StorageDriver {
  private readonly s3: S3Client;
  constructor(private readonly o: S3Options) {
    this.s3 = new S3Client({
      region: o.region, endpoint: o.endpoint, forcePathStyle: o.forcePathStyle,
      // Without explicit keys the SDK uses the server's own role or environment.
      ...(o.accessKeyId && o.secretAccessKey ? { credentials: { accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey } } : {}),
      // Other S3-compatible services do not all accept the newer default checksums.
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  private target(key: string) { return { Bucket: this.o.bucket, Key: `${this.o.prefix ?? ''}${check(key)}` }; }
  async put(key: string, data: Buffer, contentType = 'application/octet-stream') {
    await this.s3.send(new PutObjectCommand({ ...this.target(key), Body: data, ContentType: contentType }));
  }
  async read(key: string) {
    try {
      const r = await this.s3.send(new GetObjectCommand(this.target(key)));
      return Buffer.from(await r.Body!.transformToByteArray());
    } catch (e) {
      if (e instanceof NoSuchKey) throw new NotFoundException();
      throw e;
    }
  }
  async remove(key: string) { await this.s3.send(new DeleteObjectCommand(this.target(key))); }
}
