import { BadRequestException, Injectable } from '@nestjs/common';
import { fileTypeFromBuffer } from 'file-type';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp, { type OutputInfo } from 'sharp';
import { config } from '../config.js';
import { LocalDriver, S3Driver, type StorageDriver } from './storage-drivers.js';

const IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);

@Injectable()
export class StorageService {
  private readonly driver: StorageDriver = config.STORAGE_DRIVER === 's3'
    ? new S3Driver({ bucket: config.S3_BUCKET!, region: config.S3_REGION, endpoint: config.S3_ENDPOINT, accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY, forcePathStyle: config.S3_FORCE_PATH_STYLE, prefix: config.S3_PREFIX })
    : new LocalDriver(config.UPLOAD_DIR);

  put(key: string, data: Buffer, contentType?: string) { return this.driver.put(key, data, contentType); }
  read(key: string) { return this.driver.read(key); }
  remove(key: string) { return this.driver.remove(key); }

  /** Verify by content (never the client MIME type), strip metadata, re-encode to WebP. SVG is rejected. */
  async putImage(data: Buffer, folder: string, maxSide = 1600) {
    const type = await fileTypeFromBuffer(data);
    if (!type || !IMAGE_MIME.has(type.mime)) throw new BadRequestException('Only JPEG, PNG, WebP or AVIF images are allowed');
    let out: { data: Buffer; info: OutputInfo };
    try {
      out = await sharp(data, { limitInputPixels: 50_000_000 }).rotate().resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
    } catch {
      throw new BadRequestException('Image could not be processed');
    }
    const key = `public/${folder}/${randomUUID()}.webp`;
    await this.put(key, out.data, 'image/webp');
    return { storageKey: key, url: `/media/${folder}/${path.basename(key)}`, width: out.info.width, height: out.info.height, sizeBytes: out.data.length, mimeType: 'image/webp' };
  }
}
