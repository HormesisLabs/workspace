import { visibleAgentStatus, AVAILABILITY_LABEL } from '../../shared/agent-visible-status'
import { describe, it, expect, vi } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// pty-manager imports electron + node-pty + several Mac services; stub
// them so the module can be imported under vitest's Node environment
// just to reach the pure `isLoginCapableShell` helper.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  // Rich enough for create(): each spawn yields an inspectable fake so tests
  // can assert what was typed into the PTY and when.
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = {
        pid: 4242,
        write: vi.fn(),
        onData: vi.fn(),
        onExit: vi.fn(),
        resize: vi.fn(),
        kill: vi.fn(),
      }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
const ptyInstances = (nodePty as unknown as { __ptyInstances: Array<{ write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }> })
  .__ptyInstances
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./accounts/folder-trust', () => ({ prepareFolderTrust: vi.fn(), claudeStartFolder: (i: { cwd: string }) => i.cwd, codexRestrictedFolders: () => [] }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({
  getColorScheme: () => 'dark',
  colorfgbgFor: () => '15;0',
}))
// The readiness gate's ground-truth signal: does the agent own the tty's
// FOREGROUND process group (the kernel's input-routing answer)? Tests flip
// the mock to simulate the shell vs the agent holding the terminal.
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async (_pid: number, _agent: 'claude' | 'codex') => false)
  return {
    agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
    findClaudeDescendantPid: vi.fn(async () => null),
    findAgentDescendantPid: vi.fn(async () => null),
    agentOwnsForeground,
    // The gate reads ownership WITH its observation time; tests drive the
    // ownership answer through agentOwnsForeground and observe it "now".
    agentForegroundObservation: vi.fn(async (pid: number, agent: 'claude' | 'codex') => ({
      owned: await agentOwnsForeground(pid, agent),
      takenAt: Date.now(),
    })),
  }
})
import { agentOwnsForeground } from './claude-discovery'
const fgMock = vi.mocked(agentOwnsForeground)
vi.mock('../../shared/claude', async (importOriginal) => ({
  // Real module (create() uses its pure helpers, e.g. isFreshClaudeStart /
  // injectClaudeSessionId), with only the env-dependent bits stubbed.
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { CLEAN_START_PREFIX } from '../../shared/claude'
import { LAUNCH_SENTINEL } from '../../shared/launch-sentinel'
import { isLoginCapableShell, ptyManager, PTYManager, ShuttingDownError, validGeometry, SPAWN_DEFAULT_COLS, SPAWN_DEFAULT_ROWS } from './pty-manager'

describe('isLoginCapableShell', () => {
  // Locks down the decision table for the PTY spawn-args branch. The
  // wrong answer here is what caused railway / gh / ripgrep / every
  // brew-installed binary to be missing from PATH in HW panes (HW spawn
  // skipped /etc/zprofile because the shell wasn't a login shell).

  it('matches zsh / bash / sh by absolute path', () => {
    expect(isLoginCapableShell('/bin/zsh')).toBe(true)
    expect(isLoginCapableShell('/bin/bash')).toBe(true)
    expect(isLoginCapableShell('/bin/sh')).toBe(true)
    expect(isLoginCapableShell('/opt/homebrew/bin/bash')).toBe(true)
    expect(isLoginCapableShell('/usr/local/bin/zsh')).toBe(true)
  })

  it('matches bare basenames', () => {
    expect(isLoginCapableShell('zsh')).toBe(true)
    expect(isLoginCapableShell('bash')).toBe(true)
    expect(isLoginCapableShell('sh')).toBe(true)
  })

  it('matches the leading-dash login-shell convention (argv[0] = "-zsh")', () => {
    // Some terminal emulators / loginprocesses prefix the shell name
    // with `-` to signal "this is a login shell." Match it.
    expect(isLoginCapableShell('-zsh')).toBe(true)
    expect(isLoginCapableShell('-bash')).toBe(true)
  })

  it('rejects shells that do not accept `-l`', () => {
    // fish uses `--login` (long form); -l means "list completions" or
    // similar in fish, so passing it would break things.
    expect(isLoginCapableShell('/usr/local/bin/fish')).toBe(false)
    expect(isLoginCapableShell('fish')).toBe(false)
    // nushell uses different flags entirely.
    expect(isLoginCapableShell('/opt/homebrew/bin/nu')).toBe(false)
    expect(isLoginCapableShell('nu')).toBe(false)
  })

  it('rejects Windows shells (no login concept)', () => {
    expect(isLoginCapableShell('cmd.exe')).toBe(false)
    expect(isLoginCapableShell('C:\\Windows\\System32\\cmd.exe')).toBe(false)
    expect(isLoginCapableShell('powershell.exe')).toBe(false)
    expect(isLoginCapableShell('pwsh.exe')).toBe(false)
  })

  it('rejects arbitrary user commands (e.g. opts.shell = "claude")', () => {
    // Callers can pass any binary as the PTY command; only the known
    // shells get `-l`. Everything else gets empty args.
    expect(isLoginCapableShell('claude')).toBe(false)
    expect(isLoginCapableShell('/usr/local/bin/claude')).toBe(false)
    expect(isLoginCapableShell('node')).toBe(false)
    expect(isLoginCapableShell('python3')).toBe(false)
  })

  it('rejects empty / weird input gracefully', () => {
    expect(isLoginCapableShell('')).toBe(false)
    expect(isLoginCapableShell('/')).toBe(false)
    expect(isLoginCapableShell('zshrc')).toBe(false) // substring trap
    expect(isLoginCapableShell('bashed')).toBe(false)
  })
})

describe('typeSubmit (agent → pane input)', () => {
  // Locks the two-phase write that makes agent-to-agent briefs actually
  // SUBMIT. Writing `prompt + '\n'` in one chunk leaves the text sitting
  // in claude's composer (paste detection eats the glued newline); the
  // fix is body first, then a lone '\r' in its own write after the paste
  // window closes. If someone "simplifies" this back to one write, these
  // fail.

  function injectFakeSession(id: string): string[] {
    const writes: string[] = []
    const fake = { pty: { write: (d: string) => writes.push(d) } }
    ;(ptyManager as unknown as { sessions: Map<string, unknown> }).sessions.set(id, fake)
    return writes
  }
  function removeFakeSession(id: string): void {
    ;(ptyManager as unknown as { sessions: Map<string, unknown> }).sessions.delete(id)
  }

  it('writes the body immediately and the \\r as a separate delayed write', () => {
    vi.useFakeTimers()
    const writes = injectFakeSession('s1')
    try {
      ptyManager.typeSubmit('s1', 'review the PR')
      expect(writes).toEqual(['review the PR'])       // no glued newline
      vi.advanceTimersByTime(250)
      expect(writes).toEqual(['review the PR', '\r']) // discrete Enter
    } finally {
      removeFakeSession('s1')
      vi.useRealTimers()
    }
  })

  it('strips trailing newlines from the body (they would be blank composer lines)', () => {
    vi.useFakeTimers()
    const writes = injectFakeSession('s2')
    try {
      ptyManager.typeSubmit('s2', 'do the thing\n\n')
      expect(writes).toEqual(['do the thing'])
      vi.advanceTimersByTime(250)
      expect(writes).toEqual(['do the thing', '\r'])
    } finally {
      removeFakeSession('s2')
      vi.useRealTimers()
    }
  })

  it('keeps INTERIOR newlines (multi-line briefs paste as multi-line)', () => {
    vi.useFakeTimers()
    const writes = injectFakeSession('s3')
    try {
      ptyManager.typeSubmit('s3', 'line one\nline two')
      expect(writes).toEqual(['line one\nline two'])
      vi.advanceTimersByTime(250) // finish the delivery: nothing is left waiting for s3
      expect(writes).toEqual(['line one\nline two', '\r'])
    } finally {
      removeFakeSession('s3')
      vi.useRealTimers()
    }
  })

  it('throws on an unknown session (caller surfaces the 500)', () => {
    expect(() => ptyManager.typeSubmit('nope', 'x')).toThrow(/no PTY session/)
  })

  it('types into an explicit shell pane immediately — no readiness gate (#91 is agent-only)', () => {
    vi.useFakeTimers()
    const writes: string[] = []
    const fake = { kind: 'shell', pty: { write: (d: string) => writes.push(d) } }
    ;(ptyManager as unknown as { sessions: Map<string, unknown> }).sessions.set('sh1', fake)
    try {
      void ptyManager.typeSubmit('sh1', 'ls -la')
      expect(writes).toEqual(['ls -la']) // typing into a shell is the point there
      vi.advanceTimersByTime(250)
      expect(writes).toEqual(['ls -la', '\r'])
    } finally {
      removeFakeSession('sh1')
      vi.useRealTimers()
    }
  })

  it('survives the pane dying between body and Enter', () => {
    vi.useFakeTimers()
    injectFakeSession('s4')
    try {
      ptyManager.typeSubmit('s4', 'hello')
      removeFakeSession('s4') // pane closes before the delayed \r fires
      expect(() => vi.advanceTimersByTime(250)).not.toThrow()
    } finally {
      vi.useRealTimers()
    }
  })

  // Readiness gate (#91): a brief queued the instant after spawn must NOT be
  // typed into a still-booting agent pane — before the agent's readline is
  // live, bytes land in the still-active SHELL and can execute there. Input
  // is PARKED until the pane is provably ready (agent process alive + TUI
  // painted + boot output settled) and REJECTED, undelivered, if readiness
  // never arrives. If someone drops the gate and types immediately, the
  // park assertions fail.
  // Agent panes get their brief as one bracketed paste (WS-023).
  const pasted = (text: string): string => `\x1b[200~${text}\x1b[201~`
  function injectFakeClaudeSession(
    id: string,
    opts: { painted?: boolean } = {},
  ): string[] {
    const writes: string[] = []
    const now = Date.now()
    const fake = {
      kind: 'claude',
      pty: { write: (d: string) => writes.push(d), pid: 12345 },
      lastOutputAt: now, // "just printed" → not settled yet
      spawnedAt: now - 1000, // past INPUT_MIN_BOOT_MS
      sawAgentPaint: opts.painted ?? true,
      // The agent's TUI already turned bracketed paste on (founder.139 gate).
      agentPasteModeOn: true,
      agentPasteModeChangedAt: now - 1000,
    }
    ;(ptyManager as unknown as { sessions: Map<string, unknown> }).sessions.set(id, fake)
    return writes
  }

  it('parks input into a fresh claude pane, delivering once the agent is ready', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(true) // the agent owns the terminal
    const writes = injectFakeClaudeSession('c1')
    try {
      const delivered = vi.fn()
      void ptyManager.typeSubmit('c1', 'the brief').then(delivered)
      await vi.advanceTimersByTimeAsync(300) // still inside the settle window
      expect(writes).toEqual([]) // held back — nothing typed into a booting pane
      await vi.advanceTimersByTimeAsync(300) // output stayed quiet past INPUT_SETTLE_MS
      expect(writes).toEqual([pasted('the brief')]) // now flushed
      expect(delivered).not.toHaveBeenCalled() // typed, not yet submitted
      await vi.advanceTimersByTimeAsync(500) // 278 r3: + the composer evidence, read twice 150 ms apart
      expect(writes).toEqual([pasted('the brief'), '\r']) // discrete Enter follows
      expect(delivered).toHaveBeenCalled() // the caller's await resolves on the Enter
    } finally {
      removeFakeSession('c1')
      vi.useRealTimers()
    }
  })

  it('keeps input parked while the SHELL owns the foreground — settle alone is not enough', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(false) // bare shell holds the terminal: claude never started (yet)
    const writes = injectFakeClaudeSession('c2')
    try {
      void ptyManager.typeSubmit('c2', 'the brief').catch(() => {})
      await vi.advanceTimersByTimeAsync(3000) // long past the settle window
      expect(writes).toEqual([]) // still parked — the shell never sees the brief
      // The agent finally comes up (autoCommand fired late).
      fgMock.mockResolvedValue(true)
      await vi.advanceTimersByTimeAsync(2000) // past the liveness cache + a poll
      expect(writes).toEqual([pasted('the brief'), '\r']) // delivered, with its discrete Enter
    } finally {
      removeFakeSession('c2')
      vi.useRealTimers()
    }
  })

  it('rejects after the bounded wait when the agent never becomes ready — nothing typed', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(false) // the agent never takes the terminal
    const writes = injectFakeClaudeSession('c3')
    try {
      let err: Error | null = null
      ptyManager.typeSubmit('c3', 'the brief').catch((e: Error) => {
        err = e
      })
      await vi.advanceTimersByTimeAsync(59_000)
      expect(err).toBeNull() // still waiting inside the bounded window
      await vi.advanceTimersByTimeAsync(2_000)
      expect(err).not.toBeNull()
      expect(String(err)).toMatch(/agent never became ready — input not delivered/)
      expect(writes).toEqual([]) // the brief never touched the PTY
      // inputReady must NOT be set — a retry after claude boots should park
      // afresh (and succeed), not write into the shell instantly.
      const s = (
        ptyManager as unknown as { sessions: Map<string, { inputReady?: boolean }> }
      ).sessions.get('c3')!
      expect(s.inputReady).toBeUndefined()
    } finally {
      removeFakeSession('c3')
      vi.useRealTimers()
    }
  })

  it('delivers two parked briefs in order, each with its own discrete Enter', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(true)
    const writes = injectFakeClaudeSession('c4')
    try {
      void ptyManager.typeSubmit('c4', 'first brief')
      void ptyManager.typeSubmit('c4', 'second brief')
      await vi.advanceTimersByTimeAsync(300)
      expect(writes).toEqual([]) // both parked
      // Settle passes → both flush on the pane's delivery chain, the second
      // body only after the first Enter plus INPUT_FLUSH_SPACING_MS.
      await vi.advanceTimersByTimeAsync(1500)
      expect(writes).toEqual([pasted('first brief'), '\r', pasted('second brief'), '\r'])
    } finally {
      removeFakeSession('c4')
      vi.useRealTimers()
    }
  })

  it('delivers to a WORKING agent whose spinner never lets output settle (ownership maturity)', async () => {
    // The first cut only admitted panes through boot settle — and a working
    // claude repaints its spinner continuously, so busy agents NEVER settled
    // and every queueInput to them timed out. Readiness's second entrance:
    // an agent process continuously alive for a few seconds is reading stdin
    // whatever its output does. If someone removes the maturity path, this
    // starves again and fails.
    vi.useFakeTimers()
    fgMock.mockResolvedValue(true)
    const writes = injectFakeClaudeSession('c7')
    const s = (
      ptyManager as unknown as {
        sessions: Map<string, { lastOutputAt: number; agentFgFirstOwnedAt?: number }>
      }
    ).sessions.get('c7')!
    s.agentFgFirstOwnedAt = Date.now() - 10_000 // long-tenured agent, mid-task
    const spinner = setInterval(() => {
      s.lastOutputAt = Date.now() // output never quiet for INPUT_SETTLE_MS
    }, 100)
    try {
      const delivered = vi.fn()
      void ptyManager.typeSubmit('c7', 'status?').then(delivered)
      await vi.advanceTimersByTimeAsync(800) // a couple of polls — settle can never pass (278 r3: + 150 ms evidence)
      expect(delivered).toHaveBeenCalled()
      expect(writes[0]).toBe(pasted('status?')) // queued into the busy agent's composer
    } finally {
      clearInterval(spinner)
      removeFakeSession('c7')
      vi.useRealTimers()
    }
  })

  it('a fresh pane that never goes quiet still delivers once ownership matures (~2s)', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(true) // the agent takes the terminal promptly...
    const writes = injectFakeClaudeSession('c8')
    const s = (
      ptyManager as unknown as { sessions: Map<string, { lastOutputAt: number }> }
    ).sessions.get('c8')!
    const spinner = setInterval(() => {
      s.lastOutputAt = Date.now() // ...but streams from the start (busy resume)
    }, 100)
    try {
      void ptyManager.typeSubmit('c8', 'the brief')
      await vi.advanceTimersByTimeAsync(2000)
      expect(writes).toEqual([]) // not settled, not yet mature — still parked
      await vi.advanceTimersByTimeAsync(4500) // past INPUT_ALIVE_MATURITY_MS from first sighting
      expect(writes[0]).toBe(pasted('the brief'))
    } finally {
      clearInterval(spinner)
      removeFakeSession('c8')
      vi.useRealTimers()
    }
  })

  it('writes without parking once a claude pane is marked ready (steady-state queueInput)', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(true) // agent still holds the terminal
    const writes = injectFakeClaudeSession('c5')
    ;(
      ptyManager as unknown as { sessions: Map<string, { inputReady?: boolean }> }
    ).sessions.get('c5')!.inputReady = true
    try {
      const done = ptyManager.typeSubmit('c5', 'follow-up')
      await vi.advanceTimersByTimeAsync(0) // only the foreground re-check
      expect(writes).toEqual([pasted('follow-up')]) // no parking once ready (and verified alive)
      await vi.advanceTimersByTimeAsync(500) // 278 r3: + the composer evidence, read twice 150 ms apart
      expect(writes).toEqual([pasted('follow-up'), '\r'])
      await done // resolves once the Enter is sent
    } finally {
      removeFakeSession('c5')
      vi.useRealTimers()
    }
  })

  it('revokes readiness when the agent has EXITED — re-parks instead of typing into the shell', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(false) // claude quit; the shell holds the terminal again
    const writes = injectFakeClaudeSession('c6')
    const s = (
      ptyManager as unknown as { sessions: Map<string, { inputReady?: boolean }> }
    ).sessions.get('c6')!
    s.inputReady = true // pane WAS ready earlier in its life
    try {
      void ptyManager.typeSubmit('c6', 'the brief').catch(() => {})
      await vi.advanceTimersByTimeAsync(2000)
      expect(writes).toEqual([]) // the shell never sees the brief
      expect(s.inputReady).toBeUndefined() // readiness revoked, not sticky
      // The human restarts claude in the pane → parked input delivers.
      fgMock.mockResolvedValue(true)
      await vi.advanceTimersByTimeAsync(2000) // past the liveness cache + a poll
      expect(writes).toEqual([pasted('the brief'), '\r'])
    } finally {
      removeFakeSession('c6')
      vi.useRealTimers()
    }
  })
})

describe('autoCommand firing — a spawned agent must start WITHOUT the renderer', () => {
  // The reported failure: an agent spawned by another agent (POST /api/panes)
  // sat at a bare shell until the human clicked its tab. The guarantee locked
  // here: a NON-deferred autoCommand types itself ~250ms after spawn, from
  // MAIN, with no renderer mount, focus, or subscriber involved. Deferral is
  // the RESTORE path's opt-in (the reprint needs a subscriber), never the
  // default — if someone makes deferAutoCommand implicit for agent-spawned
  // panes, the first assertion fails.

  it('types a non-deferred autoCommand shortly after spawn, unprompted', () => {
    vi.useFakeTimers()
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude' })
    const pty = ptyInstances[ptyInstances.length - 1]
    try {
      expect(pty.write).not.toHaveBeenCalled() // a beat for the shell prompt first
      vi.advanceTimersByTime(300)
      const typed = pty.write.mock.calls.map((c) => String(c[0]))
      // ^U first: wipes any junk (e.g. a replay-triggered DA response) from
      // the shell's line buffer so the command can't concatenate with it.
      // (A fresh start then clears the screen before the agent: shared/claude CLEAN_START_PREFIX.)
      // …typed with a leading space so it stays out of the user's history (first run r5).
      // 439: …with the pane-token file prefix between the clean-start prefix and the command.
      expect(typed.some((t) => t.replace(/HORMESIS_PANE_TOKEN_FILE=[A-Za-z0-9_./-]+ /, '').startsWith(`\x15 ${LAUNCH_SENTINEL}${CLEAN_START_PREFIX} claude`))).toBe(true)
      expect(typed.join('')).toContain('--permission-mode auto')
      expect(typed.join('')).toMatch(/--session-id [a-f0-9-]{36}/)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('holds a DEFERRED autoCommand until the trigger, then fires it', () => {
    vi.useFakeTimers()
    const id = ptyManager.create({
      cwd: process.cwd(),
      kind: 'claude',
      autoCommand: 'claude --resume abc',
      deferAutoCommand: true,
    })
    const pty = ptyInstances[ptyInstances.length - 1]
    try {
      vi.advanceTimersByTime(5000)
      expect(pty.write).not.toHaveBeenCalled() // restore path: wait for a subscriber
      expect(ptyManager.triggerDeferredAutoCommand(id)).toBe(true)
      vi.advanceTimersByTime(300)
      const typed = pty.write.mock.calls.map((c) => String(c[0]))
      expect(typed.some((t) => t.includes('claude --resume abc'))).toBe(true)
      expect(ptyManager.triggerDeferredAutoCommand(id)).toBe(false) // fires once
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })
})

describe('working means the AGENT worked — echo is not work', () => {
  // The report: "I'm typing and it shows up as running." Keystroke echo and
  // composer repaints are PTY output, and the classifier read any recent
  // output as the agent being busy. Output within ECHO_GRACE_MS of a human
  // keystroke is now attributed to the keystroke; only output clear of that
  // window counts as the agent doing something.
  it('typing lights nothing up; the agent responding does; silence decays it', async () => {
    vi.useFakeTimers()
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    const pty = ptyInstances[ptyInstances.length - 1]
    const onData = pty.onData.mock.calls[0][0] as (d: string) => void
    try {
      // Boot paint: the pane is STARTING, not working — a fleet of resume
      // reprints reading as "working" is what made the tally flap 40→15→40.
      onData('╭ composer ╮')
      expect(ptyManager.getAgentStates()[id]).toBe('starting')
      await vi.advanceTimersByTimeAsync(2500) // boot render settles → idle
      expect(ptyManager.getAgentStates()[id]).toBe('idle')

      // The human types; the echo lands milliseconds later. NOT working.
      ptyManager.write(id, 'h')
      await vi.advanceTimersByTimeAsync(10)
      onData('h')
      expect(ptyManager.getAgentStates()[id]).not.toBe('working')

      // The agent answers — output well clear of the last keystroke.
      await vi.advanceTimersByTimeAsync(800)
      onData('thinking about it…')
      expect(ptyManager.getAgentStates()[id]).toBe('working')

      // …and the response ending decays back to idle within the busy window.
      await vi.advanceTimersByTimeAsync(2500)
      expect(ptyManager.getAgentStates()[id]).toBe('idle')
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('a QUEUED brief (typeSubmit) still counts as agent work when the agent reacts', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(true)
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    const pty = ptyInstances[ptyInstances.length - 1]
    const onData = pty.onData.mock.calls[0][0] as (d: string) => void
    let brief: Promise<void> | undefined
    try {
      onData('╭ composer ╮')
      await vi.advanceTimersByTimeAsync(2500)
      // The renderer's 2s state poll observes the quiet gap and latches the
      // boot-settle (same as production).
      expect(ptyManager.getAgentStates()[id]).toBe('idle')
      // An agent-to-agent brief goes through typeSubmit, NOT write() — the
      // output it provokes is the receiving agent starting work.
      brief = ptyManager.typeSubmit(id, 'brief')
      brief.catch(() => {}) // asserted below, once the pane is gone
      await vi.advanceTimersByTimeAsync(1200)
      onData('on it — reading the repo')
      expect(ptyManager.getAgentStates()[id]).toBe('working')
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
    // Its Enter never went out before the pane closed: the sender is told.
    await expect(brief).rejects.toThrow(/closed or was replaced before delivery/)
  })
})

describe('suspended-to-journal panes (the live-agent budget)', () => {
  // A suspended pane is a bare shell holding a deferred `claude --resume`.
  // The invariant: the renderer's MOUNT trigger must not revive it (or the
  // budget holds for exactly one render), while REVEAL and QUEUED INPUT must.

  it('the mount trigger cannot revive a suspended pane; revealing it can', () => {
    vi.useFakeTimers()
    const id = ptyManager.create({
      cwd: process.cwd(),
      kind: 'claude',
      autoCommand: 'claude --resume abc',
      deferAutoCommand: true,
    })
    const pty = ptyInstances[ptyInstances.length - 1]
    try {
      ptyManager.markSuspended(id)
      // The renderer re-subscribes and fires its usual mount trigger — refused.
      expect(ptyManager.triggerDeferredAutoCommand(id)).toBe(false)
      vi.advanceTimersByTime(1000)
      expect(pty.write).not.toHaveBeenCalled()
      // The human reveals the pane — that IS the wake gesture.
      ptyManager.setSessionVisible(id, true)
      vi.advanceTimersByTime(400)
      const typed = pty.write.mock.calls.map((c) => String(c[0]))
      expect(typed.some((t) => t.includes('claude --resume abc'))).toBe(true)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('queued input wakes a suspended pane, then parks for the resumed session\'s hook: never typed, even once the agent owns the tty (330)', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(false) // still a bare shell while claude boots
    const id = ptyManager.create({
      cwd: process.cwd(),
      kind: 'claude',
      autoCommand: 'claude --resume abc',
      deferAutoCommand: true,
    })
    const pty = ptyInstances[ptyInstances.length - 1]
    try {
      ptyManager.markSuspended(id)
      void ptyManager.typeSubmit(id, 'the brief').catch(() => {})
      await vi.advanceTimersByTimeAsync(400)
      const typed = () => pty.write.mock.calls.map((c) => String(c[0]))
      // The wake fired the resume — but the BRIEF is parked, not typed.
      expect(typed().some((t) => t.includes('claude --resume abc'))).toBe(true)
      expect(typed().some((t) => t.includes('the brief'))).toBe(false)
      // Claude comes up, takes the terminal and turns on its input mode: before 330 the parked brief was TYPED here
      // (324 soak E). It now waits for the resumed session's SessionStart(resume) poll (pty-manager-resume-wake.330).
      fgMock.mockResolvedValue(true)
      ;(pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
      await vi.advanceTimersByTimeAsync(3000)
      expect(typed().some((t) => t.includes('the brief'))).toBe(false)
      expect(ptyManager.getInboxItems(id)).toMatchObject([{ text: 'the brief', viaHook: true }])
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })
})

describe('shutdownAll — quit must outlive the last PTY callback', () => {
  // node-pty's exit watcher delivers via ThreadSafeFunction; an exit still in
  // flight when Electron frees the JS env aborts the app (Napi::Error::
  // ThrowAsJavaScriptException → std::terminate → SIGABRT: 2026-08-01, and
  // 2026-10-01/02 on release259/260 — 293). shutdownAll must drain every
  // spawned PTY's exit while JS is alive. Each test uses its own manager: quit
  // is one-way (every callback goes quiet), and other tests' fakes never exit.
  type FakePty = { kill: ReturnType<typeof vi.fn>; onExit: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
  const exitOf = (pty: FakePty) => pty.onExit.mock.calls[0][0] as (e: { exitCode: number }) => void

  function wireExitOn(pty: FakePty, signals: Array<string | undefined>, delayMs: number) {
    pty.kill.mockImplementation((sig?: string) => {
      if (signals.includes(sig)) setTimeout(() => exitOf(pty)({ exitCode: 0 }), delayMs)
    })
  }
  const spawnOn = (mgr: PTYManager) => {
    const id = mgr.create({ cwd: process.cwd(), kind: 'shell' })
    return { id, pty: ptyInstances[ptyInstances.length - 1] as unknown as FakePty }
  }
  const sessionsOf = (mgr: PTYManager) => (mgr as unknown as { sessions: Map<string, unknown> }).sessions

  it('waits for every pane to actually deliver its exit before resolving', async () => {
    vi.useFakeTimers()
    const { BrowserWindow } = await import('electron')
    const send = vi.fn()
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([{ webContents: { send } }] as never)
    try {
      const mgr = new PTYManager()
      const a = spawnOn(mgr)
      const b = spawnOn(mgr)
      wireExitOn(a.pty, ['SIGHUP'], 20)
      wireExitOn(b.pty, ['SIGHUP'], 40)
      const done = vi.fn()
      void mgr.shutdownAll(3000).then(done)
      await vi.advanceTimersByTimeAsync(10)
      expect(done).not.toHaveBeenCalled() // exits still in flight
      await vi.advanceTimersByTimeAsync(300) // exits (≤40ms) + the drain beat
      expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 2, exitedOnHup: 2, exitedOnKill: 0, stragglers: [] }))
      expect(send.mock.calls.filter(([channel]) => channel === 'terminal:exit')).toHaveLength(0)
      expect(sessionsOf(mgr).size).toBe(0)
    } finally {
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([])
      vi.useRealTimers()
    }
  })

  it('293: a child that ignores SIGHUP is SIGKILLed, and quit still waits for its exit', async () => {
    vi.useFakeTimers()
    try {
      const mgr = new PTYManager()
      const { pty } = spawnOn(mgr)
      wireExitOn(pty, ['SIGKILL'], 30) // an agent that traps the hangup
      const done = vi.fn()
      void mgr.shutdownAll(1000).then(done)
      const sigkills = () => pty.kill.mock.calls.filter(([sig]) => sig === 'SIGKILL').length
      await vi.advanceTimersByTimeAsync(990)
      expect(pty.kill).toHaveBeenCalled() // the hangup went out…
      expect(sigkills()).toBe(0) // …and the child got its grace
      await vi.advanceTimersByTimeAsync(20) // HUP grace over → SIGKILL
      expect(sigkills()).toBe(1)
      expect(done).not.toHaveBeenCalled() // its exit has not delivered yet
      await vi.advanceTimersByTimeAsync(200)
      expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 1, exitedOnHup: 0, exitedOnKill: 1, stragglers: [] }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('293: a pane closed just before quit is still waited for — kill() drops it from sessions, not from the drain', async () => {
    vi.useFakeTimers()
    try {
      const mgr = new PTYManager()
      const closed = spawnOn(mgr)
      closed.pty.kill.mockImplementation(() => {}) // the close's SIGHUP: this child is slow to go
      mgr.kill(closed.id)
      expect(sessionsOf(mgr).has(closed.id)).toBe(false)
      wireExitOn(closed.pty, ['SIGKILL'], 10)
      const done = vi.fn()
      void mgr.shutdownAll(500).then(done)
      await vi.advanceTimersByTimeAsync(400)
      expect(done).not.toHaveBeenCalled() // its exit has not delivered
      await vi.advanceTimersByTimeAsync(300)
      // F1: exactly one hangup (the close's), then the drain's SIGKILL — never a second SIGHUP into its shutdown.
      expect(closed.pty.kill.mock.calls).toEqual([[], ['SIGKILL']])
      expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 1, exitedOnKill: 1, stragglers: [] }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('293: once quit begins, late output and the exit reach neither the renderer nor the journal', async () => {
    vi.useFakeTimers()
    const { BrowserWindow } = await import('electron')
    const send = vi.fn()
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([{ webContents: { send } }] as never)
    try {
      const mgr = new PTYManager()
      const { pty } = spawnOn(mgr)
      const onData = pty.onData.mock.calls[0][0] as (d: string) => void
      pty.kill.mockImplementation(() => {
        // Output and the exit both arrive after quit began.
        onData('late output\r\n')
        setTimeout(() => exitOf(pty)({ exitCode: 0 }), 5)
      })
      const done = vi.fn()
      void mgr.shutdownAll(200).then(done)
      await vi.advanceTimersByTimeAsync(500)
      expect(send).not.toHaveBeenCalled()
      expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 1, exitedOnHup: 1 }))
    } finally {
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([])
      vi.useRealTimers()
    }
  })

  it('F2: once quit has begun, create() refuses — a terminal spawned during the drain would outlive it', async () => {
    vi.useFakeTimers()
    try {
      const mgr = new PTYManager()
      const { pty } = spawnOn(mgr)
      wireExitOn(pty, ['SIGHUP'], 300)
      const before = ptyInstances.length
      const quitting = mgr.shutdownAll(1000)
      await vi.advanceTimersByTimeAsync(10) // the drain has begun; the pane's exit is still in flight
      expect(() => mgr.create({ cwd: process.cwd(), kind: 'shell' })).toThrow(ShuttingDownError)
      expect(ptyInstances.length).toBe(before) // nothing was spawned
      await vi.advanceTimersByTimeAsync(600)
      await expect(quitting).resolves.toMatchObject({ total: 1, rounds: 1, stragglers: [] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a wedged child cannot stall quit past the grace bounds', async () => {
    vi.useFakeTimers()
    try {
      const mgr = new PTYManager()
      const { pty } = spawnOn(mgr)
      // kill() does nothing — the child never exits, no callback ever comes, not even for SIGKILL.
      const done = vi.fn()
      void mgr.shutdownAll(500).then(done)
      await vi.advanceTimersByTimeAsync(1000)
      expect(done).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200) // HUP grace (500) + KILL grace (500) + drain beat (120)
      expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 1, stragglers: [4242] }))
      expect(pty.kill).toHaveBeenLastCalledWith('SIGKILL')
      expect(sessionsOf(mgr).size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('spawn geometry', () => {
  // A global "size of whichever pane resized last" is a PREDICTION about one
  // pane made from another pane's data — wrong by construction, and it
  // corrupted scrollback by making claude --resume lay out at the wrong width.
  it('accepts only sizes worth spawning at', () => {
    expect(validGeometry(120)).toBe(true)
    expect(validGeometry(2)).toBe(true)
    expect(validGeometry(1)).toBe(false) // degenerate mid-transition frame
    expect(validGeometry(0)).toBe(false)
    expect(validGeometry(-5)).toBe(false)
    expect(validGeometry(NaN)).toBe(false)
    expect(validGeometry(undefined)).toBe(false)
  })

  it('falls back to the classic 80x24, never to another pane size', () => {
    expect(SPAWN_DEFAULT_COLS).toBe(80)
    expect(SPAWN_DEFAULT_ROWS).toBe(24)
  })
})

/**
 * #93 — an agent that ends its turn ASKING you something must not read as
 * "done". End to end through the real manager: hook state in, pane state out.
 *
 * The whole chain in production is
 *   Claude Stop hook → hook-toast.js (ships last_assistant_message)
 *   → /api/toast (finalMessageAsksQuestion) → setAgentHookState(…, asked)
 *   → getAgentStates() → the sidebar dot and the status-bar tally.
 * This covers the second half; agent-question.test.ts covers the classifier.
 */
describe('awaiting: a turn that ended on a question', () => {
  /** Boot a claude pane and settle it to `idle`, the state before any hook. */
  async function settledClaudePane(): Promise<{ id: string; onData: (d: string) => void }> {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    const pty = ptyInstances[ptyInstances.length - 1] as unknown as {
      onData: { mock: { calls: Array<[(d: string) => void]> } }
    }
    const onData = pty.onData.mock.calls[0][0]
    onData(COMPOSER_PAINT)
    await vi.advanceTimersByTimeAsync(2500)
    expect(ptyManager.getAgentStates()[id]).toBe('idle')
    return { id, onData }
  }

  it('a Stop that asked a question shows AWAITING, not idle', async () => {
    vi.useFakeTimers()
    const { id } = await settledClaudePane()
    try {
      ptyManager.setAgentHookState(id, 'stop', undefined, true)
      expect(ptyManager.getAgentStates()[id]).toBe('awaiting')
      expect(ptyManager.getAgentStateCounts().awaiting).toBe(1)
      expect(ptyManager.getAgentStateCounts().blocked).toBe(0)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('a Stop that did NOT ask anything stays idle — no flag on completed work', async () => {
    vi.useFakeTimers()
    const { id } = await settledClaudePane()
    try {
      ptyManager.setAgentHookState(id, 'stop', undefined, false)
      expect(ptyManager.getAgentStates()[id]).toBe('idle')
      expect(ptyManager.getAgentStateCounts().awaiting).toBe(0)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('typing the answer clears it immediately', async () => {
    vi.useFakeTimers()
    const { id } = await settledClaudePane()
    try {
      ptyManager.setAgentHookState(id, 'stop', undefined, true)
      expect(ptyManager.getAgentStates()[id]).toBe('awaiting')
      // A keystroke IS the answer — the amber dot must not outlive it.
      ptyManager.write(id, 's')
      expect(ptyManager.getAgentStates()[id]).not.toBe('awaiting')
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  // THE HARD CONSTRAINT (#93): the ~60s idle nudge fires for EVERY parked
  // agent. It must still not mark anything blocked — and, just as important,
  // it must not silently clear a real question that arrived a minute earlier.
  it('the 60s idle nudge neither blocks the pane nor erases the question', async () => {
    vi.useFakeTimers()
    const { id } = await settledClaudePane()
    try {
      ptyManager.setAgentHookState(id, 'stop', undefined, true)
      await vi.advanceTimersByTimeAsync(60_000)
      ptyManager.setAgentHookState(id, 'notification', 'Claude is waiting for your input')
      expect(ptyManager.getAgentStates()[id]).toBe('awaiting')
      expect(ptyManager.getAgentStateCounts().blocked).toBe(0)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('the idle nudge alone — no question — still leaves the pane idle', async () => {
    vi.useFakeTimers()
    const { id } = await settledClaudePane()
    try {
      ptyManager.setAgentHookState(id, 'notification', 'Claude is waiting for your input')
      expect(ptyManager.getAgentStates()[id]).toBe('idle')
      expect(ptyManager.getAgentStateCounts()).toMatchObject({ blocked: 0, awaiting: 0 })
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('a permission prompt still blocks, exactly as before', async () => {
    vi.useFakeTimers()
    const { id } = await settledClaudePane()
    try {
      ptyManager.setAgentHookState(id, 'notification', 'Claude needs your permission to use Bash')
      expect(ptyManager.getAgentStates()[id]).toBe('blocked')
      expect(ptyManager.getAgentStateCounts().blocked).toBe(1)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('a permission prompt supersedes an unanswered question', async () => {
    vi.useFakeTimers()
    const { id } = await settledClaudePane()
    try {
      ptyManager.setAgentHookState(id, 'stop', undefined, true)
      ptyManager.setAgentHookState(id, 'notification', 'Claude needs your permission to use Bash')
      expect(ptyManager.getAgentStates()[id]).toBe('blocked')
      expect(ptyManager.getAgentStateCounts().awaiting).toBe(0)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  // The quit/close guard is about LOSING WORK. A turn that ended is not work
  // in flight, however much it wants an answer — so this must stay untouched.
  it('does NOT make the pane count as busy for the quit guard', async () => {
    vi.useFakeTimers()
    const { id } = await settledClaudePane()
    try {
      ptyManager.setAgentHookState(id, 'stop', undefined, true)
      expect(ptyManager.getBusyClaudeSessionIds([id])).toEqual([])
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })
})

/**
 * #94 — an agent that is visibly mid-turn must be COUNTED as working.
 *
 * Observed live: a pane reading `Vibing… (2m 50s · thinking with high effort)`
 * while the status bar said `0 blocked · 0 asked · 0 working · 49 idle`. Two
 * assumptions in the boot-settle gate did it, and both are pinned here:
 *
 *  1. It waited for a QUIET GAP in output. A working agent never gives one —
 *     it repaints its spinner in place several times a second for as long as
 *     the turn runs — so a pane briefed at spawn stayed 'starting' (tallied
 *     idle) for its entire turn.
 *  2. It waited for BOX-DRAWING characters. Claude's current UI emits none:
 *     a 12.8 MB journal of a pane that painted "esc to interrupt" 85 times
 *     contains zero of the four corners the detector looked for, so no claude
 *     pane could ever settle at all.
 *
 * The output below is therefore shaped like the real thing: repaint in place,
 * no newline, no box.
 */

/** One in-place spinner repaint, byte-shaped from a live journal: erase the
 *  line, jump the cursor, colour, glyph, elapsed time. No newline. No frame
 *  character anywhere. */
function spinnerRepaint(seconds: number): string {
  const glyph = ['✻', '✽', '✢'][seconds % 3]
  return (
    `\x1b[2K\x1b[1G\x1b[38;2;215;119;87m${glyph} Vibing… ` +
    `(${seconds}s · thinking with high effort · esc to interrupt)\x1b[39m`
  )
}

/** How Claude's current UI actually announces itself: a rule of upper-eighth
 *  blocks under the composer — the paint signal that replaced the corners. */
const COMPOSER_PAINT = `\x1b[38;2;177;185;249m${'▔'.repeat(78)}\x1b[39m`

describe('a thinking agent repaints in place — and that is WORK (#94)', () => {
  /** Spawn a claude pane whose ONLY output is the spinner, repainting every
   *  300 ms for `ms` — never a gap long enough to look like a settled boot. */
  async function spinningPane(ms: number): Promise<{ id: string; onData: (d: string) => void }> {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    const pty = ptyInstances[ptyInstances.length - 1] as unknown as {
      onData: { mock: { calls: Array<[(d: string) => void]> } }
    }
    const onData = pty.onData.mock.calls[0][0]
    onData(COMPOSER_PAINT) // its UI comes up, then the turn starts
    for (let t = 0; t < ms; t += 300) {
      onData(spinnerRepaint(Math.floor(t / 1000)))
      await vi.advanceTimersByTimeAsync(300)
    }
    return { id, onData }
  }

  it('counts a spinner-only pane as working — and the tally agrees with the list', async () => {
    vi.useFakeTimers()
    const { id } = await spinningPane(12_000) // ~3 minutes of Vibing, compressed
    try {
      const states = ptyManager.getAgentStates()
      expect(states[id]).toBe('working')
      // TERMINAL_AGENT_PANES' promise: a count can never disagree with the
      // list it summarises.
      const counts = ptyManager.getAgentStateCounts()
      expect(counts.running).toBe(Object.values(states).filter((s) => s === 'working').length)
      expect(counts.running).toBe(1)
      expect(counts.idle).toBe(0)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('a brief lands it in working at once, without waiting out the boot grace', async () => {
    vi.useFakeTimers()
    fgMock.mockResolvedValue(true) // the agent owns the terminal
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    const pty = ptyInstances[ptyInstances.length - 1] as unknown as {
      onData: { mock: { calls: Array<[(d: string) => void]> } }
    }
    const onData = pty.onData.mock.calls[0][0]
    try {
      onData('\x1b[?2004h' + COMPOSER_PAINT)
      await vi.advanceTimersByTimeAsync(1000) // the pane comes up at its composer
      void ptyManager.typeSubmit(id, 'the brief')
      await vi.advanceTimersByTimeAsync(2500) // readiness gate delivers it
      onData(spinnerRepaint(1)) // the agent starts thinking
      // Seconds in, not ten: delivered input ends the boot-reprint grace.
      expect(ptyManager.getAgentStates()[id]).toBe('working')
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('a pane quiet at its prompt still reads idle — silence is not work', async () => {
    vi.useFakeTimers()
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    const pty = ptyInstances[ptyInstances.length - 1] as unknown as {
      onData: { mock: { calls: Array<[(d: string) => void]> } }
    }
    const onData = pty.onData.mock.calls[0][0]
    try {
      onData(COMPOSER_PAINT) // painted, then nothing at all
      await vi.advanceTimersByTimeAsync(12_000)
      // 'idle', not 'starting': the composer rule IS the agent's paint. Before
      // it was recognised, every quiet claude pane read as forever-booting.
      expect(ptyManager.getAgentStates()[id]).toBe('idle')
      expect(ptyManager.getAgentStateCounts().running).toBe(0)
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('the spinner stops and it decays back to idle within the busy window', async () => {
    vi.useFakeTimers()
    const { id } = await spinningPane(12_000)
    try {
      expect(ptyManager.getAgentStates()[id]).toBe('working')
      await vi.advanceTimersByTimeAsync(2500) // turn over, output stops
      expect(ptyManager.getAgentStates()[id]).toBe('idle')
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('BLOCKED outranks a live spinner — a permission prompt is not "working"', async () => {
    vi.useFakeTimers()
    const { id, onData } = await spinningPane(12_000)
    try {
      ptyManager.setAgentHookState(id, 'notification', 'Claude needs your permission to use Bash')
      onData(spinnerRepaint(13)) // still repainting behind the prompt
      expect(ptyManager.getAgentStates()[id]).toBe('blocked')
      expect(ptyManager.getAgentStateCounts()).toMatchObject({ blocked: 1, running: 0 })
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })

  it('AWAITING survives the working state it settles out of', async () => {
    vi.useFakeTimers()
    const { id } = await spinningPane(12_000)
    try {
      // The Stop hook fires while the closing paragraph is still painting, so
      // the pane reads 'working' for a moment — deliberate, and documented in
      // classifyAgentPane — then settles on the question.
      ptyManager.setAgentHookState(id, 'stop', undefined, true)
      expect(ptyManager.getAgentStates()[id]).toBe('working')
      await vi.advanceTimersByTimeAsync(2500) // painting stops
      expect(ptyManager.getAgentStates()[id]).toBe('awaiting')
      expect(ptyManager.getAgentStateCounts()).toMatchObject({ awaiting: 1, running: 0 })
    } finally {
      ptyManager.kill(id)
      vi.useRealTimers()
    }
  })
})

describe('Codex lifecycle facts', () => {
  it('keeps working through silence, waits on prompts, then distinguishes questions and done', () => {
    vi.useFakeTimers()
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
    try {
      ptyManager.setCodexLifecycle(id, 'working')
      vi.advanceTimersByTime(30_000)
      expect(ptyManager.getAgentStates()[id]).toBe('working')
      ptyManager.setCodexLifecycle(id, 'blocked')
      expect(ptyManager.getAgentStates()[id]).toBe('blocked')
      ptyManager.setCodexLifecycle(id, 'working')
      expect(ptyManager.getAgentStates()[id]).toBe('working')
      ptyManager.setCodexLifecycle(id, 'awaiting')
      expect(ptyManager.getAgentStates()[id]).toBe('awaiting')
      ptyManager.write(id, 'answer')
      expect(ptyManager.getAgentStates()[id]).not.toBe('awaiting')
      ptyManager.setCodexLifecycle(id, 'idle')
      expect(ptyManager.getAgentStates()[id]).toBe('idle')
    } finally { ptyManager.kill(id); vi.useRealTimers() }
  })
})

it('an unrelated parallel Codex tool cannot clear a pending input question', () => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  try {
    ptyManager.setCodexLifecycle(id, 'awaiting', { event: 'PreToolUse', toolKey: 'request_user_input:question', toolUseId: 'question' })
    ptyManager.setCodexLifecycle(id, 'working', { event: 'PostToolUse', toolKey: 'Bash:tests', toolUseId: 'tests' })
    expect(ptyManager.getAgentStates()[id]).toBe('awaiting')
    ptyManager.setCodexLifecycle(id, 'working', { event: 'PostToolUse', toolKey: 'request_user_input:question', toolUseId: 'question' })
    expect(ptyManager.getAgentStates()[id]).toBe('working')
  } finally { ptyManager.kill(id) }
})

it('parallel commands with the same tool name do not clear each other’s approval waits', () => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  try {
    ptyManager.setCodexLifecycle(id, 'blocked', { event: 'PermissionRequest', toolKey: 'Bash:needs-approval' })
    ptyManager.setCodexLifecycle(id, 'working', { event: 'PostToolUse', toolKey: 'Bash:other-command' })
    expect(ptyManager.getAgentStates()[id]).toBe('blocked')
    ptyManager.setCodexLifecycle(id, 'working', { event: 'PostToolUse', toolKey: 'Bash:needs-approval' })
    expect(ptyManager.getAgentStates()[id]).toBe('working')
  } finally { ptyManager.kill(id) }
})


describe('steady-state live-agent admission', () => {
  it('a 115-pane wake burst cannot start more than the configured budget', async () => {
    const settings = await import('./settings')
    const prefs = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 2, idleSuspendMinutes: 0, scrollbackMB: 16 })
    vi.useFakeTimers()
    const ids: string[] = []
    const first = ptyInstances.length
    try {
      for (let i = 0; i < 115; i++) {
        const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume budget-${i}`, deferAutoCommand: true })
        ids.push(id)
        ptyManager.markSuspended(id)
        ptyManager.setSessionVisible(id, true)
      }
      await vi.advanceTimersByTimeAsync(400)
      expect(ptyInstances.slice(first).filter(p => p.write.mock.calls.some(c => String(c[0]).includes('--resume budget-')))).toHaveLength(2)
      expect(ptyManager.getSuspensionCounts()).toEqual({ liveAgents: 2, suspendedAgents: 113, stoppedAgents: 0, unbriefedAgents: 0 })
      // Release capacity. The queued wake must eventually run exactly once.
      ptyManager.kill(ids[0])
      await vi.advanceTimersByTimeAsync(16_000)
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(2)
      expect(ptyInstances.slice(first).filter(p => p.write.mock.calls.some(c => String(c[0]).includes('--resume budget-')))).toHaveLength(3)
    } finally {
      ids.forEach(id => ptyManager.kill(id))
      prefs.mockRestore()
      vi.useRealTimers()
    }
  })

  it('fresh automatic starts and renderer triggers share the wake cap', async () => {
    const settings = await import('./settings')
    const prefs = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 1, idleSuspendMinutes: 0, scrollbackMB: 16 })
    vi.useFakeTimers()
    const ids: string[] = []
    const first = ptyInstances.length
    try {
      ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex resume fresh' }))
      ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume deferred', deferAutoCommand: true }))
      ptyManager.triggerDeferredAutoCommand(ids[1])
      await vi.advanceTimersByTimeAsync(400)
      expect(ptyInstances.slice(first).filter(p => p.write.mock.calls.some(c => String(c[0]).includes('resume')))).toHaveLength(1)
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
      const waiting = ptyManager.getSession(ids[1])!
      expect(waiting.agentStartedAt).toBeUndefined()
      expect(AVAILABILITY_LABEL[visibleAgentStatus('idle',false,waiting).availability!]).toBe('Queued · budget full') // 308: was 'Waiting to start · agent budget full'
      // A released slot clears the explanation as the original command runs.
      ptyManager.kill(ids[0])
      ptyManager.triggerDeferredAutoCommand(ids[1],true)
      await vi.advanceTimersByTimeAsync(400)
      expect(waiting.launchDeferred).toBe(false)
      expect(waiting.pendingAutoCommand).toBeNull()
    } finally {
      ids.forEach(id => ptyManager.kill(id))
      prefs.mockRestore()
      vi.useRealTimers()
    }
  })
})


// 191: the founder closed six tabs and the freed slots refilled from background
// wakes before his PM — revealed, on screen, waiting — ever got one.
it('a HUMAN waiter holds a reserved slot: a freed slot goes to it, and a background wake cannot take it first', async () => {
  const settings = await import('./settings')
  const prefs = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 2, idleSuspendMinutes: 0, scrollbackMB: 16 })
  vi.useFakeTimers()
  const ids: string[] = []
  const resumed = (tag: string) => ptyInstances.some(p => p.write.mock.calls.some(c => String(c[0]).includes(`--resume ${tag}`)))
  const reclaim = vi.fn(async (_waiting: { human: number; spawn: number; background: number }) => {})
  ptyManager.setAgentBudgetReclaimer(reclaim)
  try {
    ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume incumbent1' }))
    ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume incumbent2' }))
    // A background wake first (born "visible", but no renderer ever looked)…
    const bg = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume background', deferAutoCommand: true })
    ids.push(bg)
    expect(ptyManager.triggerDeferredAutoCommand(bg)).toBe(false)
    // …then the human's pane: the renderer reports it on screen and triggers.
    const human = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume human', deferAutoCommand: true })
    ids.push(human)
    ptyManager.setSessionVisible(human, true)
    expect(ptyManager.triggerDeferredAutoCommand(human)).toBe(false)
    await vi.advanceTimersByTimeAsync(10)
    // The human closes a tab. Before the retry lands, a queued-input wake
    // arrives with a slot free — it may not take the slot the human waits for.
    ptyManager.kill(ids[0])
    const late = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume late', deferAutoCommand: true })
    ids.push(late)
    expect(ptyManager.triggerDeferredAutoCommand(late)).toBe(false)
    await vi.advanceTimersByTimeAsync(400)
    expect(resumed('human')).toBe(true)
    expect(resumed('background')).toBe(false)
    expect(resumed('late')).toBe(false)
    expect(ptyManager.getSuspensionCounts().liveAgents).toBe(2)
    // The human did not wait out the 1 s timer: the first reclaim, at once, was for one human.
    // 308: the demand also counts explicit spawns; 548: and the background wake that waits (here `bg`).
    expect(reclaim.mock.calls[0]).toEqual([{ human: 1, spawn: 0, background: 1 }])
  } finally {
    ids.forEach(id => ptyManager.kill(id))
    ptyManager.setAgentBudgetReclaimer(null)
    prefs.mockRestore()
    vi.useRealTimers()
  }
})

it('uses the installed archive reclaimer before firing a waiting wake and cancels a closed waiter', async () => {
  const settings = await import('./settings')
  const prefs = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 1, idleSuspendMinutes: 0, scrollbackMB: 16 })
  vi.useFakeTimers()
  const ids: string[] = []
  try {
    ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume incumbent' }))
    ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume waiter' }))
    const waitingPty = ptyInstances[ptyInstances.length - 1]
    ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume closed' }))
    const closedPty = ptyInstances[ptyInstances.length - 1]
    ptyManager.kill(ids[2])
    const reclaim = vi.fn(async () => { ptyManager.release(ids[0]) })
    ptyManager.setAgentBudgetReclaimer(reclaim)
    await vi.advanceTimersByTimeAsync(1400)
    expect(reclaim).toHaveBeenCalledTimes(1)
    expect(waitingPty.write.mock.calls.filter(c => String(c[0]).includes('--resume waiter'))).toHaveLength(1)
    expect(closedPty.write).not.toHaveBeenCalled()
    expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
  } finally {
    ids.forEach(id => ptyManager.kill(id))
    ptyManager.setAgentBudgetReclaimer(null)
    prefs.mockRestore()
    vi.useRealTimers()
  }
})


describe('canonical provider root admission', () => {
  it('refuses a second writer before creating its PTY, even while the first launch is deferred', () => {
    const root = '01a0cc64-943b-7d70-ab40-b2622a457f14'
    ptyManager.create({ cwd: '/', kind: 'codex', autoCommand: `codex resume ${root}`, deferAutoCommand: true })
    try {
      const count = ptyInstances.length
      expect(() => ptyManager.create({ cwd: '/', kind: 'codex', autoCommand: `codex resume ${root}`, deferAutoCommand: true })).toThrow(/provider.*root|writer|resume/i)
      expect(ptyInstances).toHaveLength(count)
    } finally { for (const s of ptyManager.listSessions()) ptyManager.kill(s.id) }
  })
})


it('provider root stays reserved through kill until observed exit, then can be retried', () => {
  const command = 'codex resume bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const first = ptyManager.create({ cwd: '/', kind: 'codex', autoCommand: command, deferAutoCommand: true })
  const instance = ptyInstances.at(-1)! as unknown as { onExit: ReturnType<typeof vi.fn> }
  ptyManager.kill(first)
  expect(() => ptyManager.create({ cwd: '/', kind: 'codex', autoCommand: command, deferAutoCommand: true })).toThrow(/writer reservation/)
  instance.onExit.mock.calls[0][0]({ exitCode: 0 })
  const next = ptyManager.create({ cwd: '/', kind: 'codex', autoCommand: command, deferAutoCommand: true })
  const nextInstance = ptyInstances.at(-1)! as unknown as { onExit: ReturnType<typeof vi.fn> }
  ptyManager.kill(next); nextInstance.onExit.mock.calls[0][0]({ exitCode: 0 })
})

it('a failed pre-spawn attempt releases its root reservation', () => {
  const command = 'codex resume cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const fail = vi.spyOn(nodePty, 'spawn').mockImplementationOnce(() => { throw new Error('spawn fails') })
  try { expect(() => ptyManager.create({ cwd: '/', kind: 'codex', autoCommand: command, deferAutoCommand: true })).toThrow(/spawn fails/) }
  finally { fail.mockRestore() }
  const next = ptyManager.create({ cwd: '/', kind: 'codex', autoCommand: command, deferAutoCommand: true })
  const instance = ptyInstances.at(-1)! as unknown as { onExit: ReturnType<typeof vi.fn> }
  ptyManager.kill(next); instance.onExit.mock.calls[0][0]({ exitCode: 0 })
})


describe('resident capacity versus saved agent-kind shells', () => {
  it('releases an observed exited provider slot without killing its shell and admits exactly one useful waiter', async () => {
    const settings = await import('./settings')
    const discovery = await import('./claude-discovery')
    const probe = vi.mocked(discovery.agentResidencyObservation)
    const prefs = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 1, idleSuspendMinutes: 0, scrollbackMB: 16 })
    vi.useFakeTimers()
    const ids: string[] = []
    try {
      ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume old' }))
      await vi.advanceTimersByTimeAsync(500)
      probe.mockResolvedValue({ state: 'present', takenAt: Date.now(), shellForeground: false })
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
      ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex resume useful' }))
      expect(ptyManager.getSuspensionCounts()).toEqual({ liveAgents: 1, suspendedAgents: 1, stoppedAgents: 0, unbriefedAgents: 0 })
      probe.mockImplementation(async () => ({ state: 'absent', takenAt: Date.now(), shellForeground: true }))
      await vi.advanceTimersByTimeAsync(1100)
      expect(ptyManager.getSuspensionCounts()).toEqual({ liveAgents: 1, suspendedAgents: 0, stoppedAgents: 0, unbriefedAgents: 0 })
      expect(ptyManager.listSessions().map(s => s.id)).toEqual(expect.arrayContaining(ids))
      // The newly admitted command has no positive process observation yet:
      // absence during startup cannot consume the same slot a second time.
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
      ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume another' }))
      expect(ptyManager.getSuspensionCounts().suspendedAgents).toBe(1)
    } finally { ids.forEach(id => ptyManager.kill(id)); probe.mockReset(); prefs.mockRestore(); vi.useRealTimers() }
  })

  it('571: a launch that never came up frees its slot: typed a minute ago, never seen alive, the shell back on the terminal', async () => {
    const settings = await import('./settings')
    const discovery = await import('./claude-discovery')
    const probe = vi.mocked(discovery.agentResidencyObservation)
    const prefs = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 1, idleSuspendMinutes: 0, scrollbackMB: 16 })
    vi.useFakeTimers()
    const ids: string[] = []
    try {
      // "The current directory no longer exists": the agent dies before any census sees it.
      ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume gone-571' }))
      await vi.advanceTimersByTimeAsync(500)
      probe.mockImplementation(async () => ({ state: 'absent', takenAt: Date.now(), shellForeground: true }))
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1) // still starting: its slot is reserved
      expect(ptyManager.liveAgentsShown()).toBe(1)
      await vi.advanceTimersByTimeAsync(61_000)
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(0)
      // Shown stays right after the short admission proof expires; admission asks again.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(ptyManager.liveAgentsShown()).toBe(0)
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
    } finally { ids.forEach(id => ptyManager.kill(id)); probe.mockReset(); prefs.mockRestore(); vi.useRealTimers() }
  })

  it('unknown/stale observations and new human input reserve capacity; absence alone never proves a new launch exited', async () => {
    const discovery = await import('./claude-discovery')
    const probe = vi.mocked(discovery.agentResidencyObservation)
    vi.useFakeTimers()
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume protected' })
    try {
      const beforeStart = Date.now() - 10
      await vi.advanceTimersByTimeAsync(500)
      probe.mockResolvedValue({ state: 'absent', takenAt: Date.now(), shellForeground: true })
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
      probe.mockResolvedValue({ state: 'present', takenAt: Date.now(), shellForeground: false })
      await ptyManager.refreshAgentResidents?.()
      probe.mockResolvedValue({ state: 'absent', takenAt: beforeStart, shellForeground: true })
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
      probe.mockResolvedValue({ state: 'unknown', takenAt: Date.now(), shellForeground: false })
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      probe.mockResolvedValue({ state: 'absent', takenAt: Date.now(), shellForeground: true })
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(0)
      await vi.advanceTimersByTimeAsync(2001)
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
      probe.mockResolvedValue({ state: 'absent', takenAt: Date.now(), shellForeground: true })
      await ptyManager.refreshAgentResidents()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(0)
      ptyManager.write(id, 'claude')
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
      await ptyManager.refreshAgentResidents?.()
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
    } finally { ptyManager.kill(id); probe.mockReset(); vi.useRealTimers() }
  })
  it('rejects an absence census completing across a same-millisecond human input race', async () => {
    const discovery = await import('./claude-discovery')
    const probe = vi.mocked(discovery.agentResidencyObservation)
    vi.useFakeTimers()
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume race' })
    try {
      await vi.advanceTimersByTimeAsync(500)
      probe.mockResolvedValue({ state: 'present', takenAt: Date.now(), shellForeground: false })
      await ptyManager.refreshAgentResidents()
      await vi.advanceTimersByTimeAsync(1)
      let finish!: (v: import('./claude-discovery').AgentResidencyObservation) => void
      probe.mockReturnValue(new Promise(resolve => { finish = resolve }))
      const pending = ptyManager.refreshAgentResidents()
      await Promise.resolve()
      ptyManager.write(id, 'claude')
      finish({ state: 'absent', takenAt: Date.now(), shellForeground: true })
      await pending
      expect(ptyManager.getSuspensionCounts().liveAgents).toBe(1)
    } finally { ptyManager.kill(id); probe.mockReset(); vi.useRealTimers() }
  })

  it('435 S3 r3: create refuses a cwd in or below a worker tree being removed; nothing is spawned', async () => {
    const lock = await import('./worker-trees/lock')
    const tree = `${process.cwd()}/hw-435-synthetic-tree`
    const mgr = new PTYManager()
    const before = ptyInstances.length
    expect(lock.beginTreeRemoval(tree)).toBe(true)
    try {
      expect(() => mgr.create({ cwd: tree, kind: 'claude' })).toThrow(lock.TreeBeingRemovedError)
      expect(() => mgr.create({ cwd: `${tree}/src`, kind: 'shell' })).toThrow(/being removed/)
      expect(ptyInstances.length).toBe(before)
    } finally { lock.endTreeRemoval(tree) }
  })

})

 it('545: trust is prepared for each agent pane before its PTY opens, and only for an agent pane', async () => {
   const { prepareFolderTrust } = await import('./accounts/folder-trust')
   const prepare = vi.mocked(prepareFolderTrust)
   prepare.mockClear()
   const ptysAtCall: number[] = []
   prepare.mockImplementation(() => { ptysAtCall.push(ptyInstances.length) })
   const before = ptyInstances.length
   const cwd = process.cwd()
   const ids = [ptyManager.create({ cwd, kind: 'claude', autoCommand: 'claude', deferAutoCommand: true }), ptyManager.create({ cwd, kind: 'codex', autoCommand: 'codex', deferAutoCommand: true })]
   ids.push(ptyManager.create({ cwd, kind: 'shell' }))
   try {
     expect(prepare).toHaveBeenCalledTimes(2)
     expect(prepare.mock.calls[0][0]).toMatchObject({ kind: 'claude', cwd, claudeConfigFile: expect.stringMatching(/\.claude\.json$/) })
     // 697 (release347 integration): Codex trust preparation also carries the pane's session id.
     expect(prepare.mock.calls[1][0]).toEqual({ kind: 'codex', cwd, sessionId: ids[1] })
     expect(ptysAtCall).toEqual([before, before + 1])
   } finally { for (const id of ids) ptyManager.kill(id); prepare.mockReset() }
 })

 it('536: refuses a fresh Claude before opening a PTY when its account is walled', async () => {
   const { setSpawnAdmission } = await import('./accounts/spawn-admission')
   setSpawnAdmission(() => ({ id: null, reason: 'Account at its wall' }))
   const before = ptyInstances.length
   try {
     expect(() => ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude' })).toThrow('Account at its wall')
     expect(ptyInstances).toHaveLength(before)
     const resumed = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume 53600000-0000-4000-8000-000000000001 --model sonnet', deferAutoCommand: true })
     expect(ptyInstances).toHaveLength(before + 1)
     ptyManager.kill(resumed)
   } finally { setSpawnAdmission(null) }
 })

describe('717: no PTY starts where a worker tree was reclaimed', () => {
  // `ptyManager.create` is the one local spawn path: API new pane and resume-by-id, splits, restarts and restores all
  // pass it, so nothing may relocate or fall back to $HOME before the reclaimed marker is read.
  const cases = ['missing folder', 'folder below it', 'recreated empty folder', 'unreadable marker'] as const
  const starts = [{ kind: 'shell' as const }, { kind: 'claude' as const, autoCommand: 'claude' }, { kind: 'claude' as const, autoCommand: 'claude --resume 71700000-0000-4000-8000-000000000001' }, { kind: 'codex' as const, autoCommand: 'codex resume 71700000-0000-4000-8000-000000000002' }]

  it.each(cases)('%s: refused with the rescue named, and no PTY', async (kind) => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'hw-717-pty-')))
    try {
      const tree = join(base, 'worker-trees', 'project', 'gone')
      mkdirSync(join(base, 'worker-trees', 'project'), { recursive: true })
      writeFileSync(tree + '.hw-reclaimed.json', kind === 'unreadable marker' ? '{' : JSON.stringify({ tree, rescue: join(base, 'worker-tree-rescue', 'r1'), manifest: 'm', seal: 's' }))
      if (kind === 'recreated empty folder') mkdirSync(tree)
      const cwd = kind === 'folder below it' ? join(tree, 'src') : tree
      const before = ptyInstances.length
      for (const start of starts) expect(() => ptyManager.create({ cwd, ...start })).toThrow(/worker-tree-rescue/)
      expect(ptyInstances).toHaveLength(before)
    } finally { rmSync(base, { recursive: true, force: true }) }
  })
})
