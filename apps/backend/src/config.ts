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
  /** PayStation shows at checkout once both are set. The sandbox and the live account have different ones. */
  PAYSTATION_MERCHANT_ID: opt,
  PAYSTATION_PASSWORD: opt,
  PAYSTATION_SANDBOX: bool.default(true),
  SMS_DRIVER: z.enum(['memory', 'muthofun']).default(process.env.NODE_ENV === 'test' ? 'memory' : 'muthofun'),
  /** Required for the Muthofun driver; gateway failures are recorded without sensitive response bodies. */
  MUTHOFUN_API_KEY: opt,
  MUTHOFUN_API_URL: z.string().default('https://sysadmin.muthobarta.com/api/v1/send-sms'),
  /** Empty uses the account's default sender. Set only a sender Muthofun has assigned to the account. */
  MUTHOFUN_SENDER_ID: opt,
  /** fake keeps Pathao in memory for tests; http calls Pathao and needs the keys below. Nothing here has a default value that is a secret. */
  PATHAO_DRIVER: z.enum(['fake', 'http']).default(process.env.NODE_ENV === 'test' ? 'fake' : 'http'),
  /** https://api-hermes.pathao.com for production, https://courier-api-sandbox.pathao.com for the sandbox. */
  PATHAO_BASE_URL: opt,
  PATHAO_CLIENT_ID: opt,
  PATHAO_CLIENT_SECRET: opt,
  /** The merchant panel login e-mail and password (Pathao's password grant). */
  PATHAO_USERNAME: opt,
  PATHAO_PASSWORD: opt,
  PATHAO_STORE_ID: z.string().optional().transform((v) => (v ? Number(v) : undefined)).pipe(z.number().int().positive().optional()),
  /** The value typed into the panel's webhook form; compared with X-PATHAO-Signature. Unset = every webhook is refused. */
  PATHAO_WEBHOOK_SECRET: opt,
  PUBLIC_API_URL: z.string().default('http://localhost:4000'),
  /** Shared with the storefront. When set, catalogue and content changes refresh storefront pages at once. */
  REVALIDATE_SECRET: z.string().min(16).optional().or(z.literal('').transform(() => undefined)),
  /** Optional .env fallbacks for Marketing & Tracking (can also be configured in Admin → Settings). */
  GTM_CONTAINER_ID: opt,
  GA4_MEASUREMENT_ID: opt,
  GA4_DEBUG_MODE: bool.default(false),
  META_PIXEL_ID: opt,
  META_CAPI_ACCESS_TOKEN: opt,
  META_TEST_EVENT_CODE: opt,
  TIKTOK_PIXEL_ID: opt,
  TIKTOK_EVENTS_API_ACCESS_TOKEN: opt,
  TIKTOK_TEST_EVENT_CODE: opt,
  CLARITY_PROJECT_ID: opt,
  WORKER_MODE: bool.default(false),
  RATE_LIMIT_ENABLED: bool.default(true),
}).refine((c) => c.NODE_ENV !== 'production' || c.COOKIE_SECURE, { message: 'COOKIE_SECURE must be true in production', path: ['COOKIE_SECURE'] })
  .refine((c) => c.STORAGE_DRIVER !== 's3' || c.S3_BUCKET, { message: 'S3_BUCKET is required when STORAGE_DRIVER=s3', path: ['S3_BUCKET'] });

export const config = schema.parse(process.env);
