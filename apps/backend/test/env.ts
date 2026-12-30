Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL ?? `postgresql://${process.env.USER}@localhost:5432/roopelle_test`,
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/8', REDIS_PREFIX: 'roopelle-test:', MAIL_DRIVER: 'memory', RATE_LIMIT_ENABLED: 'false', COOKIE_SECURE: 'false',
  UPLOAD_DIR: './.test-uploads', ALLOWED_ORIGINS: 'http://localhost:3000', SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'TestAdmin123',
  REVALIDATE_SECRET: '', SSLCOMMERZ_STORE_ID: '', SSLCOMMERZ_STORE_PASSWORD: '', PAYSTATION_MERCHANT_ID: '', PAYSTATION_PASSWORD: '', MUTHOFUN_API_KEY: '',
  SMS_DRIVER: 'memory', PATHAO_DRIVER: 'fake', PATHAO_WEBHOOK_SECRET: 'test-pathao-webhook-secret', PATHAO_STORE_ID: '4242',
});
