import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './tests', workers: 2, timeout: 45_000, retries: 0, reporter: [['list']], use: { baseURL: 'http://localhost:3100', viewport: { width: 1280, height: 900 }, trace: 'retain-on-failure' } });
