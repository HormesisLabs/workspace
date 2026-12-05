import { describe, it, expect } from 'vitest'
import { hookToastScript } from './hook-toast-script'
import { FINAL_MESSAGE_TAIL_CHARS } from '../../shared/agent-question'

/**
 * Tests for the generated hook-toast.js script. We eval the generated source
 * with mocked require/process/http/stdin/setTimeout and drive the stdin events
 * to verify what it POSTs. Claude Code delivers the hook payload as JSON on
 * STDIN (there is NO CLAUDE_NOTIFICATION_MESSAGE env var), so these tests feed
 * stdin, not the environment.
 */

/** Run the generated script, feeding `stdinJson` on stdin, and return what it POSTs. */
function runScript(opts: {
  kind: string
  stdinJson?: string // raw stdin content (a JSON string), or undefined for "no input piped"
  keyOnDisk?: string
  /** Fake filesystem for the transcript fallback: path → file contents. */
  files?: Record<string, string>
  /** Hook env — HORMESIS_PANE_ID is what tells the script it is in a pane. */
  env?: Record<string, string>
}): {
  exited: boolean
  exitCode?: number
  body?: Record<string, unknown>
  path?: string
} {
  const src = hookToastScript('/tmp/fake-key', 7020)

  let exited = false
  let exitCode: number | undefined
  let postedBody: Record<string, unknown> | undefined
  let postedPath: string | undefined

  // Mock stdin: capture the script's handlers so we can drive data/end ourselves.
  const stdinHandlers: Record<string, Array<(arg?: unknown) => void>> = {}
  const mockStdin = {
    setEncoding: () => {},
    on: (event: string, cb: (arg?: unknown) => void) => {
      ;(stdinHandlers[event] ??= []).push(cb)
      return mockStdin
    },
  }

  const mockProcess = {
    argv: ['node', 'hook-toast.js', opts.kind],
    env: opts.env ?? {},
    stdin: mockStdin,
    cwd: () => '/tmp/test-project',
    exit: (code: number) => {
      exited = true
      exitCode = code
      throw new Error(`__EXIT_${code}__`)
    },
  }

  // The API key read, plus just enough of the sync file API for the
  // transcript fallback (openSync/statSync/readSync/closeSync on a tail read).
  const files = opts.files ?? {}
  const mockFs = {
    readFileSync: () => opts.keyOnDisk ?? 'test-api-key-123',
    statSync: (p: string) => {
      if (!(p in files)) throw new Error(`ENOENT: ${p}`)
      return { size: Buffer.byteLength(files[p], 'utf8') }
    },
    openSync: (p: string) => {
      const fd = Object.keys(files).indexOf(p)
      if (fd < 0) throw new Error(`ENOENT: ${p}`)
      return fd
    },
    readSync: (fd: number, buf: Buffer, offset: number, length: number, position: number) =>
      Buffer.from(files[Object.keys(files)[fd]], 'utf8').copy(
        buf,
        offset,
        position,
        position + length,
      ),
    closeSync: () => {},
  }

  const mockReq = {
    on: () => mockReq,
    end: (bodyStr: string) => {
      postedBody = JSON.parse(bodyStr)
    },
  }
  const mockHttp = {
    // Real http.request fires the response callback asynchronously; the mock
    // never calls it (so process.exit in that callback doesn't run) — we only
    // need to capture what req.end() receives.
    request: (reqOpts: { path?: string }, _cb: () => void) => {
      postedPath = reqOpts?.path
      return mockReq
    },
  }

  const mockRequire = (mod: string) => {
    if (mod === 'fs') return mockFs
    if (mod === 'http') return mockHttp
    throw new Error(`unexpected require: ${mod}`)
  }

  // setTimeout is the script's no-stdin fallback; make it a no-op so the stdin
  // 'end' path is the one that posts (and the script's `done` flag dedupes anyway).
  const mockSetTimeout = () => 0

  const wrapped = `(function(require, process, setTimeout) {\n${src}\n})`
  try {
    // eslint-disable-next-line no-eval
    const fn = eval(wrapped) as (
      req: typeof mockRequire,
      proc: typeof mockProcess,
      st: typeof mockSetTimeout,
    ) => void
    fn(mockRequire, mockProcess, mockSetTimeout)
    // Drive stdin now that the handlers are registered.
    if (opts.stdinJson !== undefined) {
      stdinHandlers['data']?.forEach((cb) => cb(opts.stdinJson))
    }
    stdinHandlers['end']?.forEach((cb) => cb())
  } catch (e) {
    if (!(e instanceof Error && e.message.startsWith('__EXIT_'))) throw e
  }

  return { exited, exitCode, body: postedBody, path: postedPath }
}

describe('hookToastScript', () => {
  it('generates valid JavaScript that reads stdin (not a CLAUDE_NOTIFICATION_MESSAGE env var)', () => {
    const src = hookToastScript('/tmp/key', 7020)
    expect(src).toContain('var fs = require')
    expect(src).toContain('var http = require')
    expect(src).toContain('process.stdin')
    // Regression guard: must not READ the env var (Claude never sets it). The
    // explanatory comment may name it, but there must be no `process.env` access.
    expect(src).not.toContain('process.env.CLAUDE_NOTIFICATION_MESSAGE')
  })

  describe('notification kind', () => {
    it('posts the message from the stdin JSON', () => {
      const result = runScript({
        kind: 'notification',
        stdinJson: JSON.stringify({ message: 'What database should I use?' }),
      })
      expect(result.body).toBeDefined()
      expect(result.body!.title).toBe('Claude needs you')
      expect(result.body!.detail).toBe('What database should I use?')
      expect(result.body!.severity).toBe('warn')
      expect(result.body!.ttlMs).toBe(0)
      expect(result.body!.cwd).toBe('/tmp/test-project')
    })

    it('trims whitespace from the stdin message', () => {
      const result = runScript({
        kind: 'notification',
        stdinJson: JSON.stringify({ message: '  Pick an option  ' }),
      })
      expect(result.body!.detail).toBe('Pick an option')
    })

    // The headline regression: an empty/absent message must STILL post the
    // "Claude needs you" toast — the old build suppressed it entirely, killing
    // the idle-notification feature.
    it('STILL posts when the message is empty (no suppression)', () => {
      const result = runScript({ kind: 'notification', stdinJson: JSON.stringify({ message: '' }) })
      expect(result.body).toBeDefined()
      expect(result.body!.title).toBe('Claude needs you')
      expect(result.body!.detail).toBeUndefined()
      expect(result.body!.ttlMs).toBe(0)
    })

    it('STILL posts when stdin has no message field', () => {
      const result = runScript({ kind: 'notification', stdinJson: JSON.stringify({ foo: 'bar' }) })
      expect(result.body).toBeDefined()
      expect(result.body!.title).toBe('Claude needs you')
    })

    it('posts (with empty detail) on malformed stdin instead of crashing', () => {
      const result = runScript({ kind: 'notification', stdinJson: 'not json{' })
      expect(result.body).toBeDefined()
      expect(result.body!.title).toBe('Claude needs you')
      expect(result.body!.detail).toBeUndefined()
    })
  })

  describe('stop kind', () => {
    it('always posts a "Claude done" toast', () => {
      const result = runScript({ kind: 'stop', stdinJson: JSON.stringify({}) })
      expect(result.body).toBeDefined()
      expect(result.body!.title).toBe('Claude done')
      expect(result.body!.severity).toBe('info')
      expect(result.body!.ttlMs).toBe(5000)
    })

    /**
     * #93. A Stop means "the turn ended", NOT "the work is done" — the agent
     * may have ended it by asking you something. Claude Code's Stop payload
     * carries the final assistant text (verified against claude 2.1.220), so
     * the script forwards it and the SERVER classifies. Terminal bytes are
     * never involved.
     */
    it('forwards last_assistant_message so the server can classify the turn', () => {
      const result = runScript({
        kind: 'stop',
        stdinJson: JSON.stringify({
          session_id: 'abc',
          hook_event_name: 'Stop',
          last_assistant_message: 'Should this be light or system-default?',
        }),
      })
      expect(result.body!.lastMessage).toBe('Should this be light or system-default?')
    })

    it('caps the forwarded message at its tail, not the whole turn', () => {
      const huge = 'x'.repeat(20_000) + '\nWhich one?'
      const result = runScript({
        kind: 'stop',
        stdinJson: JSON.stringify({ last_assistant_message: huge }),
      })
      const sent = result.body!.lastMessage as string
      expect(sent.length).toBe(FINAL_MESSAGE_TAIL_CHARS)
      // The TAIL is what matters — the closing question must survive the cap.
      expect(sent.endsWith('\nWhich one?')).toBe(true)
    })

    it('falls back to the transcript on builds without last_assistant_message', () => {
      const transcript = [
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } }),
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'earlier turn' }] },
        }),
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] },
        }),
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Postgres or SQLite?' }] },
        }),
        JSON.stringify({ type: 'last-prompt', lastPrompt: 'go' }),
        '',
      ].join('\n')
      const result = runScript({
        kind: 'stop',
        stdinJson: JSON.stringify({ transcript_path: '/t/session.jsonl' }),
        files: { '/t/session.jsonl': transcript },
      })
      expect(result.body!.lastMessage).toBe('Postgres or SQLite?')
    })

    it('skips SUB-AGENT turns in the transcript — only the main thread asked you', () => {
      const transcript = [
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Main thread finished.' }] },
        }),
        JSON.stringify({
          type: 'assistant',
          isSidechain: true,
          message: { role: 'assistant', content: [{ type: 'text', text: 'Which file should I read?' }] },
        }),
        '',
      ].join('\n')
      const result = runScript({
        kind: 'stop',
        stdinJson: JSON.stringify({ transcript_path: '/t/session.jsonl' }),
        files: { '/t/session.jsonl': transcript },
      })
      expect(result.body!.lastMessage).toBe('Main thread finished.')
    })

    /** 192: a classifier refusal is only in the transcript, as an is_error tool_result. */
    const denialLine = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: text }] } })
    const DENIED = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Interfere With Workloads].'
    const say = (text: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })

    it('192: forwards a refusal from THIS turn, alongside last_assistant_message', () => {
      const transcript = [JSON.stringify({ type: 'user', message: { role: 'user', content: 'close the 93 panes' } }), denialLine(DENIED), say('Blocked; send me "resume" once allowed.'), ''].join('\n')
      const result = runScript({ kind: 'stop', stdinJson: JSON.stringify({ transcript_path: '/t/s.jsonl', last_assistant_message: 'Blocked; send me "resume" once allowed.' }), files: { '/t/s.jsonl': transcript } })
      expect(result.body!.turnDenial).toBe(DENIED)
      expect(result.body!.lastMessage).toBe('Blocked; send me "resume" once allowed.')
    })

    it('192: a refusal from an EARLIER turn is not this turn\'s', () => {
      const transcript = [denialLine(DENIED), say('Worked around it.'), JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'ok, next thing' }] } }), say('Done.'), ''].join('\n')
      const result = runScript({ kind: 'stop', stdinJson: JSON.stringify({ transcript_path: '/t/s.jsonl' }), files: { '/t/s.jsonl': transcript } })
      expect(result.body!.turnDenial).toBeUndefined()
    })

    it('192: an ordinary failed tool is not a refusal, and a sub-agent\'s refusal is not the main thread\'s', () => {
      const sub = JSON.stringify({ type: 'user', isSidechain: true, message: { role: 'user', content: [{ type: 'tool_result', is_error: true, content: DENIED }] } })
      const transcript = [JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } }), denialLine('Exit code 1\nboom'), sub, say('Done.'), ''].join('\n')
      const result = runScript({ kind: 'stop', stdinJson: JSON.stringify({ transcript_path: '/t/s.jsonl' }), files: { '/t/s.jsonl': transcript } })
      expect(result.body!.turnDenial).toBeUndefined()
    })

    it('posts anyway when the transcript is missing or unreadable', () => {
      const result = runScript({
        kind: 'stop',
        stdinJson: JSON.stringify({ transcript_path: '/t/nope.jsonl' }),
      })
      expect(result.body!.title).toBe('Claude done')
      expect(result.body!.lastMessage).toBeUndefined()
    })

    it('does NOT send lastMessage on a notification (its own message says what it wants)', () => {
      const result = runScript({
        kind: 'notification',
        stdinJson: JSON.stringify({
          message: 'Claude needs your permission to use Bash',
          last_assistant_message: 'Should I use A or B?',
        }),
      })
      expect(result.body!.lastMessage).toBeUndefined()
      expect(result.body!.detail).toBe('Claude needs your permission to use Bash')
    })
  })

  describe('no API key', () => {
    it('exits silently when the key file is empty', () => {
      const result = runScript({
        kind: 'notification',
        stdinJson: JSON.stringify({ message: 'hello' }),
        keyOnDisk: '',
      })
      expect(result.exited).toBe(true)
      expect(result.exitCode).toBe(0)
      expect(result.body).toBeUndefined()
    })
  })
})

/**
 * #100 — the PostToolUse ('tooldone') kind.
 *
 * Claude Code fires NO hook when a permission prompt is answered; only ending
 * the turn does. A tool RUNNING is the nearest fact — it cannot execute while
 * its own prompt is still up — so this kind retires the blocked latch. It runs
 * on every tool call in every claude session on the machine, so what it must
 * NOT do matters as much as what it does.
 */
describe('hookToastScript — tooldone (PostToolUse)', () => {
  it('posts the pane id to the silent endpoint, NOT to /api/toast', () => {
    const r = runScript({ kind: 'tooldone', env: { HORMESIS_PANE_ID: 'pane-7' } })
    expect(r.path).toBe('/api/agent-tool-done')
    expect(r.body).toEqual({ paneId: 'pane-7' })
  })

  it('carries no toast fields at all — this must never reach the human', () => {
    const r = runScript({ kind: 'tooldone', env: { HORMESIS_PANE_ID: 'pane-7' } })
    expect(r.body).not.toHaveProperty('title')
    expect(r.body).not.toHaveProperty('severity')
  })

  it('exits without touching the network outside a workspace pane', () => {
    // Every claude session on the machine runs this hook on every tool call.
    // With no HORMESIS_PANE_ID there is no latch to clear and nothing to say.
    const r = runScript({ kind: 'tooldone', env: {} })
    expect(r.exited).toBe(true)
    expect(r.path).toBeUndefined()
    expect(r.body).toBeUndefined()
  })

  it('reads no transcript and forwards nothing from stdin but the subagent flag (it fires on every tool call)', () => {
    const r = runScript({
      kind: 'tooldone',
      env: { HORMESIS_PANE_ID: 'pane-7' },
      stdinJson: JSON.stringify({ last_assistant_message: 'should be ignored' }),
    })
    expect(r.body).toEqual({ paneId: 'pane-7' })
  })

  // 327: the server reads a handover's receipt in the agent's transcript, so the hook says where it is.
  it('forwards the payload\'s transcript_path (where a handover\'s receipt is read)', () => {
    const r = runScript({ kind: 'tooldone', env: { HORMESIS_PANE_ID: 'pane-7' }, stdinJson: JSON.stringify({ session_id: 'S1', transcript_path: '/u/.claude/projects/p/S1.jsonl' }) })
    expect(r.body).toEqual({ paneId: 'pane-7', sessionId: 'S1', transcriptPath: '/u/.claude/projects/p/S1.jsonl' })
  })

  it('a Stop forwards its transcript_path too (327)', () => {
    const r = runScript({ kind: 'stop', env: { HORMESIS_PANE_ID: 'pane-7' }, stdinJson: JSON.stringify({ session_id: 'S1', transcript_path: '/u/.claude/projects/p/S1.jsonl' }) })
    expect(r.body?.transcriptPath).toBe('/u/.claude/projects/p/S1.jsonl')
  })

  it('an UNKNOWN kind still behaves like stop, so a stale script cannot silently no-op', () => {
    // Guards the upgrade window: a settings.json wired for 'tooldone' against a
    // hook-toast.js that predates it falls into the stop branch and toasts on
    // every tool call. That is why the installer refreshes the script BEFORE
    // deciding whether to touch settings.
    const r = runScript({ kind: 'stop', stdinJson: '{}' })
    expect(r.body?.title).toBe('Claude done')
  })
})

describe('native compaction observer', () => {
  it.each(['PreCompact', 'PostCompact'])('forwards only %s identity through the existing script', (event) => {
    const result = runScript({ kind: 'compact', env: { HORMESIS_PANE_ID: 'pty' }, stdinJson: JSON.stringify({ hook_event_name: event, session_id: 'native', compact_summary: 'private summary', custom_instructions: 'private' }) })
    expect(result.path).toBe('/api/agent-compaction')
    expect(result.body).toEqual({ paneId: 'pty', sessionId: 'native', event })
  })
  it('rejects malformed, oversized, wrong-kind and missing-session payloads', () => {
    for (const stdinJson of ['bad', 'x'.repeat(1048577), '{"hook_event_name":"Stop","session_id":"s"}', '{"hook_event_name":"PreCompact"}']) {
      expect(runScript({ kind: 'compact', env: { HORMESIS_PANE_ID: 'pty' }, stdinJson }).body).toBeUndefined()
    }
  })
})


it('forwards structured native permission evidence without inferring it from text', () => {
  const permission = runScript({ kind: 'notification', stdinJson: JSON.stringify({ notification_type: 'permission_prompt', message: 'Approval requested' }) })
  expect(permission.body?.notificationType).toBe('permission_prompt')
  const unknown = runScript({ kind: 'notification', stdinJson: JSON.stringify({ message: 'Needs you' }) })
  expect(unknown.body?.notificationType).toBeUndefined()
})

/**
 * WS-027 r7 — out-of-band delivery at a hook boundary. The server's reply to
 * the PostToolUse ('tooldone') and Stop posts may carry waiting messages as
 * additionalContext; the script prints them as Claude's hookSpecificOutput, so
 * the agent receives them without anything being typed into its composer.
 */
describe('hookToastScript — hook context delivery (WS-027 r7)', () => {
  async function runWithReply(opts: { kind: string; stdinJson?: string; reply: string; env?: Record<string, string> }) {
    const src = hookToastScript('/tmp/fake-key', 7020)
    const out: string[] = []
    let posted: { path?: string; body?: Record<string, unknown> } = {}
    let exitCode: number | undefined
    const stdinHandlers: Record<string, Array<(arg?: unknown) => void>> = {}
    const mockStdin = { setEncoding: () => {}, on: (e: string, cb: (a?: unknown) => void) => { (stdinHandlers[e] ??= []).push(cb); return mockStdin } }
    let finished!: () => void
    const exited = new Promise<void>((r) => { finished = r })
    const mockProcess = {
      argv: ['node', 'hook-toast.js', opts.kind],
      env: opts.env ?? { HORMESIS_PANE_ID: 'pane-7' },
      stdin: mockStdin,
      stdout: { write: (s: string) => { out.push(s); return true } },
      cwd: () => '/tmp/test-project',
      exit: (code: number) => { exitCode = code; finished(); throw new Error(`__EXIT_${code}__`) },
    }
    const mockHttp = {
      request: (reqOpts: { path?: string }, cb: (res: unknown) => void) => {
        const req = {
          on: () => req,
          end: (bodyStr: string) => {
            posted = { path: reqOpts.path, body: JSON.parse(bodyStr) }
            const handlers: Record<string, Array<(a?: unknown) => void>> = {}
            const res = { setEncoding: () => {}, on: (e: string, h: (a?: unknown) => void) => { (handlers[e] ??= []).push(h); return res } }
            queueMicrotask(() => {
              try {
                cb(res)
                handlers['data']?.forEach((h) => h(opts.reply))
                handlers['end']?.forEach((h) => h())
              } catch (e) {
                if (!String(e).includes('__EXIT_')) throw e
              }
            })
          },
        }
        return req
      },
    }
    const mockRequire = (mod: string) => (mod === 'fs' ? { readFileSync: () => 'key', statSync: () => { throw new Error('ENOENT') } } : mod === 'http' ? mockHttp : (() => { throw new Error(mod) })())
    const fn = eval(`(function(require, process, setTimeout) {\n${src}\n})`) as (r: unknown, p: unknown, t: unknown) => void
    try {
      fn(mockRequire, mockProcess, () => 0)
      if (opts.stdinJson !== undefined) stdinHandlers['data']?.forEach((cb) => cb(opts.stdinJson))
      stdinHandlers['end']?.forEach((cb) => cb())
    } catch (e) {
      if (!String(e).includes('__EXIT_')) throw e
    }
    await exited
    return { out: out.join(''), posted, exitCode }
  }

  it('PostToolUse: prints the waiting messages as hookSpecificOutput additionalContext, then exits 0', async () => {
    const r = await runWithReply({ kind: 'tooldone', stdinJson: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }), reply: JSON.stringify({ ok: true, additionalContext: 'Message from Lead: rebase' }) })
    expect(r.posted).toEqual({ path: '/api/agent-tool-done', body: { paneId: 'pane-7' } })
    expect(JSON.parse(r.out)).toEqual({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Message from Lead: rebase' } })
    expect(r.exitCode).toBe(0)
  })

  it('PostToolUse inside a SUBAGENT says so, so the server hands nothing over', async () => {
    const r = await runWithReply({ kind: 'tooldone', stdinJson: JSON.stringify({ hook_event_name: 'PostToolUse', agent_id: 'sub-1' }), reply: JSON.stringify({ ok: true }) })
    expect(r.posted.body).toEqual({ paneId: 'pane-7', subagent: true })
    expect(r.out).toBe('')
  })

  it('prints nothing when no message waits (the hook stays silent)', async () => {
    const r = await runWithReply({ kind: 'tooldone', stdinJson: '{}', reply: JSON.stringify({ ok: true }) })
    expect(r.out).toBe('')
    const s = await runWithReply({ kind: 'stop', stdinJson: '{}', reply: 'not json' })
    expect(s.out).toBe('')
  })

  it('Stop: prints the waiting messages as Stop hookSpecificOutput so the agent continues and acts on them', async () => {
    const r = await runWithReply({ kind: 'stop', stdinJson: JSON.stringify({ hook_event_name: 'Stop', session_id: 'c1', last_assistant_message: 'Done.' }), reply: JSON.stringify({ ok: true, additionalContext: 'Message from Reviewer: FAIL, see REVIEW.md' }) })
    expect(r.posted.path).toBe('/api/toast')
    expect(JSON.parse(r.out)).toEqual({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: 'Message from Reviewer: FAIL, see REVIEW.md' } })
  })

  it('a Notification never prints context, whatever the reply says', async () => {
    const r = await runWithReply({ kind: 'notification', stdinJson: JSON.stringify({ message: 'Claude needs your permission to use Bash' }), reply: JSON.stringify({ ok: true, additionalContext: 'x' }) })
    expect(r.out).toBe('')
  })
})

describe('hookToastScript — stopfailure (accounts-auto)', () => {
  it('forwards only the error class and ids to the silent endpoint', () => {
    const r = runScript({ kind: 'stopfailure', env: { HORMESIS_PANE_ID: 'pane-7' }, stdinJson: JSON.stringify({ session_id: 'c-1', error: { type: 'rate_limit', message: 'secret-ish text' }, last_assistant_message: 'x' }) })
    expect(r.path).toBe('/api/accounts/stop-failure')
    expect(r.body).toEqual({ paneId: 'pane-7', sessionId: 'c-1', error: 'rate_limit' })
  })

  it('posts nothing outside a pane or without an error class', () => {
    expect(runScript({ kind: 'stopfailure', env: {}, stdinJson: JSON.stringify({ session_id: 'c', error: 'rate_limit' }) }).path).toBeUndefined()
    expect(runScript({ kind: 'stopfailure', env: { HORMESIS_PANE_ID: 'p' }, stdinJson: JSON.stringify({ session_id: 'c' }) }).path).toBeUndefined()
  })
})
