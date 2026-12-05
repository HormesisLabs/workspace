import { readFileSync, writeFileSync } from 'fs'
import { userInfo } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { readWinProcessTable } from '../win-process-table'
import { claudeProcessEnvsFromTable } from './process-env'

/**
 * perf plan C15 on a REAL Windows host (opt-in, `HW_ACCOUNT_TRUTH_LIVE=1`): the shared table and the real
 * `~/.claude/sessions/<pid>.json` files. Every claude.exe a pid file vouches for gets the default config dir. No pane
 * pids (this is not the app), so every paneId is null. Writes the evidence to `HW_ACCOUNT_TRUTH_OUT` when set.
 */
const live = process.platform === 'win32' && process.env.HW_ACCOUNT_TRUTH_LIVE === '1'

describe.skipIf(!live)('Windows claude process evidence (live)', () => {
  it('names the config dir of the running claudes from their pid files', async () => {
    const home = join(userInfo().homedir, '.claude')
    const t0 = performance.now()
    const table = await readWinProcessTable()
    const tableMs = performance.now() - t0
    expect(table).not.toBeNull()
    const claudes = table!.rows.filter((r) => /^claude(\.exe)?$/i.test(r.name) && !/--chrome-native-host\b/.test(r.commandLine ?? ''))
    const t1 = performance.now()
    const envs = claudeProcessEnvsFromTable(table!.rows, {
      dirs: [{ dir: home, configDir: null }], panePids: new Map(),
      readPidFile: (dir, pid) => { try { return readFileSync(join(dir, 'sessions', `${pid}.json`), 'utf8') } catch { return null } },
    })
    const mapMs = performance.now() - t1
    const evidence = { tableMs: Math.round(tableMs), mapMs: Number(mapMs.toFixed(2)), claudes: claudes.length, vouched: envs.length, envs }
    if (process.env.HW_ACCOUNT_TRUTH_OUT) writeFileSync(process.env.HW_ACCOUNT_TRUTH_OUT, JSON.stringify(evidence, null, 2))
    expect(claudes.length).toBeGreaterThan(0)
    expect(envs.length).toBeGreaterThan(0)
    expect(envs.every((e) => e.configDir === null && e.paneId === null)).toBe(true)
  }, 60_000)
})
