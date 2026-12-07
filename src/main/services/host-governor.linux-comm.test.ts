import { describe, expect, it } from 'vitest'
import { hostProcessRows } from './host-governor'
import { programName } from '../../shared/host-governor'
import type { SnapshotRow } from './process-snapshot'

// Linux-shaped snapshot rows: `comm` is the kernel task name, cut at 15 characters.
const r = (pid: number, comm: string, command: string): SnapshotRow => ({ pid, ppid: 1, pgid: pid, tpgid: -1, cpu: 2.5, rss: 2048, elapsed: '01:00', comm, command })
const shown = (row: SnapshotRow, platform: NodeJS.Platform) => programName(hostProcessRows([row], platform)[0].comm)

describe('the executable the host panel shows, on Linux comm values', () => {
  it('shows a name that comm cut at 15 characters in full', () => {
    expect(shown(r(5, 'gnome-shell-cal', '/usr/libexec/gnome-shell-calendar-server'), 'linux')).toBe('gnome-shell-calendar-server')
  })

  it('shows a bare comm as it is', () => {
    expect(shown(r(5, 'claude', 'claude --resume 7f3a'), 'linux')).toBe('claude')
  })

  it('shows an interpreter as the interpreter: the script is an argument, and an argument may name a project', () => {
    expect(shown(r(5, 'node', 'node /home/alex/project/server.js --token abc'), 'linux')).toBe('node')
  })

  it('shows the executable, not a different argv[0]', () => {
    expect(shown(r(5, 'claude', 'ugrep -G needle'), 'linux')).toBe('claude')
  })

  it('keeps the command line for the row as it was', () => {
    expect(hostProcessRows([r(5, 'node', ' node /x/server.js ')], 'linux')[0]).toMatchObject({ command: 'node /x/server.js', rss: 2048 * 1024 })
  })
})

describe('macOS-shaped rows are unchanged', () => {
  it('passes the full-path comm through', () => {
    const row = r(5, '/Applications/Example.app/Contents/MacOS/Example', 'Example --type=gpu')
    expect(hostProcessRows([row], 'darwin')[0].comm).toBe('/Applications/Example.app/Contents/MacOS/Example')
    expect(shown(row, 'darwin')).toBe('Example')
  })
})
