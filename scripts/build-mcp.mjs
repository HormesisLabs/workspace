import { build } from 'esbuild'
import { rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Plain Node cannot resolve dependencies stored inside Electron's app.asar.
// Ship the bridge and its JS dependencies together in the unpacked entry.
// A map from an older build would otherwise stay in dist/ next to the new bundle.
rmSync(fileURLToPath(new URL('../dist/mcp-server/server.js.map', import.meta.url)), { force: true })

await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['mcp-server/server.ts'],
  outfile: 'dist/mcp-server/server.js',
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  // No sourcemap and no comments in the shipped bundle: a .map carries the full mcp-server/*.ts in
  // `sourcesContent` (the public app would ship the source), and comments carry internal notes.
  // esbuild keeps only legal comments when bundling; `none` drops those too.
  sourcemap: false,
  legalComments: 'none',
  // esbuild keeps comments inside object literals unless whitespace is minified (measured: the api()
  // headers comment survived). Whitespace only: identifiers and syntax stay as written.
  minifyWhitespace: true,
  // Bundled CommonJS dependencies still require Node built-ins at runtime.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
})
