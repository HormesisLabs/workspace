// 663: the real Drizzle against a real SQLite file. Every other database test mocks 'drizzle-orm', so nothing
// else in the suite notices when an upgrade changes the SQL Drizzle writes or the rows it maps back. This file
// opens the app database the way the app does (initDatabase) in a temp folder and runs the query shapes the main
// process uses. It runs in the sqlite pool (src/test/sqlite-pool.ts): better-sqlite3 is built for Electron.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, asc, eq, getTableColumns, getTableName, gte, inArray, isNotNull, like, lte, or, sql } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'

const dir = mkdtempSync(join(tmpdir(), 'hw-663-db-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

import { closeDatabase, dailyTodos, domains, getDb, getSqlite, initDatabase, schema, signals, tasks, terminalTabs } from './database'

const NOW = '2026-11-19T10:00:00.000Z'
const HOSTILE = `x" OR "1"="1'; DROP TABLE tasks; --`

beforeAll(() => {
  initDatabase()
  const db = getDb()
  db.insert(domains).values([
    { id: 'd1', name: 'One', projectPath: '/work/one', healthData: { notes: ['a', 'b'], n: 2 }, createdAt: NOW },
    { id: 'd2', name: 'Two', createdAt: NOW },
  ]).run()
  db.insert(tasks).values([
    { id: 't1', domainId: 'd1', title: 'Write the Report', status: 'done', createdAt: NOW },
    { id: 't2', domainId: 'd1', title: 'review the report', status: 'in_progress', createdAt: NOW },
    { id: 't3', domainId: 'd1', title: 'Ship', createdAt: NOW },
    { id: 't4', domainId: 'd2', title: 'Other report', status: 'done', createdAt: NOW },
  ]).run()
})
afterAll(() => { closeDatabase(); rmSync(dir, { recursive: true, force: true }) })

describe('663 real Drizzle on the app database', () => {
  it('every column the schema declares exists in the table the app creates', () => {
    for (const table of Object.values(schema)) {
      const name = getTableName(table)
      const real = new Set((getSqlite().pragma(`table_info(${name})`) as { name: string }[]).map(c => c.name))
      const declared = Object.values(getTableColumns(table) as Record<string, { name: string }>).map(c => c.name)
      expect(declared.filter(c => !real.has(c)), name).toEqual([])
    }
  })

  it('opens the same file again without changing its schema', () => {
    const before = getSqlite().prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all()
    closeDatabase()
    initDatabase()
    expect(getSqlite().prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all()).toEqual(before)
    expect(getDb().select().from(tasks).all()).toHaveLength(4)
  })

  it('maps json, boolean and default columns both ways', () => {
    const [one] = getDb().select().from(domains).where(eq(domains.id, 'd1')).all()
    expect(one.healthData).toEqual({ notes: ['a', 'b'], n: 2 })
    expect(one.isActive).toBe(true)
    expect(one.pressure).toBe(0)
    expect(one.healthStatus).toBe('healthy')
    expect(getSqlite().prepare('SELECT is_active, health_data FROM domains WHERE id=?').get('d1'))
      .toEqual({ is_active: 1, health_data: '{"notes":["a","b"],"n":2}' })
    expect(getDb().select().from(domains).where(eq(domains.isActive, true)).all().map(d => d.id).sort()).toEqual(['d1', 'd2'])
    expect(getDb().select().from(domains).where(isNotNull(domains.projectPath)).all().map(d => d.id)).toEqual(['d1'])
    expect(getDb().select().from(domains).where(sql`${domains.projectPath} IS NOT NULL`).all().map(d => d.id)).toEqual(['d1'])
  })

  it('counts tasks by status through the aliased count(*) (api-server taskCountsFor, tick-engine)', () => {
    const query = getDb().select({ status: tasks.status, count: sql<number>`count(*)`.as('count') })
      .from(tasks).where(eq(tasks.domainId, 'd1')).groupBy(tasks.status)
    expect(query.toSQL()).toEqual({
      sql: 'select "status", count(*) as "count" from "tasks" where "tasks"."domain_id" = ? group by "tasks"."status"',
      params: ['d1'],
    })
    expect(query.all().sort((a, b) => a.status.localeCompare(b.status)))
      .toEqual([{ status: 'backlog', count: 1 }, { status: 'done', count: 1 }, { status: 'in_progress', count: 1 }])
  })

  it('searches titles with bound text, never as SQL (api-server /api/tasks/search)', () => {
    const search = (q: string, projectId?: string) => (projectId
      ? getDb().select().from(tasks).where(sql`LOWER(${tasks.title}) LIKE ${`%${q}%`} AND ${tasks.domainId} = ${projectId}`)
      : getDb().select().from(tasks).where(like(sql`LOWER(${tasks.title})`, `%${q}%`))).limit(50).all().map(t => t.id).sort()
    expect(search('report')).toEqual(['t1', 't2', 't4'])
    expect(search('report', 'd1')).toEqual(['t1', 't2'])
    expect(search(HOSTILE.toLowerCase())).toEqual([])
    expect(search('report', HOSTILE)).toEqual([])
    expect(search(`report' OR '1'='1`)).toEqual([])
    expect(getDb().select().from(tasks).all()).toHaveLength(4)
  })

  it('reads recent signals through the sql template (tick-engine)', () => {
    getDb().insert(signals).values([
      { id: 's1', domainId: 'd1', source: 'git', type: 'commit', title: 'new', metadata: { sha: 'abc' }, createdAt: '2026-11-18T00:00:00.000Z' },
      { id: 's2', domainId: 'd1', source: 'git', type: 'commit', title: 'old', magnitude: 0.9, createdAt: '2026-01-01T00:00:00.000Z' },
    ]).run()
    const rows = getDb().select({ magnitude: signals.magnitude, type: signals.type, createdAt: signals.createdAt })
      .from(signals).where(sql`${signals.domainId} = ${'d1'} AND ${signals.createdAt} > ${'2026-11-05T00:00:00.000Z'}`).all()
    expect(rows).toEqual([{ magnitude: 0.5, type: 'commit', createdAt: '2026-11-18T00:00:00.000Z' }])
  })

  it('updates, orders, filters and deletes (handlers, tab-store, task-sync)', () => {
    const db = getDb()
    db.update(tasks).set({ status: 'done', completedAt: NOW }).where(and(eq(tasks.id, 't3'), eq(tasks.domainId, 'd1'))).run()
    expect(db.select().from(tasks).where(eq(tasks.id, 't3')).get()).toMatchObject({ status: 'done', completedAt: NOW, priority: 0, executor: 'either' })
    db.insert(dailyTodos).values([
      { id: 'a', date: '2026-11-18', text: 'second', position: 2, createdAt: NOW },
      { id: 'b', date: '2026-11-18', text: 'first', position: 1, createdAt: NOW },
      { id: 'c', date: '2026-11-20', text: 'later', position: 0, createdAt: NOW },
    ]).run()
    expect(db.select().from(dailyTodos).where(and(gte(dailyTodos.date, '2026-11-18'), lte(dailyTodos.date, '2026-11-19')))
      .orderBy(asc(dailyTodos.position), asc(dailyTodos.createdAt)).all().map(t => t.id)).toEqual(['b', 'a'])
    expect(db.select().from(tasks).where(or(inArray(tasks.id, ['t1', 't4']), eq(tasks.title, HOSTILE))).all().map(t => t.id).sort()).toEqual(['t1', 't4'])
    db.insert(terminalTabs).values({ id: 'tab1', title: HOSTILE, cwd: '/work/one', tree: { kind: 'leaf', paneId: 'p' }, activePaneId: 'p', createdAt: NOW }).run()
    expect(db.select().from(terminalTabs).orderBy(asc(terminalTabs.position)).all()[0]).toMatchObject({ title: HOSTILE, tree: { kind: 'leaf', paneId: 'p' }, meta: {}, position: 0 })
    db.delete(terminalTabs).where(eq(terminalTabs.id, 'tab1')).run()
    expect(db.select().from(terminalTabs).all()).toEqual([])
  })

  it('a failed statement still throws the SQLite error itself, with its code', () => {
    let thrown: unknown
    try { getDb().insert(tasks).values({ id: 't1', domainId: 'd1', title: 'again', createdAt: NOW }).run() } catch (error) { thrown = error }
    expect((thrown as { code?: string }).code).toBe('SQLITE_CONSTRAINT_PRIMARYKEY')
  })

  // GHSA-gpj5-g38j-94v9 (drizzle-orm < 0.45.2): a double quote inside an identifier or alias closed the quoting.
  // Nothing in the app passes outside text as an identifier; this keeps the fixed version from being rolled back.
  it('escapes a double quote inside an identifier and an alias', () => {
    const dialect = new SQLiteSyncDialect()
    expect(dialect.sqlToQuery(sql`select ${sql.identifier('a" FROM tasks; --')}`).sql).toBe('select "a"" FROM tasks; --"')
    const aliased = getDb().select({ n: sql<number>`count(*)`.as('n", (select 1) as "x') }).from(tasks)
    expect(aliased.toSQL().sql).toBe('select count(*) as "n"", (select 1) as ""x" from "tasks"')
    expect(aliased.all()).toEqual([{ n: 4 }])
  })
})
