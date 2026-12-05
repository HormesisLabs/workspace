import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { transform } from 'esbuild'
import type { Plugin } from 'vite'

/**
 * Drop every comment from the main and preload bundles. Rollup keeps source comments, and ours carry
 * internal notes (lane paths, people, other projects) that must not ship in an app. esbuild's transform
 * with ONLY whitespace minification keeps identifiers and syntax as they are and drops every comment
 * (without it, esbuild keeps comments inside object literals: measured on FEATURES);
 * `legalComments: 'none'` drops license banners too (node_modules is external here, so they are ours).
 * The renderer gets it too, for its JS chunks and its CSS assets: its bundle and stylesheet kept source
 * comments as well (measured on release225: tmp/ paths and people in index-*.js / index-*.css).
 */
function stripComments(): Plugin {
  return {
    name: 'hw-strip-comments',
    apply: 'build',
    async renderChunk(code) {
      const out = await transform(code, { loader: 'js', legalComments: 'none', minifyWhitespace: true, charset: 'utf8' })
      return { code: out.code, map: null }
    },
    async generateBundle(_options, bundle) {
      for (const asset of Object.values(bundle)) {
        if (asset.type !== 'asset' || !asset.fileName.endsWith('.css')) continue
        const css = typeof asset.source === 'string' ? asset.source : Buffer.from(asset.source).toString('utf8')
        asset.source = (await transform(css, { loader: 'css', legalComments: 'none', minifyWhitespace: true, charset: 'utf8' })).code
      }
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), stripComments()],
    // 717: the installed build's source commit (empty unless the founder build set it from a clean tree).
    define: {
      __HW_BUILD_COMMIT__: JSON.stringify(process.env.HW_BUILD_COMMIT ?? ''),
      __HW_OFFICIAL_UPDATES__: JSON.stringify(process.env.HW_OFFICIAL_UPDATES === '1'),
    },
    build: {
      outDir: 'dist/main',
      rollupOptions: {
        // QA-19: the scratch-gc worker is its own entry (dist/main/scratch-gc-worker.js), forked as an Electron
        // utilityProcess so the janitor's disk and process work never runs on the main thread.
        input: {
          index: resolve('src/main/index.ts'),
          'win-native-table-worker': resolve('src/main/services/win-native-table.worker.ts'),
          'scratch-gc-worker': resolve('src/main/services/scratch-gc/scan-worker.ts'),
        },
        external: ['better-sqlite3', 'node-pty', 'express', 'koffi'],
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin(), stripComments()],
    build: {
      outDir: 'dist/preload',
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].js',
        },
      },
    },
  },
  renderer: {
    plugins: [react(), stripComments()],
    build: {
      outDir: 'dist/renderer',
    },
    resolve: {
      alias: {
        '@': resolve('src/renderer'),
      },
    },
  },
})
