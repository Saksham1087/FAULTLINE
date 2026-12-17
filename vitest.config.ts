import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['.worktrees/**', 'evidence/**', 'node_modules/**', 'dist/**'],
    testTimeout: 30000,
  },
});
