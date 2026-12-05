import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { zeroCounts } from './token-usage'
const state = vi.hoisted(() => ({ dir: '' }))
vi.mock('../database', () => ({ getDbPath: () => join(state.dir, 'workspace.db') }))
import { recordWake, wakeUsage } from './wake-usage'
beforeEach(() => { state.dir = mkdtempSync(join(tmpdir(), 'hw-600-wakes-')) })
afterEach(() => rmSync(state.dir, { recursive: true, force: true }))
describe('600 confirmed wake journal', () => {
  it('has no invented historical observations', async () => {
    expect(await wakeUsage(0, 1000, [])).toEqual([])
  })
  it('writes only allowed fields and joins aged context and complete tool evidence', async () => {
    await recordWake({ at: 200, paneId: 'p', projectId: 'project', text: 'SECRET' } as Parameters<typeof recordWake>[0])
    expect(readFileSync(join(state.dir, 'usage-wakes.jsonl'), 'utf8')).not.toContain('SECRET')
    const e = { at: 100, paneId: 'p', projectId: 'project', role: 'worker', accountId: null, model: 'm', tokens: { ...zeroCounts(), turns: 1 }, usd: null, activeMs: 0, wake: false, context: 150000, noTool: true }
    const result = await wakeUsage(0, 1000, [e, { ...e, providerTurn: true, turnEnd: 300, context: null }])
    expect(result[0]).toMatchObject({ wake: true, at: 200, context: 150000, contextAgeMs: 100, noTool: true })
    expect(await wakeUsage(201, 1000, [e])).toEqual([])
  })
})
