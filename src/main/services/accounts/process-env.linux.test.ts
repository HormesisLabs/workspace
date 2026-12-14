import { describe, expect, it, vi } from 'vitest'
import { readClaudeProcessEnvs } from './process-env'

/**
 * Linux reads each claude's environment from /proc/<pid>/environ (NUL-separated), because procps `ps` has no `-E`.
 * The reader is injected and the platform is a parameter: no test reads the real /proc or branches on the host.
 */
const PANE = '0f0e0d0c-1111-2222-3333-444455556666'
const OTHER_PANE = '1a1b1c1d-aaaa-bbbb-cccc-ddddeeeeffff'
const environ = (...entries: string[]) => Buffer.from(entries.join('\0') + '\0')
const errno = (code: string) => Object.assign(new Error(code), { code })

/** `ps -axo pid=,comm=` lists the claudes; any other ps call (the macOS `-E` path) returns no environment. */
const listing = (...rows: string[]) => vi.fn(async (_cmd: string, args: string[]) => ({ stdout: args[0] === '-axo' ? rows.join('\n') + '\n' : '', stderr: '' }))

describe('readClaudeProcessEnvs on linux', () => {
  it('reads CLAUDE_CONFIG_DIR and HORMESIS_PANE_ID from /proc/<pid>/environ', async () => {
    const exec = listing('  1 /sbin/init', ' 42 claude', ' 44 node')
    const reads: number[] = []
    const readEnviron = async (pid: number) => { reads.push(pid); return environ('TERM=xterm', 'CLAUDE_CONFIG_DIR=/home/alex/.claude-work', `HORMESIS_PANE_ID=${PANE}`, 'PATH=/bin') }
    expect(await readClaudeProcessEnvs(exec as never, null, 'linux', readEnviron)).toEqual([{ pid: 42, configDir: '/home/alex/.claude-work', paneId: PANE }])
    expect(reads).toEqual([42])
  })

  it('returns null for a variable that is absent, per variable', async () => {
    const exec = listing(' 42 claude', ' 43 claude')
    const readEnviron = async (pid: number) => pid === 42
      ? environ('CLAUDE_CONFIG_DIR=/home/alex/.claude-work', 'TERM=xterm')
      : environ(`HORMESIS_PANE_ID=${PANE}`)
    expect(await readClaudeProcessEnvs(exec as never, null, 'linux', readEnviron)).toEqual([
      { pid: 42, configDir: '/home/alex/.claude-work', paneId: null },
      { pid: 43, configDir: null, paneId: PANE },
    ])
  })

  it('skips an unreadable pid (EACCES) and a vanished one (ENOENT) without throwing, and keeps the rest', async () => {
    const exec = listing(' 41 claude', ' 42 claude', ' 43 claude')
    const readEnviron = async (pid: number) => {
      if (pid === 41) throw errno('EACCES')
      if (pid === 42) throw errno('ENOENT')
      return environ('CLAUDE_CONFIG_DIR=/home/alex/.claude-b')
    }
    expect(await readClaudeProcessEnvs(exec as never, null, 'linux', readEnviron)).toEqual([{ pid: 43, configDir: '/home/alex/.claude-b', paneId: null }])
  })

  it('keeps a value that contains "=" whole, and matches only the exact variable name', async () => {
    const exec = listing(' 42 claude')
    const readEnviron = async () => environ('XCLAUDE_CONFIG_DIR=/wrong', 'CLAUDE_CONFIG_DIR=/home/alex/dir=with=equals', `HORMESIS_PANE_ID=${PANE}`)
    expect(await readClaudeProcessEnvs(exec as never, null, 'linux', readEnviron)).toEqual([{ pid: 42, configDir: '/home/alex/dir=with=equals', paneId: PANE }])
  })

  it('keeps the same validation as the ps path: a relative config dir or a non-UUID pane id is null', async () => {
    const exec = listing(' 42 claude')
    const readEnviron = async () => environ('CLAUDE_CONFIG_DIR=relative/dir', 'HORMESIS_PANE_ID=not-a-pane')
    expect(await readClaudeProcessEnvs(exec as never, null, 'linux', readEnviron)).toEqual([{ pid: 42, configDir: null, paneId: null }])
  })

  it('uses the first occurrence of a repeated variable, as getenv does', async () => {
    const exec = listing(' 42 claude')
    const readEnviron = async () => environ(`HORMESIS_PANE_ID=${PANE}`, `HORMESIS_PANE_ID=${OTHER_PANE}`)
    expect((await readClaudeProcessEnvs(exec as never, null, 'linux', readEnviron))[0].paneId).toBe(PANE)
  })

  it('never calls ps with -E on linux, and accepts a string reader result', async () => {
    const exec = listing(' 42 claude')
    await readClaudeProcessEnvs(exec as never, null, 'linux', async () => `CLAUDE_CONFIG_DIR=/home/alex/.c\0`)
    expect(exec.mock.calls.map((c) => c[1]).flat()).not.toContain('-wwE')
  })

  it('lists nothing when there are no claude processes, without reading any environment', async () => {
    const readEnviron = vi.fn()
    expect(await readClaudeProcessEnvs(listing(' 1 /sbin/init') as never, null, 'linux', readEnviron as never)).toEqual([])
    expect(readEnviron).not.toHaveBeenCalled()
  })

  it('yields nothing, and opens nothing, when the caller supplies no reader', async () => {
    const exec = listing(' 42 claude')
    expect(await readClaudeProcessEnvs(exec as never, null, 'linux')).toEqual([])
  })
})
