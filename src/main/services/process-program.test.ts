import { describe, expect, it } from 'vitest'
import { executableName, programOf } from './process-program'

// Rows shaped like Linux procps `ps -axo comm=,command=`: `comm` is the kernel task name, with no directory and cut to 15 characters.
describe('programOf (linux)', () => {
  it('a bare name is the name, and argv[0] gives it its directory when it has one', () => {
    expect(programOf({ comm: 'claude', command: 'claude --resume 7f3a' }, 'linux')).toBe('claude')
    expect(programOf({ comm: 'claude', command: '/opt/example/bin/claude daemon run' }, 'linux')).toBe('/opt/example/bin/claude')
  })

  it('a name cut to 15 characters is read from argv[0], which still matches as a whole word', () => {
    const row = { comm: 'codex-code-mode', command: '/opt/example/codex/codex-code-mode-host --stdio' }
    expect(programOf(row, 'linux')).toBe('/opt/example/codex/codex-code-mode-host')
    expect(programOf({ comm: 'codex-code-mode', command: 'codex-code-mode-host' }, 'linux')).toBe('codex-code-mode-host')
  })

  it('a 15-character name that was not cut is not confused with a longer program that starts the same way', () => {
    expect(programOf({ comm: 'claude-code-hos', command: 'claude-code-hos --x' }, 'linux')).toBe('claude-code-hos')
    expect(programOf({ comm: 'claude-code-hos', command: 'claude-code-hostile --x' }, 'linux')).toBe('claude-code-hostile')
  })

  it('an interpreter row is the script in command: `env node script` leaves comm as node', () => {
    expect(programOf({ comm: 'node', command: 'node /usr/local/bin/claude --resume 7f3a' }, 'linux')).toBe('/usr/local/bin/claude')
    expect(programOf({ comm: 'node', command: '/usr/bin/node --max-old-space-size=4096 /usr/local/bin/agy chat' }, 'linux')).toBe('/usr/local/bin/agy')
  })

  it('a direct `#!` script is the script, whatever interpreter its first line names', () => {
    expect(programOf({ comm: 'example-tray', command: '/usr/bin/python3.14 /usr/bin/example-tray' }, 'linux')).toBe('/usr/bin/example-tray')
    expect(programOf({ comm: 'example-wrapper', command: '/bin/sh /opt/example/bin/example-wrapper -x' }, 'linux')).toBe('/opt/example/bin/example-wrapper')
  })

  it('a shell running something else is the shell, never its -c text', () => {
    expect(programOf({ comm: 'zsh', command: '/bin/zsh -c source /tmp/snap.sh && eval claude' }, 'linux')).toBe('/bin/zsh')
    expect(programOf({ comm: 'bash', command: '-bash' }, 'linux')).toBe('-bash')
  })

  it('a runtime with no script (a REPL) is the runtime', () => {
    expect(programOf({ comm: 'node', command: 'node' }, 'linux')).toBe('node')
  })

  it('argv[0] that disagrees with comm wins: a multi-call binary run under another name is not the binary', () => {
    expect(programOf({ comm: 'claude', command: 'ugrep -G --ignore-files needle' }, 'linux')).toBe('ugrep')
  })

  it('a kernel thread or a zombie has no argv, so comm stands', () => {
    expect(programOf({ comm: 'kworker/R-amdxd', command: '[kworker/R-amdxdna_js]' }, 'linux')).toBe('kworker/R-amdxd')
    expect(programOf({ comm: 'claude', command: '[claude] <defunct>' }, 'linux')).toBe('claude')
  })

  it('an empty or missing command leaves comm', () => {
    expect(programOf({ comm: 'claude', command: '' }, 'linux')).toBe('claude')
    expect(programOf({ comm: 'claude' }, 'linux')).toBe('claude')
    expect(programOf({ comm: '', command: '' }, 'linux')).toBe('')
  })
})

describe('programOf on other platforms is comm, unchanged', () => {
  it.each(['darwin', 'win32', 'freebsd'] as const)('%s', (platform) => {
    expect(programOf({ comm: '/Applications/Example.app/Contents/MacOS/claude', command: 'node /usr/local/bin/other' }, platform)).toBe('/Applications/Example.app/Contents/MacOS/claude')
    expect(programOf({ comm: 'node', command: 'node /usr/local/bin/claude' }, platform)).toBe('node')
    expect(programOf({ comm: ' codex ', command: '/x/codex-code-mode-host' }, platform)).toBe('codex')
  })
})

describe('executableName', () => {
  it('repairs a cut name from the same file in argv[0], and nothing more', () => {
    expect(executableName({ comm: 'codex-code-mode', command: '/opt/example/codex/codex-code-mode-host --stdio' }, 'linux')).toBe('/opt/example/codex/codex-code-mode-host')
    expect(executableName({ comm: 'gnome-shell-cal', command: '/usr/libexec/gnome-shell-calendar-server' }, 'linux')).toBe('/usr/libexec/gnome-shell-calendar-server')
  })

  it('never turns an interpreter into its script, which is an argument and may name a project', () => {
    expect(executableName({ comm: 'node', command: 'node /home/alex/project/server.js' }, 'linux')).toBe('node')
  })

  it('never adopts an argv[0] that disagrees with the executable', () => {
    expect(executableName({ comm: 'claude', command: 'ugrep -G needle' }, 'linux')).toBe('claude')
  })

  it('is comm on every other platform', () => {
    expect(executableName({ comm: '/usr/sbin/cron', command: '/usr/sbin/cron -f' }, 'darwin')).toBe('/usr/sbin/cron')
  })
})
