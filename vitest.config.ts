import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
import { sqliteTests, sqliteRuntime, sqlitePool } from './src/test/sqlite-pool'

const sqlite = sqliteRuntime()
if (sqlite.skipReason) console.warn(sqlite.skipReason)

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'happy-dom',
    globals: true,
    // 329 (the agent, 2 Nov): 5 s → 15 s. Release gates under 95 % swap lost one random Home test per run; no product change,
    // and a real hang still fails. 330 follow-up: keep it, or apply it to release gates only.
    testTimeout: 15_000,
    // 329 (the agent, 2 Nov): the release gate retries a failed test once; it must pass on its retry. 3 runs under 95 % swap
    // each lost one different test (readiness, HomeCompress, exec-lifetime.533). No product change.
    retry: 1,
    // 212: strip the launching pane's HORMESIS_* route before any worker starts.
    globalSetup: ['./src/test/global-setup.ts'],
    setupFiles: ['./src/test/setup.ts'],
    projects: [
      { extends: true, test: { name: 'node', include: ['src/**/*.{test,spec}.{ts,tsx}'], exclude: [...sqliteTests, '**/node_modules/**', '**/.git/**'] } },
      { extends: true, test: { name: 'sqlite', include: sqliteTests, pool: sqlitePool(sqlite.executable, sqlite.skipReason) } },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.{test,spec}.{ts,tsx}',
        'src/test/**',
        'src/main/index.ts',
        'src/renderer/main.tsx',
        'src/preload/**',
      ],
    },
  },
  resolve: {
    alias: {
      '@': resolve('src/renderer'),
      '@shared': resolve('src/shared'),
    },
  },
})
