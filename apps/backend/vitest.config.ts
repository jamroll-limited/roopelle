import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: { globalSetup: './test/global-setup.ts', setupFiles: ['./test/env.ts'], fileParallelism: false, testTimeout: 60000, hookTimeout: 60000, include: ['test/**/*.test.ts', 'src/**/*.test.ts'] },
});
