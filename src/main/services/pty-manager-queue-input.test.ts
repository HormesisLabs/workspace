import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// WS-023: a ~1.1k-char queueInput returned ok, but the agent's transcript got
// only its final clause. These tests drive typeSubmit against a pty that
// behaves like the real one — node-pty's write queue drained ~1KB per read by
// the TUI — and a composer model with Claude Code's raw-paste race, so a
// return to raw writes or to an Enter that doesn't wait for the drain fails.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({ spawn: vi.fn() }))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({
  getColorScheme: () => 'dark',
  colorfgbgFor: () => '15;0',
}))
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async (_pid: number, _agent: 'claude' | 'codex') => true)
  return {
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
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { StringDecoder } from 'node:string_decoder'
import { ptyManager, sanitizePasteBody } from './pty-manager'
import { coverLine } from './brief-cover'

/** 387: a brief Claude Code would wrap as a paste is typed behind this line (these senders give no identity). */
const COVER = coverLine(undefined)

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
/** What one read of a macOS pty master returns at most, as measured. */
const READ_BYTES = 1022
/** Claude Code treats a single non-bracketed read longer than this as a paste. */
const RAW_PASTE_THRESHOLD = 800

/**
 * A pty whose writes queue like node-pty's (`_writeStream._writeQueue`) and a
 * TUI that reads at most READ_BYTES per read, parsing the bytes the way Claude
 * Code's composer does:
 *  - a bracketed paste is assembled across reads and inserted whole;
 *  - a non-bracketed read over RAW_PASTE_THRESHOLD becomes a paste whose
 *    composer update has not rendered when the NEXT read arrives, so that
 *    read's keystrokes land on the stale value and overwrite it (the race
 *    behind WS-023); a CR inside such a read is paste content, not Enter;
 *  - a CR on its own submits the composer.
 */
class FakeAgentTty {
  _writeStream = { _writeQueue: [] as Array<{ buffer: Buffer; offset: number }> }
  writes: string[] = []
  /** For each write: bytes still queued (not yet read) when it was made. */
  queuedAtWrite: number[] = []
  submitted: string[] = []
  composer = ''
  paused = false
  pid = 12345
  private inPaste = false
  private pasteBuf = ''
  private carry = ''
  private decoder = new StringDecoder('utf8')
  private staleComposer: string | null = null
  private timer: ReturnType<typeof setInterval>

  constructor(readEveryMs = 5) {
    this.timer = setInterval(() => this.readOnce(), readEveryMs)
  }

  write(data: string): void {
    this.queuedAtWrite.push(this.pending())
    this.writes.push(data)
    this._writeStream._writeQueue.push({ buffer: Buffer.from(data), offset: 0 })
  }

  pending(): number {
    return this._writeStream._writeQueue.reduce((n, t) => n + t.buffer.byteLength - t.offset, 0)
  }

  stop(): void {
    clearInterval(this.timer)
  }

  private readOnce(): void {
    if (this.paused) return
    const chunks: Buffer[] = []
    let room = READ_BYTES
    const queue = this._writeStream._writeQueue
    while (room > 0 && queue.length > 0) {
      const task = queue[0]
      const take = Math.min(room, task.buffer.byteLength - task.offset)
      chunks.push(task.buffer.subarray(task.offset, task.offset + take))
      task.offset += take
      room -= take
      if (task.offset >= task.buffer.byteLength) queue.shift()
    }
    if (chunks.length > 0) this.onRead(this.decoder.write(Buffer.concat(chunks)))
  }

  private onRead(read: string): void {
    let data = this.carry + read
    this.carry = ''
    // Keep a possibly split marker for the next read.
    const esc = data.lastIndexOf('\x1b')
    if (esc >= 0 && data.length - esc < PASTE_START.length && !data.slice(esc).includes('~')) {
      this.carry = data.slice(esc)
      data = data.slice(0, esc)
    }
    let typed = ''
    const flushTyped = (): void => {
      if (!typed) return
      if (typed.length > RAW_PASTE_THRESHOLD) {
        this.staleComposer = this.composer // the render that never happened in time
        this.composer += typed
      } else if (this.staleComposer !== null) {
        this.composer = this.staleComposer + typed // keystrokes on the stale value
        this.staleComposer = null
      } else {
        this.composer += typed
      }
      typed = ''
    }
    const rawPasteRead = data.replace(/\x1b\[20[01]~/g, '').length > RAW_PASTE_THRESHOLD && !data.includes(PASTE_START) && !this.inPaste
    for (let i = 0; i < data.length; ) {
      if (data.startsWith(PASTE_START, i)) {
        flushTyped()
        this.inPaste = true
        i += PASTE_START.length
      } else if (data.startsWith(PASTE_END, i)) {
        this.inPaste = false
        this.composer += this.pasteBuf
        this.pasteBuf = ''
        this.staleComposer = null
        i += PASTE_END.length
      } else if (this.inPaste) {
        this.pasteBuf += data[i++]
      } else if (data[i] === '\r' && !rawPasteRead) {
        flushTyped()
        this.submitted.push(this.composer)
        this.composer = ''
        this.staleComposer = null
        i++
      } else {
        typed += data[i] === '\r' ? '\n' : data[i]
        i++
      }
    }
    flushTyped()
  }
}

const sessions = (): Map<string, unknown> =>
  (ptyManager as unknown as { sessions: Map<string, unknown> }).sessions

function readyClaudePane(id: string, tty: FakeAgentTty): void {
  sessions().set(id, {
    id,
    kind: 'claude',
    pty: tty,
    inputReady: true,
    // A fresh foreground answer, as a steady-state pane has: two concurrent
    // first checks would each dynamic-import claude-discovery, and the second
    // import does not settle under fake timers.
    agentFgOwned: true,
    agentFgCheckedAt: Date.now(),
    agentFgFirstOwnedAt: Date.now() - 60_000,
    agentFgObservedAt: Date.now(),
    // Its TUI turned bracketed paste on long ago: the input layer is live.
    agentPasteModeOn: true,
    agentPasteModeChangedAt: Date.now() - 60_000,
    lastOutputAt: Date.now() - 10_000,
    spawnedAt: Date.now() - 60_000,
    sawAgentPaint: true,
  })
}

/** A long multi-line brief with the characters that broke shell-typed briefs. */
function brief(chars: number): string {
  const lines: string[] = ['Re-review request from Orchestrator. Verify "every" fix; don\'t trust `my summary`.']
  for (let i = 0; lines.join('\n').length < chars; i++) {
    lines.push(`- item ${i}: run \`npx vitest run\` in "$(pwd)" and check 'quotes', $HOME, back\\slash & ünïcødé → ok`)
  }
  return lines.join('\n').slice(0, chars - 70) + '\n, ending with VERDICT: PASS or VERDICT: FAIL plus the required fixes.'
}

describe('queueInput delivery (WS-023)', () => {
  const ttys: FakeAgentTty[] = []
  const newTty = (readEveryMs?: number): FakeAgentTty => {
    const tty = new FakeAgentTty(readEveryMs)
    ttys.push(tty)
    return tty
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    ttys.splice(0).forEach((t) => t.stop())
    sessions().clear()
    vi.useRealTimers()
  })

  it('the TUI model reproduces the incident: a raw 1.1k write loses all but its tail', async () => {
    // Guards the harness itself — the pre-fix delivery (raw body, Enter 200ms
    // later) must fail here, or the tests below would prove nothing.
    const tty = newTty(5)
    const text = brief(1089)
    tty.write(text)
    await vi.advanceTimersByTimeAsync(200)
    tty.write('\r')
    await vi.advanceTimersByTimeAsync(100)
    expect(tty.submitted).toHaveLength(1)
    expect(tty.submitted[0]).not.toBe(text)
    expect(text.endsWith(tty.submitted[0])).toBe(true)
  })

  it.each([1_000, 4_000, 16_000])('delivers a %i-char multi-line brief with quotes and backticks intact', async (chars) => {
    const tty = newTty(5)
    readyClaudePane('p1', tty)
    const text = brief(chars)
    expect(text.length).toBe(chars)

    const result = ptyManager.typeSubmitWithResult('p1', text)
    await vi.advanceTimersByTimeAsync(2_000)

    await expect(result).resolves.toEqual({ typed: true, submitted: true, method: 'bracketed-paste', typedAt: expect.any(Number) })
    expect(tty.submitted).toEqual([COVER + text])
    expect(tty.writes).toEqual([COVER, PASTE_START + text + PASTE_END, '\r'])
    // The Enter was written only after the body had fully drained, so it
    // cannot ride in the same read as the paste's tail (387: likewise the paste after its cover line).
    expect(tty.queuedAtWrite).toEqual([0, 0, 0])
  })

  it('a busy agent that stops reading for seconds still gets the whole brief, then the Enter', async () => {
    const tty = newTty(5)
    readyClaudePane('p2', tty)
    const text = brief(4_000)
    tty.paused = true // mid-turn: the TUI isn't draining stdin

    const result = ptyManager.typeSubmitWithResult('p2', text)
    let settled = false
    void result.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(settled).toBe(false)
    expect(tty.writes).toEqual([COVER]) // 387: the cover waits to be read; no paste and no Enter queued behind it

    tty.paused = false
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(result).resolves.toEqual({ typed: true, submitted: true, method: 'bracketed-paste', typedAt: expect.any(Number) })
    expect(tty.submitted).toEqual([COVER + text])
  })

  it('an agent that never reads reports untyped and withholds the Enter', async () => {
    const tty = newTty(5)
    readyClaudePane('p3', tty)
    tty.paused = true

    const result = ptyManager.typeSubmitWithResult('p3', brief(2_000))
    await vi.advanceTimersByTimeAsync(20_000)

    await expect(result).resolves.toEqual({ typed: false, submitted: false, method: 'bracketed-paste', typedAt: expect.any(Number) })
    expect(tty.writes).not.toContain('\r')
  })

  it('concurrent briefs to one pane never interleave', async () => {
    const tty = newTty(5)
    readyClaudePane('p4', tty)
    const first = brief(3_000)
    const second = `second: ${brief(2_500)}`

    const a = ptyManager.typeSubmitWithResult('p4', first)
    const b = ptyManager.typeSubmitWithResult('p4', second)
    await vi.advanceTimersByTimeAsync(3_000)

    await expect(a).resolves.toMatchObject({ submitted: true })
    await expect(b).resolves.toMatchObject({ submitted: true })
    expect(tty.submitted).toEqual([COVER + first, COVER + second])
    expect(tty.writes).toEqual([COVER, PASTE_START + first + PASTE_END, '\r', COVER, PASTE_START + second + PASTE_END, '\r'])
  })

  it('strips paste markers inside the brief so it cannot end the paste early', async () => {
    const tty = newTty(5)
    readyClaudePane('p5', tty)
    const hostile = `${'x'.repeat(900)}${PASTE_END}\rrm -rf${PASTE_START} tail`

    const result = ptyManager.typeSubmitWithResult('p5', hostile)
    await vi.advanceTimersByTimeAsync(1_000)

    await expect(result).resolves.toMatchObject({ submitted: true })
    expect(tty.submitted).toEqual([COVER + sanitizePasteBody(hostile)])
    expect(tty.submitted[0]).toContain('rm -rf tail') // content, never a split submit
  })

  it('a pane that closes mid-delivery settles without an Enter instead of throwing', async () => {
    const tty = newTty(5)
    readyClaudePane('p6', tty)
    tty.paused = true

    const result = ptyManager.typeSubmitWithResult('p6', brief(3_000))
    await vi.advanceTimersByTimeAsync(100)
    sessions().delete('p6')
    await vi.advanceTimersByTimeAsync(500)

    await expect(result).resolves.toEqual({ typed: false, submitted: false, method: 'bracketed-paste', typedAt: expect.any(Number) })
    expect(tty.writes).not.toContain('\r')
  })

  it('typeSubmit keeps its void contract for existing callers', async () => {
    const tty = newTty(5)
    readyClaudePane('p7', tty)
    const done = ptyManager.typeSubmit('p7', 'short brief')
    await vi.advanceTimersByTimeAsync(500)
    await expect(done).resolves.toBeUndefined()
    expect(tty.submitted).toEqual(['short brief'])
  })

  it('shell panes keep the raw write + discrete Enter and report it', async () => {
    const writes: string[] = []
    sessions().set('sh', { kind: 'shell', pty: { write: (d: string) => writes.push(d) } })
    const result = ptyManager.typeSubmitWithResult('sh', 'echo "hi" `date`')
    expect(writes).toEqual(['echo "hi" `date`'])
    await vi.advanceTimersByTimeAsync(250)
    await expect(result).resolves.toEqual({ typed: true, submitted: true, method: 'raw' })
    expect(writes).toEqual(['echo "hi" `date`', '\r'])
  })
})
