import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// 387: a brief Claude Code would hand to the model as a bare paste is typed behind a line that says who it is from.
// Same pty and composer model as pty-manager-queue-input.test.ts (WS-023): node-pty's write queue drained ~1KB per
// read, a bracketed paste assembled across reads, a raw read over 800 chars treated as a paste.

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
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { COVER_FINISH_CLAUSE } from './brief-cover'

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

describe('387: the typed cover line before a pasted brief', () => {
  const ttys: FakeAgentTty[] = []
  const newTty = (readEveryMs?: number): FakeAgentTty => {
    const tty = new FakeAgentTty(readEveryMs)
    ttys.push(tty)
    return tty
  }
  const COVER = /^\[Hormesis Workspace\] Typed by Workspace, not by the user: /

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    ttys.splice(0).forEach((t) => t.stop())
    sessions().clear()
    vi.useRealTimers()
  })

  it('a multi-line brief to a Claude pane: the cover is typed as keys, read in full, and only then the paste and the Enter', async () => {
    const tty = newTty(5)
    readyClaudePane('p1', tty)
    const text = brief(4_000)
    const sender = { who: 'the graph "Daily report" (run r_1, node report)', standing: 'started by its schedule (cron "30 6 * * *") in this project\'s graph file daily.yaml', what: 'your assignment' }

    const result = ptyManager.typeSubmitWithResult('p1', text, { source: sender.who, sender })
    await vi.advanceTimersByTimeAsync(3_000)

    await expect(result).resolves.toMatchObject({ typed: true, submitted: true, method: 'bracketed-paste' })
    expect(tty.writes).toHaveLength(3)
    const [cover, paste, enter] = tty.writes
    expect(cover).toMatch(COVER)
    expect(cover).toContain('your assignment for this agent from the graph "Daily report" (run r_1, node report), started by its schedule (cron "30 6 * * *")')
    expect(cover).not.toContain('\x1b')
    expect(cover).not.toMatch(/[\r\n]/)
    expect(paste).toBe(PASTE_START + text + PASTE_END)
    expect(enter).toBe('\r')
    // Each write went out with nothing still unread: the cover is its own read (typing), never glued to the paste.
    expect(tty.queuedAtWrite).toEqual([0, 0, 0])
    // One prompt: the line Workspace typed, then the brief, intact.
    expect(tty.submitted).toEqual([cover + text])
  })

  it('a long single line is covered too; the queue label names the sender when no fuller one was given', async () => {
    const tty = newTty(5)
    readyClaudePane('p2', tty)
    const text = 'x'.repeat(900)
    const handle = ptyManager.queueInput('p2', text, { source: 'claude agent in pane pty-9 (agent-chosen title: "Ada Z.")' })
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(handle.delivery).resolves.toMatchObject({ typed: true, submitted: true })
    expect(tty.writes[0]).toMatch(COVER)
    expect(tty.writes[0]).toContain('a message for this agent from claude agent in pane pty-9 (agent-chosen title: "Ada Z."). It is the pasted text below')
    expect(tty.submitted).toEqual([tty.writes[0] + text])
  })

  it("a calling pane's standing comes from Workspace's pane list: the target's lead, its opener, or none; an unknown caller has none", async () => {
    const rows = [
      { sessionId: 'pty-lead', paneId: 'pane-lead', kind: 'claude', title: 'Lena T.', group: 'Lead', domainId: 'd1', lastActivityMs: 2 },
      { sessionId: 'pty-opener', paneId: 'pane-opener', kind: 'claude', title: 'Ada Z.', group: 'Backend', domainId: 'd1', lastActivityMs: 1 },
      { sessionId: 'pty-peer', paneId: 'pane-peer', kind: 'codex', title: 'Nils', group: 'Backend', domainId: 'd1', lastActivityMs: 1 },
      { sessionId: 'p6', paneId: 'pane-6', kind: 'claude', title: 'Ben L.', group: 'Backend', domainId: 'd1', spawnedByPaneId: 'pane-opener', lastActivityMs: 1 },
    ]
    const spy = vi.spyOn(tabStore, 'listActiveAgentPanes').mockReturnValue(rows as unknown as ReturnType<typeof tabStore.listActiveAgentPanes>)
    const tty = newTty(5)
    readyClaudePane('p6', tty)
    const send = async (sessionId: string | null, kind?: string): Promise<string> => {
      const before = tty.writes.length
      const handle = ptyManager.queueInput('p6', brief(1_200), { from: { sessionId, kind } })
      await vi.advanceTimersByTimeAsync(3_000)
      await expect(handle.delivery).resolves.toMatchObject({ submitted: true })
      return tty.writes[before]
    }
    // 429: a brief (a thing its receiver finishes) asks for the closing line before "It is…"; a message or a reply does not.
    expect(await send('pty-lead', 'delegation')).toContain(`a brief for this agent from claude agent in pane pty-lead (agent-chosen title: "Lena T."), this pane's lead in Workspace. ${COVER_FINISH_CLAUSE}It is`)
    expect(await send('pty-opener')).toContain('a message for this agent from claude agent in pane pty-opener (agent-chosen title: "Ada Z."), the agent that opened this pane. It is')
    const peer = await send('pty-peer', 'reply')
    expect(peer).toContain('a reply for this agent from codex agent in pane pty-peer (agent-chosen title: "Nils"). It is')
    const unknown = await send(null)
    expect(unknown).toContain('a message for this agent from unidentified caller. It is')
    for (const cover of [peer, unknown]) expect(cover).not.toMatch(/lead in Workspace|opened this pane/)
    spy.mockRestore()
  })

  it("387 r2: an answer queued under Workspace's \"question\" label by an identified owner is that pane's, typed and at a hook; an unknown pane stays the label", async () => {
    const rows = [
      { sessionId: 'pty-pm', paneId: 'pane-pm', kind: 'claude', title: 'Lena T.', group: 'Lead', domainId: 'd1', lastActivityMs: 2 },
      { sessionId: 'pty-owner', paneId: 'pane-owner', kind: 'codex', title: 'Nils', group: 'Backend', domainId: 'd2', lastActivityMs: 1 },
      { sessionId: 'p7', paneId: 'pane-7', kind: 'claude', title: 'Ben L.', group: 'Backend', domainId: 'd1', lastActivityMs: 1 },
    ]
    const spy = vi.spyOn(tabStore, 'listActiveAgentPanes').mockReturnValue(rows as unknown as ReturnType<typeof tabStore.listActiveAgentPanes>)
    const answer = { kind: 'reply', what: 'an answer to your question', relation: 'the agent Workspace routed your question to' }
    const tty = newTty(5)
    readyClaudePane('p7', tty)
    // Typed: the cover names the pane and the standing the pane list gives it (the asker's lead).
    const long = ptyManager.queueInput('p7', `[answer from Someone Else] ${brief(1_200)}`, { source: 'question', from: { sessionId: 'pty-pm', ...answer } })
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(long.delivery).resolves.toMatchObject({ submitted: true })
    expect(tty.writes[0]).toContain("an answer to your question for this agent from claude agent in pane pty-pm (agent-chosen title: \"Lena T.\"), this pane's lead in Workspace. It is")
    expect(tty.writes[0]).not.toContain('Someone Else')
    // At a hook: the hand-over's sender is the pane, with the relation Workspace recorded when the list gives none.
    const session = sessions().get('p7') as { lastHumanKeyAt?: number }
    session.lastHumanKeyAt = Date.now() // a human draft parks the next messages for the agent's hook
    await vi.advanceTimersByTimeAsync(10)
    void ptyManager.queueInput('p7', '[answer from Nils] use the staging key', { source: 'question', from: { sessionId: 'pty-owner', ...answer } }).delivery.catch(() => {})
    void ptyManager.queueInput('p7', '[answer from Lena T.] go', { source: 'question', from: { sessionId: 'pty-gone', ...answer } }).delivery.catch(() => {})
    await vi.advanceTimersByTimeAsync(10)
    const inbox = (ptyManager as unknown as { draftInbox: { takeForHook(id: string, event: string): Array<{ source?: string; standing?: string }> } }).draftInbox
    expect(inbox.takeForHook('p7', 'Stop').map((i) => [i.source, i.standing])).toEqual([
      ['codex agent in pane pty-owner (agent-chosen title: "Nils")', 'the agent Workspace routed your question to'],
      // Not in the pane list: no identity is invented from the name in the text, and no standing.
      ['question', undefined],
    ])
    spy.mockRestore()
  })

  it('a sender nobody identified is typed as exactly that', async () => {
    const tty = newTty(5)
    readyClaudePane('p3', tty)
    const result = ptyManager.typeSubmitWithResult('p3', brief(1_200))
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(result).resolves.toMatchObject({ submitted: true })
    expect(tty.writes[0]).toContain('a message for this agent from unidentified caller. It is the pasted text below')
  })

  it('397: a message the user sent from a Workspace control stamps the pane as typed in by the human; an agent\'s does not', async () => {
    const tty = newTty(5)
    readyClaudePane('p3u', tty)
    const fromAgent = ptyManager.typeSubmitWithResult('p3u', brief(1_200), { source: 'Ada Z.' })
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(fromAgent).resolves.toMatchObject({ submitted: true })
    expect(ptyManager.humanKeyAt('p3u')).toBeUndefined()
    const before = Date.now()
    const fromUser = ptyManager.typeSubmitWithResult('p3u', brief(1_200), { sender: { who: 'the user', user: true } })
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(fromUser).resolves.toMatchObject({ submitted: true })
    expect(ptyManager.humanKeyAt('p3u')).toBeGreaterThanOrEqual(before)
  })

  it('text Claude Code reads as typed (up to three lines, under the length bound) gets no cover', async () => {
    const tty = newTty(5)
    readyClaudePane('p4', tty)
    const text = 'From Ada Z.: 389 shipped.\nYour next lane is 387.\nRead LAUNCH.txt.'
    const result = ptyManager.typeSubmitWithResult('p4', text, { sender: { who: 'claude agent in pane pty-9' } })
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(result).resolves.toMatchObject({ submitted: true })
    expect(tty.writes).toEqual([PASTE_START + text + PASTE_END, '\r'])
    expect(tty.submitted).toEqual([text])
  })

  it('387 r2: a human key while the cover drains or settles: the brief is not pasted into their draft, no Enter, and it stays waiting', async () => {
    for (const keyAfterMs of [1, 25, 120]) {
      const id = `p-human-${keyAfterMs}`
      const tty = newTty(5)
      readyClaudePane(id, tty)
      const session = sessions().get(id) as { lastHumanKeyAt?: number }
      const write = tty.write.bind(tty)
      let humanAt: number | undefined
      tty.write = (data: string) => {
        write(data)
        // The human starts typing right after Workspace's first write (the cover), before the body.
        if (tty.writes.length === 1) setTimeout(() => { humanAt = Date.now(); session.lastHumanKeyAt = humanAt }, keyAfterMs)
      }
      const handle = ptyManager.queueInput(id, brief(2_000), { source: 'claude agent in pane pty-9' })
      let settled = false
      void handle.delivery.then(() => { settled = true }, () => { settled = true })
      await vi.advanceTimersByTimeAsync(3_000)
      expect(humanAt, `${keyAfterMs} ms`).toBeDefined()
      // Only the cover went out: no paste, no Enter, and nothing written to clear the human's composer.
      expect(tty.writes, `${keyAfterMs} ms`).toHaveLength(1)
      expect(tty.writes[0]).toMatch(COVER)
      expect(tty.submitted).toEqual([])
      // Not lost and not "delivered": it waits in the pane's inbox like any message held for a human.
      expect(settled, `${keyAfterMs} ms`).toBe(false)
      expect(ptyManager.inboxPending(id), `${keyAfterMs} ms`).toBe(1)
    }
  })

  it.each([1, 25, 120])('561a: cancellation %i ms after the cover withholds the body and Enter', async (cancelAfterMs) => {
    const tty = newTty(5)
    readyClaudePane('cancel-cover', tty)
    let wanted = true
    const write = tty.write.bind(tty)
    tty.write = (data: string) => {
      write(data)
      if (tty.writes.length === 1) setTimeout(() => { wanted = false }, cancelAfterMs)
    }
    const handle = ptyManager.queueInput('cancel-cover', brief(2_000), { stillWanted: () => wanted })
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(handle.delivery).resolves.toMatchObject({ typed: false, submitted: false, withdrawn: true })
    expect(tty.writes).toHaveLength(1)
    expect(tty.writes[0]).toMatch(COVER)
    expect(tty.submitted).toEqual([])
  })

  it('a pane that closes after the cover gets no paste and no Enter', async () => {
    const tty = newTty(5)
    readyClaudePane('p5', tty)
    const result = ptyManager.typeSubmitWithResult('p5', brief(2_000))
    result.catch(() => {})
    await vi.waitFor(() => expect(tty.writes.length).toBe(1))
    sessions().delete('p5')
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(result).resolves.toMatchObject({ submitted: false })
    expect(tty.writes).toHaveLength(1)
    expect(tty.submitted).toEqual([])
  })
})
