import { testDatabase } from '@vyoh/platform/vitest';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    ...testDatabase,
    // Some tests play hours of pulse, and a machine of GitHub can be half as fast as another.
    testTimeout: 15_000,
  },
});
