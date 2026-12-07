import { describe, expect, it, vi } from 'vitest'
import { readClaudeProcessEnvs } from './process-env'

/**
 * The snapshot rows are Linux-shaped: `comm` is the kernel task name. The environment reader and the platform are
 * injected, and so is the table: no test reads the real /proc or runs `ps`.
 */
const PANE = '0f0e0d0c-1111-2222-3333-444455556666'
const r = (pid: number, comm: string, command: string) => ({ pid, ppid: 1, comm, command })
const environ = async () => Buffer.from(`CLAUDE_CONFIG_DIR=/home/alex/.claude-work\0HORMESIS_PANE_ID=${PANE}\0`)
const exec = vi.fn(async () => ({ stdout: '', stderr: '' }))
const pidsFor = async (rows: ReturnType<typeof r>[], platform: NodeJS.Platform = 'linux') =>
  (await readClaudeProcessEnvs(exec as never, null, platform, environ, async () => rows)).map((p) => p.pid)

describe('readClaudeProcessEnvs on Linux comm values', () => {
  it('finds a native claude by its bare comm', async () => {
    expect(await pidsFor([r(42, 'claude', 'claude --resume 7f3a'), r(43, 'bash', '-bash')])).toEqual([42])
  })

  it('finds a Node-script claude, whose comm is node, by the script in command', async () => {
    expect(await pidsFor([r(42, 'node', 'node /usr/local/bin/claude --resume 7f3a'), r(43, 'node', 'node /srv/example/server.js')])).toEqual([42])
  })

  it('does not take claude running as a bundled tool, or a wrapper that only has claude in its name, for a claude', async () => {
    expect(await pidsFor([r(42, 'claude', 'ugrep -G needle'), r(43, 'sample-tool', '/srv/example/venv/bin/python3 /srv/example/bin/sample-tool run')])).toEqual([])
  })

  it('never calls ps for the table when rows are given', async () => {
    exec.mockClear()
    await pidsFor([r(42, 'claude', 'claude')])
    expect(exec).not.toHaveBeenCalled()
  })
})

describe('macOS-shaped rows are unchanged', () => {
  it('matches the executable path in comm, whatever the command says', () => {
    // The macOS read goes on to `ps -wwE`, which this exec returns empty: the match shows as the two reads being asked.
    return (async () => {
      const calls = vi.fn(async () => ({ stdout: '', stderr: '' }))
      await readClaudeProcessEnvs(calls as never, null, 'darwin', environ, async () => [r(42, '/usr/local/bin/claude', 'claude'), r(43, '/usr/local/bin/node', 'node /usr/local/bin/claude')])
      expect(calls.mock.calls.map((c) => (c as unknown as [string, string[]])[1].at(-1))).toEqual(['42', '42'])
    })()
  })
})
