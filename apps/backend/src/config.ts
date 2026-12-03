import { z } from 'zod';

const opt = z.string().optional().transform((v) => v || undefined); // an empty line in .env means "not set"
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  /** Connections per process. Supabase's session pooler allows few in total, shared by the API and the worker. */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(15),
  REDIS_URL: z.string().default('redis://localhost:6379/7'),
  REDIS_PREFIX: z.string().default('roopelle:'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:3000,http://localhost:3001').transform((v) => v.split(',').map((s) => s.trim())),
  STOREFRONT_URL: z.string().default('http://localhost:3000'),
  COOKIE_SECURE: bool.default(false),
  /** Set to the shared parent domain (e.g. roopelle.com) so one staff sign-in works on both the admin and the storefront subdomains. Empty: each site signs in separately. */
  COOKIE_DOMAIN: opt,
  TRUST_PROXY: z.coerce.number().default(1),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  UPLOAD_DIR: z.string().default('./uploads'),
  S3_BUCKET: opt,
  S3_REGION: z.string().default('us-east-1'),
  S3_ENDPOINT: opt,
  S3_ACCESS_KEY_ID: opt,
  S3_SECRET_ACCESS_KEY: opt,
  S3_FORCE_PATH_STYLE: bool.default(false),
  S3_PREFIX: z.string().default(''),
  MAIL_DRIVER: z.enum(['console', 'smtp', 'memory']).default('console'),
  MAIL_FROM: z.string().default('Roopelle <no-reply@example.com>'),
  SMTP_URL: z.string().optional(),
  ADMIN_NOTIFY_EMAIL: z.string().optional(),
  SSLCOMMERZ_STORE_ID: z.string().optional(),
  SSLCOMMERZ_STORE_PASSWORD: z.string().optional(),
  SSLCOMMERZ_SANDBOX: bool.default(true),
  PUBLIC_API_URL: z.string().default('http://localhost:4000'),
  /** Shared with the storefront. When set, catalogue and content changes refresh storefront pages at once. */
  REVALIDATE_SECRET: z.string().min(16).optional().or(z.literal('').transform(() => undefined)),
  WORKER_MODE: bool.default(false),
  RATE_LIMIT_ENABLED: bool.default(true),
}).refine((c) => c.NODE_ENV !== 'production' || c.COOKIE_SECURE, { message: 'COOKIE_SECURE must be true in production', path: ['COOKIE_SECURE'] })
  .refine((c) => c.STORAGE_DRIVER !== 's3' || c.S3_BUCKET, { message: 'S3_BUCKET is required when STORAGE_DRIVER=s3', path: ['S3_BUCKET'] });

export const config = schema.parse(process.env);
