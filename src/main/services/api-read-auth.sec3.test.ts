import { readdirSync, readFileSync } from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import { join, resolve, sep } from 'path'
import express, { type NextFunction, type Request, type Response } from 'express'
import { describe, expect, it } from 'vitest'

/**
 * SEC-3 (359, outsider security review blocker 2): the local API answered content-bearing reads without the bearer key
 * (process lists with full command lines, a project's plan, tasks, the timeline, the project scanner, ...). Every read
 * now needs the key except a minimal keyless discovery set, enforced by one gate that runs before any route, so an
 * alias, a derived view or a route added later cannot answer keyless. Process lists answer identity, never argv.
 */

const API = resolve('src/main/services/api-server.ts')
const SOURCE = readFileSync(API, 'utf8')
const KEYLESS = ['/health', '/api/features', '/api/views/kinds']
/** The fix's module, loaded by name so the base (where it does not exist) fails on behaviour, not on the import. */
const gateModule = (): Promise<typeof import('./api-read-auth')> => { const name = './api-read-auth'; return import(/* @vite-ignore */ name) }

type Route = { file: string; method: string; path: string; keyed: boolean }
/** Every route the app registers, any method: api-server.ts and every route module it installs (`<x>.get('/…', …)`). */
function allRoutes(): Route[] {
  // A plain walk of src/main (no child process: hermetic-env.guard, windows-test-exec.guard).
  const files = (readdirSync(resolve('src/main'), { recursive: true }) as string[])
    .map((f) => join('src/main', f.split(sep).join('/')))
    .filter((f) => f.endsWith('.ts') && !/\.test\.|testutil|\.d\.ts$/.test(f))
  const out: Route[] = []
  for (const file of files) {
    const text = readFileSync(resolve(file), 'utf8')
    for (const m of text.matchAll(/\b\w+\.(get|post|put|patch|delete)\(\s*['"`](\/(?:api|health)[^'"`]*)['"`]\s*,([^\n]*)/g)) {
      const rest = m[3] + text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 80)
      out.push({ file, method: m[1].toUpperCase(), path: m[2], keyed: /^\s*(requireAuth|auth)\b/.test(rest) })
    }
  }
  return out
}
const getRoutes = (): Route[] => allRoutes().filter((r) => r.method === 'GET')

/** The gate is installed when api-server.ts uses it after the Host check and before any route or route module. */
function gateInstalled(): boolean {
  const gate = SOURCE.indexOf('app.use(readKeyGate(')
  const host = SOURCE.indexOf("res.status(403).json({ error: 'forbidden host' })")
  const firstRoute = Math.min(...['app.get(', 'app.post(', 'installLinkRoutes(app', 'installObligationApi(app'].map((m) => SOURCE.indexOf(m)).filter((i) => i >= 0))
  return gate > host && host > 0 && gate < firstRoute
}

describe('SEC-3 · no content-bearing read answers without the key', () => {
  it('every route, any method, is behind the key by default, except GET of the keyless set (health, feature flags, view kinds)', () => {
    const routes = allRoutes()
    expect(getRoutes().length).toBeGreaterThan(40)
    expect(routes.length).toBeGreaterThan(200)
    const gated = gateInstalled()
    const keyless = routes.filter((r) => !r.keyed && !gated && !(r.method === 'GET' && KEYLESS.includes(r.path))).map((r) => `${r.method} ${r.path} (${r.file})`)
    expect(keyless, 'answered without the key').toEqual([])
    expect(gated, 'one gate before every route: an alias, a derived view or a new route can never answer keyless').toBe(true)
    // Before the default, every write already carried its own key check: the default changes nothing for in-app callers.
    expect(routes.filter((r) => r.method !== 'GET' && !r.keyed).map((r) => `${r.method} ${r.path}`), 'a write route without its own key check').toEqual([])
  })

  it('the gate refuses every private read without the key (aliases, case, trailing slash and HEAD too) and answers it with the key', async () => {
    const { readKeyGate, KEYLESS_READS } = await gateModule()
    expect([...KEYLESS_READS].sort()).toEqual([...KEYLESS].sort())
    const app = express()
    const auth = (req: Request, res: Response, next: NextFunction) => (req.headers.authorization === 'Bearer k' ? next() : void res.status(401).json({ error: 'unauthorized' }))
    app.use(readKeyGate(auth))
    const paths = [...new Set(getRoutes().map((r) => r.path))]
    for (const p of paths) app.get(p, (_req, res) => { res.json({ private: 'fixture: prompt=hunter2' }) })
    app.post('/api/tasks', (_req, res) => { res.json({ ok: true }) })
    const server = await new Promise<http.Server>((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)) })
    const port = (server.address() as AddressInfo).port
    const call = (method: string, path: string, key?: string) => new Promise<{ status: number; body: string }>((ok, fail) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers: key ? { authorization: `Bearer ${key}` } : {} }, (res) => {
        let body = ''
        res.on('data', (c) => { body += c })
        res.on('end', () => ok({ status: res.statusCode ?? 0, body }))
      })
      req.on('error', fail)
      req.end()
    })
    const concrete = (p: string) => p.replace(/:(\w+)/g, (_m, n) => `x-${n}`)
    try {
      const leaked: string[] = []
      for (const p of paths.map(concrete)) {
        const variants = KEYLESS.includes(p) ? [] : [p, p.toUpperCase(), `${p}/`]
        for (const v of variants) {
          for (const method of ['GET', 'HEAD']) {
            const r = await call(method, v)
            if (r.status !== 401 || r.body.includes('hunter2')) leaked.push(`${method} ${v} → ${r.status}`)
          }
          const wrong = await call('GET', v, 'not-the-key')
          if (wrong.status !== 401) leaked.push(`GET ${v} with a wrong key → ${wrong.status}`)
        }
      }
      expect(leaked, 'answered without the key').toEqual([])
      for (const p of ['/api/projects', '/api/agents/processes', '/api/claude/processes', '/api/timeline', '/api/scan', '/api/tasks/search', '/api/projects/x/plan', '/api/projects/x/tasks', '/api/graph/obligations']) {
        expect((await call('GET', p, 'k')).status, `${p} with the key`).toBe(200)
      }
      for (const p of KEYLESS) expect((await call('GET', p)).status, `${p} stays keyless`).toBe(200)
      for (const p of ['/api/tasks', '/health']) expect((await call('POST', p)).status, `POST ${p} without the key`).toBe(401)
    } finally {
      await new Promise((ok) => server.close(ok))
    }
  })

  it('process lists answer who a process is, never its command line', async () => {
    const { processIdentity } = await gateModule()
    const full = { agent: 'claude', pid: 42, ppid: 1, cwd: '/w/p', command: 'claude --api-key sk-secret -p "my prompt"', sessionId: 's-1', workspaceOwned: false, lastActivityMs: 5 }
    const shown = processIdentity(full)
    expect(shown).toEqual({ agent: 'claude', pid: 42, ppid: 1, cwd: '/w/p', sessionId: 's-1', workspaceOwned: false, lastActivityMs: 5 })
    expect(JSON.stringify(shown)).not.toContain('sk-secret')
    for (const route of ["app.get('/api/claude/processes'", "app.get('/api/agents/processes'"]) {
      const at = SOURCE.indexOf(route)
      expect(at, route).toBeGreaterThan(0)
      const body = SOURCE.slice(at, SOURCE.indexOf('\n  })', at))
      expect(body, `${route} maps every process through processIdentity`).toContain('.map(processIdentity)')
    }
  })

  it('the project scanner goes at most 6 deep, whoever asks: NaN, Infinity, negative or huge depths are capped', async () => {
    const name = './project-scanner'
    const { scanDepth, SCAN_DEPTH } = await import(/* @vite-ignore */ name) as { scanDepth?: (x: unknown) => number; SCAN_DEPTH?: { default: number; max: number } }
    expect(typeof scanDepth, 'a depth cap exists').toBe('function')
    expect(SCAN_DEPTH).toEqual({ default: 3, max: 6 })
    expect([undefined, Number.NaN, Number.POSITIVE_INFINITY, -1, 2, 2.7, 6, 7, 1e9, '9'].map((d) => scanDepth!(d))).toEqual([3, 3, 3, 3, 2, 2, 6, 6, 6, 3])
    const src = readFileSync(resolve('src/main/services/project-scanner.ts'), 'utf8')
    expect(src, 'scanForProjects applies the cap to every caller (API, MCP, the window)').toContain('const maxDepth = scanDepth(opts.maxDepth)')
  })
})
