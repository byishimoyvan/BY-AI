import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: [
      'packages/**/*.test.ts',
      'apps/**/*.test.ts',
      'services/**/*.test.ts',
      'cli/**/*.test.ts',
      'runtime/**/*.test.ts',
    ],
    // Bounded so a test that waits on an external provider (network, funded
    // model, a device) fails fast instead of stalling the whole suite.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    teardownTimeout: 15_000,
  },
});
