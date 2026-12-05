import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`. Requires Vite 8, which ships this option.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['**/*.spec.ts'],
          exclude: ['**/*.pg.spec.ts', 'node_modules/**', 'dist/**'],
          fileParallelism: true,
        },
      },
      {
        extends: true,
        test: {
          name: 'pg',
          include: ['**/*.pg.spec.ts'],
          exclude: ['node_modules/**', 'dist/**'],
          fileParallelism: false,
        },
      },
    ],
  },
});
