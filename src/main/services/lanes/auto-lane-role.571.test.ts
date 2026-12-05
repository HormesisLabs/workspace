/** 571: a reviewer reads and reports, so it gets no automatic lane. Its empty lane woke it every 30 min and held it open. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../../test-support/temp-dirs'

const createAuto = vi.fn(async (r: { id: string }) => ({ ok: true, lane: { id: r.id } }))
vi.mock('./host', () => ({ lanes: () => ({ createAuto }) }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
import { autoLaneForSpawn } from './auto-lane'

const spawn = (role?: string) => autoLaneForSpawn({
  role, ownerPaneId: 'p-worker', leadPaneId: 'p-lead', title: 'Lane 561b', projectId: 'p',
  isolation: { tree: '/t', branch: 'hw/r-1', main: '/repo' },
  userData: trackTempDir(mkdtempSync(join(tmpdir(), 'hw-571-lane-'))),
})

beforeEach(() => { createAuto.mockClear() })

describe('571: which spawns get an automatic lane', () => {
  it.each(['Reviewer', 'Codex reviewer', 'checker', 'Verifier: lane 561'])('none for role %s', async (role) => {
    await expect(spawn(role)).resolves.toBeNull()
    expect(createAuto).not.toHaveBeenCalled()
  })

  it.each([undefined, 'Builder', 'Backend'])('a worker keeps its lane (role %s)', async (role) => {
    await expect(spawn(role)).resolves.toMatchObject({ id: 'auto/r-1' })
    expect(createAuto).toHaveBeenCalledTimes(1)
  })
})
