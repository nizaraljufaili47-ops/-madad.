import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { env: { NODE_ENV: 'test', LOGIN_RATE_LIMIT: '1000' }, fileParallelism: false, testTimeout: 20000 } });
