import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { hermeticEnv } from '../../shared/hermetic-env'

/**
 * W1 #2 (REVIEW-RC357-INTERACTION-CODEX.md, required fix 2): Codex's hooks.json install and Remove computed their result
 * from a read made BEFORE the awaited backup and then wrote it in place, so whatever another program saved during the
 * backup was erased. The reviewer's probe, as tests: a second PROCESS edits hooks.json while the backup runs, adding an
 * unrelated top-level field or a hook handler of its own. Both paths now recompute on the file as it is after the backup
 * and publish through the compare-and-retry writer (temp + rename). Install still asks for the Codex grant in the step
 * that writes (RC F2). Scratch folders only; no real ~/.codex.
 */

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hw-w1-codex-hooks-')))
  const dir = path.join(root, '.codex')
  fs.mkdirSync(dir)
  fs.mkdirSync(path.join(root, 'userData'))
  return { root, dir, file: path.join(dir, 'hooks.json'), userData: path.join(root, 'userData'),
    duringBackup: null as null | (() => void), consent: true, asked: [] as string[] }
})

vi.mock('electron', () => ({ app: { getPath: () => env.userData, getAppPath: () => env.root, isPackaged: false } }))
vi.mock('./instance', () => ({
  assertPrimaryForGlobalWrite: (what: string) => {
    env.asked.push(what)
    if (!env.consent) throw new Error(`${what}: consent withdrawn`)
  },
  apiPort: () => 1,
}))
// RC F1: the backup is config-backup's private copy; the second writer runs while it is awaited, as in the probe.
vi.mock('./config-backup', async (original) => {
  const real = await original<typeof import('./config-backup')>()
  return {
    ...real,
    backupConfigFile: async (file: string) => {
      await real.backupConfigFile(file)
      env.duringBackup?.()
    },
  }
})

import { CODEX_HOOK_SCRIPT, installCodexHooks, mergeCodexHooks, removeCodexHooks } from './codex-hooks'

const NODE = '/usr/local/bin/node'
const SCRIPT = `/app/${CODEX_HOOK_SCRIPT}`
const OURS = `'${NODE}' '${SCRIPT}'`
const USER_HANDLER = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-policy --strict' }] }

/** A second process edits hooks.json, as Codex or an editor would: nothing in this one can order it. */
function secondWriter(edit: string): void {
  const script = `const fs=require("fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));(${edit})(j);fs.writeFileSync(p,JSON.stringify(j,null,2))`
  const r = spawnSync(process.execPath, ['-e', script, env.file], { env: hermeticEnv(process.env) })
  if (r.status !== 0) throw new Error(String(r.stderr))
}
const addLabel = (): void => secondWriter('(j) => { j.label = "my edit" }')
const addUserHandler = (): void => secondWriter(`(j) => { j.hooks ??= {}; (j.hooks.PermissionRequest ??= []).push(${JSON.stringify(USER_HANDLER)}) }`)

type Hooks = { label?: string; hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command?: string }> }>> }
const config = (): Hooks => JSON.parse(readFileSync(env.file, 'utf8'))
const commands = (h: Hooks, event: string): string[] => (h.hooks[event] ?? []).flatMap((g) => g.hooks.map((x) => x.command ?? ''))
const ours = (h: Hooks): number => Object.values(h.hooks).flat().flatMap((g) => g.hooks).filter((x) => x.command?.includes(CODEX_HOOK_SCRIPT)).length

beforeEach(() => {
  env.duringBackup = null
  env.consent = true
  env.asked = []
  rmSync(env.file, { force: true })
})
afterAll(() => rmSync(env.root, { recursive: true, force: true }))

describe('W1 #2: Codex hooks install keeps an edit saved during its backup', () => {
  it('an unrelated top-level field written during the backup survives; our handlers are installed', async () => {
    writeFileSync(env.file, JSON.stringify({ hooks: {} }, null, 2))
    env.duringBackup = addLabel

    await installCodexHooks(env.dir, SCRIPT, NODE)

    const after = config()
    expect(after.label).toBe('my edit')
    expect(ours(after)).toBe(5)
  })

  it('a user handler added during the backup survives beside ours, and ours is there once', async () => {
    writeFileSync(env.file, JSON.stringify({ hooks: {} }, null, 2))
    env.duringBackup = addUserHandler

    await installCodexHooks(env.dir, SCRIPT, NODE)

    const after = config()
    expect(after.hooks.PermissionRequest[0]).toEqual(USER_HANDLER)
    expect(commands(after, 'PermissionRequest')).toEqual(['my-policy --strict', OURS])
    expect(ours(after)).toBe(5)
  })

  it('publishes by rename (a new file), never by writing into the one Codex may be reading', async () => {
    writeFileSync(env.file, JSON.stringify({ hooks: {} }, null, 2))
    const before = statSync(env.file).ino

    await installCodexHooks(env.dir, SCRIPT, NODE)

    expect(statSync(env.file).ino).not.toBe(before)
    expect(readdirSync(env.dir).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('consent taken back during the backup: nothing is written, the other writer\'s edit stays (RC F2 kept)', async () => {
    writeFileSync(env.file, JSON.stringify({ hooks: {} }, null, 2))
    env.duringBackup = () => { addLabel(); env.consent = false }

    await expect(installCodexHooks(env.dir, SCRIPT, NODE)).rejects.toThrow(/consent withdrawn/)

    expect(config()).toEqual({ hooks: {}, label: 'my edit' })
    expect(env.asked.length).toBe(2) // asked at the start, and again in the step that writes
  })

  it('no hooks.json yet: it is made with our handlers, as before', async () => {
    await installCodexHooks(env.dir, SCRIPT, NODE)
    expect(ours(config())).toBe(5)
    expect(readFileSync(env.file, 'utf8')).toBe(mergeCodexHooks('{}', OURS))
  })
})

describe('W1 #2: Codex hooks Remove keeps an edit saved during its backup', () => {
  it('an unrelated top-level field written during the backup survives; our handlers are gone', async () => {
    writeFileSync(env.file, mergeCodexHooks(JSON.stringify({ hooks: {} }), OURS))
    env.duringBackup = addLabel

    await removeCodexHooks(env.dir)

    const after = config()
    expect(after.label).toBe('my edit')
    expect(ours(after)).toBe(0)
  })

  it('a user handler added during the backup survives; only ours go', async () => {
    writeFileSync(env.file, mergeCodexHooks(JSON.stringify({ hooks: {} }), OURS))
    env.duringBackup = addUserHandler

    await removeCodexHooks(env.dir)

    const after = config()
    expect(after.hooks.PermissionRequest).toEqual([USER_HANDLER])
    expect(ours(after)).toBe(0)
  })

  it('publishes by rename, and leaves no temp', async () => {
    writeFileSync(env.file, mergeCodexHooks(JSON.stringify({ hooks: {} }), OURS))
    const before = statSync(env.file).ino

    await removeCodexHooks(env.dir)

    expect(statSync(env.file).ino).not.toBe(before)
    expect(readdirSync(env.dir).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('ours already taken out by the other writer during the backup: the file is left as that writer left it', async () => {
    writeFileSync(env.file, mergeCodexHooks(JSON.stringify({ hooks: {} }), OURS))
    env.duringBackup = () => secondWriter(`(j) => { j.hooks = {}; j.label = "cleaned by hand" }`)

    await removeCodexHooks(env.dir)

    expect(config()).toEqual({ hooks: {}, label: 'cleaned by hand' })
    expect(existsSync(env.file)).toBe(true)
  })
})
