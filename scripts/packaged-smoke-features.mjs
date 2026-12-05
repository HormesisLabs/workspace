// The packaged smoke's stand-in for the app's GET /api/features, and the checks on what the bundled MCP server offers.
//
// Why (S1, founder 358): the smoke launches the app with HORMESIS_DISABLE_API_SERVER=1, so nothing answers
// /api/features. Since RC F3 the MCP server then hides every public-off family (mcp-server/server.ts currentFeatures,
// mcp-server/tool-features.ts PUBLIC_FEATURE_DEFAULTS), and a founder bundle's graph tools looked missing. The stub
// answers as api-server.ts does (`{ features: FEATURES }`), with the flags the bundle itself ships, read from its own
// main code inside app.asar. So the MCP asserts follow the bundle under test: present on a founder bundle, absent on a
// public one, never a fixed list.
import { closeSync, openSync, readFileSync, readSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { join } from 'node:path'

/** One file's bytes from an asar archive (header: four UInt32LE, then the JSON file tree; data follows the header pickle). */
export function readAsarFile(archive, path) {
  const fd = openSync(archive, 'r')
  try {
    const head = Buffer.alloc(16)
    readSync(fd, head, 0, 16, 0)
    const headerPickleSize = head.readUInt32LE(4), jsonSize = head.readUInt32LE(12)
    const json = Buffer.alloc(jsonSize)
    readSync(fd, json, 0, jsonSize, 16)
    let entry = JSON.parse(json.toString('utf8'))
    for (const part of path.split('/')) {
      entry = entry.files?.[part]
      if (!entry) throw new Error(`${archive}: no ${path}`)
    }
    if (entry.unpacked || entry.offset === undefined) throw new Error(`${archive}: ${path} is not packed in the archive`)
    const data = Buffer.alloc(entry.size)
    readSync(fd, data, 0, entry.size, 8 + headerPickleSize + Number(entry.offset))
    // electron-builder records each file's SHA-256: a misread offset fails here, not as a wrong flag later.
    if (entry.integrity?.hash && createHash('sha256').update(data).digest('hex') !== entry.integrity.hash) {
      throw new Error(`${archive}: ${path} does not match its recorded SHA-256`)
    }
    return data
  } finally {
    closeSync(fd)
  }
}

/**
 * The flags a built main bundle ships: its one `const FEATURES = { name: true|false, … };` (electron-vite inlines
 * src/shared/feature-flags.ts so; comments are stripped). Anything else (no literal, two of them, a computed flag)
 * throws: the smoke never guesses a flag.
 */
export function parseFeatures(mainJs) {
  const found = [...mainJs.matchAll(/\bconst FEATURES = \{([^{}]*)\};/g)]
  if (found.length !== 1) throw new Error(`expected one "const FEATURES = {…};" in the main bundle, found ${found.length}`)
  const features = {}
  for (const entry of found[0][1].split(',').map(s => s.trim()).filter(Boolean)) {
    const m = /^(\w+): (true|false)$/.exec(entry)
    if (!m) throw new Error(`FEATURES entry is not a literal boolean: ${entry}`)
    features[m[1]] = m[2] === 'true'
  }
  if (!Object.keys(features).length) throw new Error('FEATURES is empty')
  return features
}

/** The flags of the bundle under test (`<App>.app`), from its own dist/main/index.js. */
export function bundleFeatures(bundle) {
  return parseFeatures(readAsarFile(join(bundle, 'Contents', 'Resources', 'app.asar'), 'dist/main/index.js').toString('utf8'))
}

/** A local GET /api/features answering `{ features }`, as api-server.ts does. Other requests are 404 and kept in `hits`. */
export async function serveFeatures(features) {
  const hits = []
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/features') {
      res.setHeader('content-type', 'application/json')
      return void res.end(JSON.stringify({ features }))
    }
    hits.push(`${req.method} ${req.url}`)
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise(done => server.close(() => done())) }
}

/**
 * What the MCP server must offer under `features`, from what it offers with every flag on: every tool, less those whose
 * family (`featureOfTool`, mcp-server/tool-features.ts) is off. Exact, so a family hidden while its flag is on (the
 * F3 failure the smoke hit at l.157) fails as surely as one offered while its flag is off.
 */
export function expectedTools(allOn, features, featureOfTool) {
  return allOn.filter(name => { const f = featureOfTool(name); return f === null || features[f] !== false }).sort()
}

/** Loads a TypeScript module with no imports of its own (tool-features.ts, feature-flags.ts) through esbuild. */
export async function importTs(file) {
  const { transform } = await import('esbuild')
  const { code } = await transform(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm' })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}
