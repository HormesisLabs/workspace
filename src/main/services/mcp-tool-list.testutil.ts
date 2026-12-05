import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import { build } from 'esbuild'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { FEATURES } from '../../shared/feature-flags'

/**
 * What an agent is really offered: mcp-server/server.ts bundled as the build bundles it, started as its own
 * process, and asked for its tools over MCP, with /api/features answered by a local server the way the app answers it.
 * Nothing here reads the tool array out of the source text.
 */
const ROOT = resolve(__dirname, '../../..')

export interface OfferedTool { name: string; description?: string; inputSchema: unknown }
export interface Offered { tools: OfferedTool[]; instructions: string }

/**
 * The flags of the PUBLIC build, whichever tree this runs in: feature-flags.ts as committed is the public set, and a
 * founder tree is that file after founder-build.mjs's `false → true` flips, so those are turned back here
 * (in a public tree they are false already).
 */
export function publicFeatures(): Record<string, boolean> {
  const flags: Record<string, boolean> = { ...FEATURES }
  for (const name of founderBuildFlips(false)) if (name in flags) flags[name] = false
  return flags
}

/**
 * The flags of the FOUNDER build (`founder-build.mjs --graphs`, the one that is installed): the public set with that
 * script's flips applied, read from the script. Not "every flag on": `fleet`, `tasks`, `daily` stay off there too.
 */
export function founderFeatures(): Record<string, boolean> {
  const flags = publicFeatures()
  for (const name of founderBuildFlips(false)) if (name in flags) flags[name] = true
  for (const name of founderBuildFlips(true)) if (name in flags) flags[name] = false
  return flags
}

/** The flags founder-build.mjs rewrites: `from` false → true (the default), or true → false. */
function founderBuildFlips(from: boolean): string[] {
  const script = readFileSync(resolve(ROOT, 'scripts/founder-build.mjs'), 'utf8')
  const flipped = [...script.matchAll(/nextFlags\.replace\(\/\(\\n\\s\*(\w+):\\s\*\)(true|false)\(,\)\//g)].filter((m) => m[2] === String(from)).map((m) => m[1]!)
  if (!from && !flipped.includes('founderTools')) throw new Error('founder-build.mjs: the flag flips were not found')
  return flipped
}

/** Every flag on: the full tool list, which no real build is offered (`fleet`, `tasks`, `daily` are off in both). */
export function allFeaturesOn(): Record<string, boolean> {
  return Object.fromEntries(Object.keys(FEATURES).map((k) => [k, true]))
}

/**
 * The bundled server as its own process, with /api/features answered as `features` says (`null`: it fails, as when
 * the app is not up yet). Every other request is recorded in `hits` and answered 404.
 */
async function withServer<T>(features: Record<string, boolean> | null, fn: (client: Client, hits: string[]) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'hw-mcp-list-'))
  const hits: string[] = []
  const api = createServer((req, res) => {
    if (features && req.url === '/api/features') {
      res.setHeader('content-type', 'application/json')
      return void res.end(JSON.stringify({ features }))
    }
    if (req.url !== '/api/features') hits.push(`${req.method} ${req.url}`)
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done))
  const client = new Client({ name: 'tool-list-test', version: '1.0.0' })
  try {
    await build({
      absWorkingDir: ROOT,
      entryPoints: ['mcp-server/server.ts'],
      outfile: join(dir, 'server.js'),
      bundle: true,
      platform: 'node',
      target: 'node18',
      format: 'esm',
      logLevel: 'silent',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    })
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(dir, 'server.js')],
      cwd: dir,
      // Only this route: a pane's own HORMESIS_* variables must not reach the child.
      env: { PATH: process.env.PATH ?? '', HORMESIS_WORKSPACE_API: `http://127.0.0.1:${(api.address() as AddressInfo).port}` },
      stderr: 'ignore',
    }))
    return await fn(client, hits)
  } finally {
    await client.close().catch(() => {})
    await new Promise<void>((done) => api.close(() => done()))
    rmSync(dir, { recursive: true, force: true })
  }
}

/** `features: null` makes /api/features fail, as when the app is not up yet. */
export async function offeredBy(features: Record<string, boolean> | null): Promise<Offered> {
  return withServer(features, async (client) => {
    const { tools } = await client.listTools()
    return { tools: tools as OfferedTool[], instructions: client.getInstructions() ?? '' }
  })
}

/** RC F3: call one tool by name (offered or not) and say what reached the app besides /api/features. */
export async function calledWith(features: Record<string, boolean> | null, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string; hits: string[] }> {
  return withServer(features, async (client, hits) => {
    const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content?: Array<{ type: string; text?: string }> }
    return { isError: r.isError === true, text: (r.content ?? []).map((c) => c.text ?? '').join('\n'), hits: [...hits] }
  })
}
