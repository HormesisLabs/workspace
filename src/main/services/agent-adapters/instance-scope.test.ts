import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * F4b: a SECONDARY instance (the customer-demo profile) lists only the agents
 * it spawned. Measured on 25 Sep: a demo instance beside the founder's app
 * listed 36 of the founder's Claude processes with their project folders,
 * which the Active Agents pill would put on a customer's screen. The primary
 * keeps listing every agent on the host (adoption of external sessions).
 */

const HW = process.pid
const SHELL = 900001
const OWNED = 900002
const FOREIGN_SHELL = 900003
const FOREIGN = 900004

const PS = [
  '  PID  PPID COMMAND',
  `${SHELL} ${HW} /bin/zsh -l`,
  `${OWNED} ${SHELL} claude`,
  `${FOREIGN_SHELL} 1 /bin/zsh -l`,
  `${FOREIGN} ${FOREIGN_SHELL} claude`,
].join('\n')

vi.mock('child_process', async () => {
  const { promisify } = await import('util')
  const execFile = (() => {
    throw new Error('callback form unused')
  }) as unknown as typeof import('child_process').execFile
  ;(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = async (cmd: string, args: string[]) => {
    if (cmd === 'ps') return { stdout: PS.split('\n').flatMap(line => { const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line); return m ? [args[1] === 'pid=,command=' ? `${m[1]} ${m[3]}` : `${m[1]} ${m[2]} ${m[1]} -1 0.0 100 01:00 claude`] : [] }).join('\n'), stderr: '' }
    if (cmd === 'lsof') return { stdout: `p${args[args.indexOf('-p') + 1]}\nfcwd\nn/work/founder-project\n`, stderr: '' }
    throw new Error(`unexpected ${cmd}`)
  }
  return { execFile, default: { execFile } }
})
vi.mock('./claude', () => ({
  claudeAdapter: { name: 'claude', matchProcess: (cmd: string) => /(^|\/)claude(\s|$)/.test(cmd), resolveSessionForPid: async () => null },
}))
vi.mock('./codex', () => ({ codexAdapter: { name: 'codex', matchProcess: () => false } }))
vi.mock('../claude-discovery', () => ({ sessionFileMtimeMs: async () => 0 }))

const SECONDARY = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: '/tmp/demo', HORMESIS_API_PORT: '7120' }

afterEach(() => {
  for (const k of Object.keys(SECONDARY)) delete process.env[k]
  vi.resetModules()
})

async function listedPids(): Promise<number[]> {
  const { listActiveAgentProcesses } = await import('./index')
  return (await listActiveAgentProcesses()).map((p) => p.pid).sort()
}

describe('agent process list scope (F4b)', () => {
  it('a secondary instance lists only the agents under its own panes', async () => {
    Object.assign(process.env, SECONDARY)
    expect(await listedPids()).toEqual([OWNED])
  })

  it('the primary still lists every agent on the host', async () => {
    expect(await listedPids()).toEqual([OWNED, FOREIGN])
  })
})
