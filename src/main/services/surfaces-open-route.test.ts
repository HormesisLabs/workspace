/**
 * P-V3 POST /api/surfaces/:id/open { size?: 'large' }: opens a surface for the human, in full view when asked.
 * Runs the REAL route block from api-server.ts (transpiled, like judge-open-route.test.ts) with the surface
 * service stubbed so the renderer push is observable.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { parseOpenSize } from '../../shared/surfaces'

type Handler = (req: unknown, res: unknown) => unknown
let handler: Handler
const surfaces = { get: vi.fn((id: string) => (id === 's1' ? { id: 's1' } : null)), openInRenderer: vi.fn() }

beforeAll(() => {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/surfaces/:id/open'")
  const end = source.indexOf('\n  })\n', start) + '\n  })\n'.length
  expect(start).toBeGreaterThan(0)
  const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const app = { post: (_path: string, _auth: unknown, h: Handler) => { handler = h } }
  // eslint-disable-next-line no-new-func
  new Function('app', 'requireAuth', 'surfaces', 'parseOpenSize', js)(app, () => {}, surfaces, parseOpenSize)
})

async function open(id: string, body: unknown): Promise<{ status: number; body: unknown }> {
  let status = 200, out: unknown
  const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
  await handler({ params: { id }, body }, res)
  return { status, body: out }
}

describe("POST /api/surfaces/:id/open (P-V3)", () => {
  it("size 'large' opens the full view; no size (or 'default') opens as before", async () => {
    expect(await open('s1', { size: 'large' })).toEqual({ status: 200, body: { ok: true } })
    expect(surfaces.openInRenderer).toHaveBeenLastCalledWith({ id: 's1' }, 'large')
    await open('s1', {})
    expect(surfaces.openInRenderer).toHaveBeenLastCalledWith({ id: 's1' }, 'default')
    await open('s1', undefined)
    expect(surfaces.openInRenderer).toHaveBeenLastCalledWith({ id: 's1' }, 'default')
  })
  it('an unknown size is a 400 and opens nothing; an unknown surface is a 404', async () => {
    const n = surfaces.openInRenderer.mock.calls.length
    expect(await open('s1', { size: 'full' })).toEqual({ status: 400, body: { error: "size must be 'default' or 'large'" } })
    expect(await open('nope', { size: 'large' })).toEqual({ status: 404, body: { error: 'no surface nope' } })
    expect(surfaces.openInRenderer.mock.calls.length).toBe(n)
  })
})
