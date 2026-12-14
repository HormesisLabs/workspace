import { describe, expect, it } from 'vitest'
import { loadedExecutionHost, runtimeProcessesFromRows } from './agent-runtime-capability'

// Linux-shaped snapshot rows: `comm` is the kernel task name (cut at 15 characters), `command` the command line.
const r = (pid: number, ppid: number, comm: string, command: string) => ({ pid, ppid, comm, command })

describe('runtime processes on Linux comm values', () => {
  it('finds the execution host under a native codex, though comm cuts its name at 15 characters', () => {
    const procs = runtimeProcessesFromRows([
      r(1, 0, 'bash', '-bash'),
      r(2, 1, 'codex', '/opt/example/codex/codex --resume 7f3a'),
      r(3, 2, 'codex-code-mode', '/opt/example/codex/codex-code-mode-host --stdio'),
    ], 'linux')
    expect(loadedExecutionHost(procs, 1)).toBe('/opt/example/codex/codex-code-mode-host')
  })

  it('finds the host under a Node-script codex, whose comm is node', () => {
    const procs = runtimeProcessesFromRows([
      r(1, 0, 'bash', '-bash'),
      r(2, 1, 'node', 'node /usr/local/bin/codex resume 7f3a'),
      r(3, 2, 'codex-code-mode', '/opt/example/codex/codex-code-mode-host'),
    ], 'linux')
    expect(loadedExecutionHost(procs, 1)).toBe('/opt/example/codex/codex-code-mode-host')
  })

  it('reports no host when the pane has none', () => {
    expect(loadedExecutionHost(runtimeProcessesFromRows([r(1, 0, 'bash', '-bash'), r(2, 1, 'codex', 'codex')], 'linux'), 1)).toBeUndefined()
  })
})

describe('macOS-shaped rows are unchanged', () => {
  it('passes the full-path comm through as the command, and finds the host', () => {
    const procs = runtimeProcessesFromRows([
      r(1, 0, '/bin/zsh', '-zsh'),
      r(2, 1, '/opt/example/codex/codex', 'codex'),
      r(3, 2, '/opt/example/codex/codex-code-mode-host', 'codex-code-mode-host --stdio'),
    ], 'darwin')
    expect(procs.map((p) => p.command)).toEqual(['/bin/zsh', '/opt/example/codex/codex', '/opt/example/codex/codex-code-mode-host'])
    expect(loadedExecutionHost(procs, 1)).toBe('/opt/example/codex/codex-code-mode-host')
  })
})
