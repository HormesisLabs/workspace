import { readFileSync } from 'fs'
import { join, resolve } from 'path'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { makeFixture, row, type Fixture, type Row } from './worktree-project.383.testutil'

/**
 * 383, the founder's case (8 Oct): an agent working in `BirdBite-wt/morning-card-agent`, a git worktree of BirdBite,
 * asked "which project am I in?" and was told none; it made "BirdBite Morning Card (agent)" under BirdBite and its
 * agents drew in a box of their own. The REAL routes, sliced out of api-server.ts (as component-for-human.222 does),
 * against a real repository with real linked worktrees.
 */

const SOURCE = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')

function slice(from: string[], to: string[]): string {
  const start = from.map((m) => SOURCE.indexOf(m)).find((i) => i > 0) ?? -1
  expect(start, `start marker: ${from[0]}`).toBeGreaterThan(0)
  const end = to.map((m) => SOURCE.indexOf(m, start)).filter((i) => i > start).sort((a, b) => a - b)[0] ?? -1
  expect(end, `end marker: ${to[0]}`).toBeGreaterThan(start)
  return SOURCE.slice(start, end)
}

let fx: Fixture
beforeAll(() => { fx = makeFixture() })
afterAll(() => fx.cleanup())

async function mount(rows: Row[], opts: { keepWrites?: boolean } = {}) {
  const code = [
    slice(['/** 383: the project a caller at `cwd` belongs to', '// True when `cwd` is inside (or equal to) a project root'], ['function taskCountsFor(']),
    slice(["  app.get('/api/projects/current'"], ['  // ── Tasks ──']),
    slice(['  // ── Domains (project) creation + edits'], ['  // 383: move a project that is a worktree', '  // ── Cross-machine notify']),
  ].join('\n')
  const script = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const routes: Record<string, (req: unknown, res: unknown) => unknown> = {}
  const kept: string[] = []
  // A table of plain rows: `eq(col, v)` and sql`… IS NOT NULL` become predicates the fake `where` applies.
  const cols = { id: 'id', isActive: 'isActive', projectPath: 'projectPath', iconDataUrl: 'iconDataUrl' }
  const query = (pred: (r: Row) => boolean = () => true) => ({
    where: (p?: (r: Row) => boolean) => query(typeof p === 'function' ? (r) => pred(r) && p(r) : pred),
    all: () => rows.filter(pred),
    get: () => rows.filter(pred)[0],
  })
  const db = {
    select: () => ({ from: () => query() }),
    insert: () => ({ values: (v: Partial<Row>) => ({ run: () => { rows.push(row(String(v.id), v.projectPath ?? null, { name: String(v.name), parentId: v.parentId ?? null })) } }) }),
    update: () => ({ set: () => ({ where: () => ({ run: () => {} }) }) }),
  }
  // The lane's module, when it exists (it does not on the base: the routes there use nothing from it).
  const name = './worktree-project'
  const mod = await import(/* @vite-ignore */ name).catch(() => ({})) as Record<string, unknown>
  const bindings = {
    app: { get: (p: string, ...h: any[]) => { routes[`GET ${p}`] = h[h.length - 1] }, post: (p: string, ...h: any[]) => { routes[`POST ${p}`] = h[h.length - 1] } },
    requireAuth: () => {},
    getDb: () => db,
    domains: cols,
    eq: (col: keyof Row, v: unknown) => (r: Row) => r[col] === v,
    sql: () => (r: Row) => r.projectPath != null,
    taskCountsFor: () => ({ todo: 0, in_progress: 0, done: 0, total: 0 }),
    uuid: () => `new-${rows.length + 1}`,
    BrowserWindow: { getAllWindows: () => [] },
    IPC: { DOMAINS_UPDATED: 'domains-updated' },
    logger: { warn: () => {}, info: () => {} },
    linkedWorktreeOf: mod.linkedWorktreeOf,
    ownerProjectForPath: mod.ownerProjectForPath,
    // r2: answers whether the choice is on disk; `rows.length` at the call shows it ran BEFORE the insert.
    keepWorktreeProjectSeparate: (id: string) => { kept.push(`${id}@${rows.length}`); return opts.keepWrites !== false },
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const call = async (route: string, req: { query?: Record<string, string>; body?: Record<string, unknown> }) => {
    const res = { body: undefined as any, statusCode: 200, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
    await routes[route]({ query: {}, body: {}, header: () => undefined, ...req }, res)
    return res
  }
  return { call, rows, kept }
}

describe('383: which project is this cwd in?', () => {
  it('a worktree BESIDE the repository belongs to the project of that repository', async () => {
    const m = await mount([row('birdbite', fx.main), row('other', fx.other)])
    const res = await m.call('GET /api/projects/current', { query: { cwd: fx.beside } })
    expect(res.body.project).toMatchObject({ id: 'birdbite' })
    expect(res.body.project.worktree).toEqual({ name: 'morning-card', root: fx.beside })
  })

  it('a subfolder of that worktree too', async () => {
    const m = await mount([row('birdbite', fx.main), row('other', fx.other)])
    const res = await m.call('GET /api/projects/current', { query: { cwd: join(fx.beside, 'src', 'deep') } })
    expect(res.body.project).toMatchObject({ id: 'birdbite', worktree: { name: 'morning-card', root: fx.beside } })
  })

  it('the project folder itself and a worktree nested in it answer as before, with no worktree note', async () => {
    const m = await mount([row('birdbite', fx.main)])
    const own = await m.call('GET /api/projects/current', { query: { cwd: fx.main } })
    expect(own.body.project).toMatchObject({ id: 'birdbite' })
    expect(own.body.project.worktree).toBeUndefined()
    const nested = await m.call('GET /api/projects/current', { query: { cwd: fx.nested } })
    expect(nested.body.project).toMatchObject({ id: 'birdbite' })
    expect(nested.body.project.worktree).toBeUndefined()
  })

  it('an unrelated folder still matches nothing, and another repository is never the owner', async () => {
    const m = await mount([row('other', fx.other)])
    expect((await m.call('GET /api/projects/current', { query: { cwd: fx.beside } })).body.project).toBeNull()
    expect((await m.call('GET /api/projects/current', { query: { cwd: fx.tmp } })).body.project).toBeNull()
  })

  it('a worktree the human keeps as its own open project answers with that project', async () => {
    const m = await mount([row('birdbite', fx.main), row('card', fx.beside)])
    expect((await m.call('GET /api/projects/current', { query: { cwd: fx.beside } })).body.project).toMatchObject({ id: 'card' })
  })

  it('a worktree whose own project is archived (merged) answers with the repository\'s project', async () => {
    const m = await mount([row('birdbite', fx.main), row('card', fx.beside, { isActive: false })])
    expect((await m.call('GET /api/projects/current', { query: { cwd: fx.beside } })).body.project).toMatchObject({ id: 'birdbite' })
  })
})

describe('383: creating a project for a worktree', () => {
  it('returns the repository\'s project and creates nothing', async () => {
    const m = await mount([row('birdbite', fx.main)])
    const res = await m.call('POST /api/projects', { body: { name: 'BirdBite Morning Card (agent)', projectPath: fx.beside, parentId: 'birdbite' } })
    expect(res.body).toMatchObject({ ok: true, id: 'birdbite', existing: true, worktreeOf: 'birdbite' })
    expect(res.body.note).toContain('git worktree')
    expect(m.rows.map((r) => r.id)).toEqual(['birdbite'])
  })

  it('for a worktree nested in the project: the same', async () => {
    const m = await mount([row('birdbite', fx.main)])
    const res = await m.call('POST /api/projects', { body: { name: 'in', projectPath: fx.nested } })
    expect(res.body).toMatchObject({ id: 'birdbite', existing: true })
    expect(m.rows).toHaveLength(1)
  })

  it('separate: true still creates it, recorded as kept separate BEFORE the project exists', async () => {
    const m = await mount([row('birdbite', fx.main)])
    const res = await m.call('POST /api/projects', { body: { name: 'Card', projectPath: fx.beside, separate: true } })
    expect(res.body.existing).toBeUndefined()
    expect(m.rows.map((r) => r.projectPath)).toEqual([fx.main, fx.beside])
    expect(m.kept).toEqual([`${res.body.id}@1`])
  })

  // r2 (review P1): the choice does not depend on what git discovery says about the folder right now.
  it('separate: true is recorded for a folder that is no worktree today (and for no folder at all)', async () => {
    const m = await mount([row('birdbite', fx.main)])
    const plain = await m.call('POST /api/projects', { body: { name: 'Human choice', projectPath: fx.tmp, separate: true } })
    const none = await m.call('POST /api/projects', { body: { name: 'Folder', separate: true } })
    expect(m.kept).toEqual([`${plain.body.id}@1`, `${none.body.id}@2`])
    expect(m.rows).toHaveLength(3)
  })

  it('separate: true that cannot be recorded creates NOTHING and says so', async () => {
    const m = await mount([row('birdbite', fx.main)], { keepWrites: false })
    const res = await m.call('POST /api/projects', { body: { name: 'Card', projectPath: fx.beside, separate: true } })
    expect(res.statusCode).toBe(500)
    expect(res.body.error).toContain('nothing was created')
    expect(m.rows.map((r) => r.id)).toEqual(['birdbite'])
  })

  it('without separate nothing is recorded as kept separate', async () => {
    const m = await mount([row('birdbite', fx.main)])
    await m.call('POST /api/projects', { body: { name: 'Other', projectPath: fx.other } })
    await m.call('POST /api/projects', { body: { name: 'Card', projectPath: fx.beside } })
    expect(m.kept).toEqual([])
  })

  it('an ordinary folder, another repository, and a worktree with no open owner are created as before', async () => {
    const m = await mount([row('birdbite', fx.main, { isActive: false })])
    for (const [name, projectPath] of [['Other', fx.other], ['Card', fx.beside], ['Plain', fx.tmp]] as const) {
      const res = await m.call('POST /api/projects', { body: { name, projectPath } })
      expect(res.body.existing).toBeUndefined()
      expect(res.body.ok).toBe(true)
    }
    expect(m.rows).toHaveLength(4)
    const noPath = await m.call('POST /api/projects', { body: { name: 'Folder' } })
    expect(noPath.body.ok).toBe(true)
  })
})
