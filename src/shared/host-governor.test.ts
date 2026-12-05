import { describe, it, expect } from 'vitest'
import { HARNESS_COMMAND, attachOwners, classifyCommand, describeOffender, levelOf, nextLevel, parseEtime, parsePs, shortCommand, topOffenders } from './host-governor'

const GB = 1024 ** 3, MB = 1024 ** 2

describe('host governor levels', () => {
  it('red at load > 2×cores, RAM < 500 MB or disk < 20 GB; amber at load > cores, RAM < 1 GB, disk < 40 GB', () => {
    expect(levelOf({ cores: 12, load1: 92, availableMem: 13 * GB, freeDisk: 100 * GB })).toMatchObject({ level: 'red', reasons: ['load 92 on 12 cores (red above 24)'] })
    expect(levelOf({ cores: 12, load1: 8, availableMem: 13 * GB, freeDisk: 100 * GB }).level).toBe('green')
    expect(levelOf({ cores: 12, load1: 18, availableMem: 13 * GB, freeDisk: 100 * GB }).level).toBe('amber')
    expect(levelOf({ cores: 12, load1: 3, availableMem: 400 * MB, freeDisk: 100 * GB }).level).toBe('red')
    expect(levelOf({ cores: 12, load1: 3, availableMem: 900 * MB, freeDisk: 100 * GB }).level).toBe('amber')
    expect(levelOf({ cores: 12, load1: 3, availableMem: 13 * GB, freeDisk: 19 * GB }).level).toBe('red')
    expect(levelOf({ cores: 12, load1: 3, availableMem: 13 * GB, freeDisk: 30 * GB }).level).toBe('amber')
    // Unknown disk never decides.
    expect(levelOf({ cores: 12, load1: 3, availableMem: 13 * GB, freeDisk: null }).level).toBe('green')
    // Several reasons, red wins and every reason is listed.
    const r = levelOf({ cores: 12, load1: 30, availableMem: 900 * MB, freeDisk: 100 * GB })
    expect(r.level).toBe('red'); expect(r.reasons).toHaveLength(2)
  })

  it('red is sticky until two consecutive non-red samples', () => {
    expect(nextLevel('green', 'red', 0)).toBe('red')
    expect(nextLevel('red', 'amber', 1)).toBe('red')
    expect(nextLevel('red', 'amber', 2)).toBe('amber')
    expect(nextLevel('red', 'green', 2)).toBe('green')
    expect(nextLevel('amber', 'green', 5)).toBe('green')
  })
})

describe('process classification and ownership', () => {
  it('classifies the offenders the Orchestrator named', () => {
    expect(classifyCommand('/Applications/UTM.app/Contents/XPCServices/QEMUHelper.xpc')).toBe('vm')
    expect(classifyCommand('com.apple.Virtualization.VirtualMachine')).toBe('vm')
    expect(classifyCommand('node /x/node_modules/.bin/vitest run src/a --maxWorkers=1')).toBe('vitest')
    expect(classifyCommand('node /x/node_modules/typescript/lib/tsc.js --noEmit -p tsconfig.web.json')).toBe('tsc')
    expect(classifyCommand('/Users/x/.cache/ms-playwright/chromium-1200/chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium --remote-debugging-port=9333')).toBe('chromium')
    expect(classifyCommand('/private/tmp/hw-x/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron scripts/perf/typing-harness/main.cjs')).toBe('electron')
    expect(classifyCommand('claude --resume abc')).toBe('agent')
    expect(classifyCommand('node server.js')).toBe('node')
    expect(classifyCommand('/usr/libexec/trustd')).toBe('other')
  })

  it('a Bash-tool shell is not an agent; the claude / codex executable is (Windows run, 48–62 "agents" for 16–18 claude.exe)', () => {
    for (const [image, c] of [
      ['bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe -c -l "source /c/Users/guest/.claude/shell-snapshots/snapshot-bash-1760000000000-abc.sh && eval \'git status\' \\< /dev/null && pwd -P >| /tmp/claude-1a2b-cwd"'],
      ['zsh', '/bin/zsh -c -l source /Users/x/.claude/shell-snapshots/snapshot-zsh-1.sh && eval \'ls\''],
      ['cmd.exe', 'C:\\WINDOWS\\system32\\cmd.exe /d /s /c "C:\\Users\\guest\\.codex\\tmp\\run.cmd"'],
      ['node.exe', 'node C:\\Users\\guest\\.claude\\hooks\\hook-toast.js poll'],
    ]) expect(classifyCommand(c, image), c).not.toBe('agent')
    for (const [image, c] of [
      ['claude', 'claude --resume abc'],
      ['claude', 'claude'],
      ['claude.exe', 'C:\\Users\\guest\\.local\\bin\\claude.exe --resume 4b3488b1 --permission-mode auto'],
      ['claude.exe', '"C:\\Users\\guest\\.local\\bin\\claude.exe" --session-id 4b3488b1'],
      ['claude', '/Users/x/.local/bin/claude --session-id 4b3488b1'],
      ['codex', 'codex resume 019a'],
      ['codex.exe', 'C:\\Users\\guest\\AppData\\Roaming\\npm\\codex.exe'],
    ]) expect(classifyCommand(c, image), c).toBe('agent')
  })

  it('parses ps and etime, ranks by CPU then RSS, and resolves owners through the PTY shell', () => {
    const ps = [
      '  100     1  0.0  1000  01:00 /sbin/launchd',
      '  200   100 12.5 50000 1-02:03:04 /bin/zsh -l',
      '  300   200 95.0 400000 05:00 node /x/node_modules/.bin/vitest run',
      '  400   300 95.0 900000 04:59 /x/chrome-mac-arm64/Chromium --remote-debugging-port=1',
      '  500     1  3.0 10000 10 /usr/libexec/trustd',
    ].join('\n')
    const rows = parsePs(ps)
    expect(rows).toHaveLength(5)
    expect(rows[1]).toMatchObject({ pid: 200, ppid: 100, cpu: 12.5, rss: 50000 * 1024, ageSec: 86400 + 2 * 3600 + 3 * 60 + 4 })
    expect(parseEtime('10')).toBe(10); expect(parseEtime('05:00')).toBe(300); expect(parseEtime('1-00:00:01')).toBe(86401)
    const owned = attachOwners(rows, new Map([[200, { paneId: 'p1', tabId: 't1', title: 'harness pane' }]]))
    expect(owned.find((p) => p.pid === 400)!.owner).toEqual({ paneId: 'p1', tabId: 't1', title: 'harness pane' })
    expect(owned.find((p) => p.pid === 500)!.owner).toBeNull()
    const top = topOffenders(owned.map((p) => ({ ...p, cls: classifyCommand(p.command) })), 2)
    expect(top.map((p) => p.pid)).toEqual([400, 300]) // equal CPU: the bigger RSS first
    expect(describeOffender(top[0])).toMatch(/^chromium · Chromium --remote-debugging-port=1 · pid 400 · 95% CPU · 879 MB · 5m · pane “harness pane”$/)
    expect(describeOffender(owned.find((p) => p.pid === 500)! as never)).toMatch(/outside Workspace$/)
    expect(describeOffender({ pid: 1, ppid: 0, cpu: 134, rss: 590 * 1024 ** 2, ageSec: 7200, cls: 'electron', owner: null, command: '/Applications/Hormesis Workspace.app/Contents/Frameworks/Hormesis Workspace Helper (Renderer).app/Contents/MacOS/Hormesis Workspace Helper (Renderer) --type=renderer --lang=en' }))
      .toBe('electron · Hormesis Workspace Helper (Renderer) --type=renderer --l · pid 1 · 134% CPU · 590 MB · 2h · Workspace itself')
  })

  it('shortCommand keeps the readable name of a bundle and what a node script ran', () => {
    expect(shortCommand('/x/node_modules/.bin/node /x/node_modules/.bin/vitest run src/main --maxWorkers=1')).toBe('node vitest run src/main --maxWorkers=1')
    expect(shortCommand('com.apple.Virtualization.VirtualMachine')).toBe('com.apple.Virtualization.VirtualMachine')
    expect(shortCommand('/Users/x/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing --headless --remote-debugging-port=9222')).toBe('Google Chrome for Testing --headless --remote-debugging-')
    expect(shortCommand('claude --session-id 4b3488b1 --permission-mode auto')).toBe('claude --session-id 4b3488b1 --permission-mode auto')
  })

  it('refuses harness and test commands, not agents or plain shells', () => {
    for (const c of ['npx vitest run src/x', 'node_modules/.bin/electron scripts/perf/typing-harness/main.cjs', 'npx tsc --noEmit -p tsconfig.json', 'npx playwright test', 'npm test', 'npm run dist:founder', 'npx electron-vite build']) expect(HARNESS_COMMAND.test(c), c).toBe(true)
    for (const c of ['claude', 'claude --resume abc', 'codex', 'git status', 'ls', undefined as unknown as string]) expect(HARNESS_COMMAND.test(String(c)), String(c)).toBe(false)
  })
})
