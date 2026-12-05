import { describe, it, expect } from 'vitest'
import { isKeystrokeSubmit, isLoginCommand, loginHoldFor, loginNotice, trackComposerLine, LOGIN_NOTICE_WINDOW_MS, type InterceptPane } from './login-intercept'
import { LoginIntercept, type LoginInterceptDeps } from './login-intercept-host'

/** Login isolation s2 (170: a notice in the pane, never a card; keystroke evidence required). No credentials anywhere. */

const run = (chunks: string[]) => {
  let line: string | null = ''
  const submitted: Array<string | null> = []
  for (const c of chunks) { const t = trackComposerLine(line, c); line = t.line; if (t.submitted !== null || c.endsWith('\r')) submitted.push(t.submitted) }
  return { line, submitted }
}

describe('composer line tracker', () => {
  it('follows typed keys, backspace and clears; reports the line an Enter submits', () => {
    expect(run(['/', 'l', 'o', 'g', 'x', '\x7f', 'i', 'n', '\r']).submitted).toEqual(['/login'])
    expect(run(['hello', '\x15', '/login', '\r']).submitted).toEqual(['/login'])
    expect(run(['/login\r']).submitted).toEqual(['/login']) // pasted with its Enter
    expect(run(['/login\r\n']).submitted).toEqual(['/login'])
  })

  it('is unknown (never a false match) after navigation, a multi-line paste or a long line, until a clear or submit', () => {
    expect(run(['/lo', '\x1b[A', 'gin', '\r']).submitted).toEqual([null])
    expect(run(['x\r/login', '\r']).submitted).toEqual([null])
    expect(run(['a'.repeat(70), '\x15', '/login', '\r']).submitted).toEqual([null]) // unknown stays unknown: Ctrl-U clears one line only
    expect(run(['\x1b[I', '/login', '\x1b[O', '\r']).submitted).toEqual(['/login']) // focus reports are not keys
  })
})

describe('must not hold a human prompt (review s2 r1)', () => {
  const holds = (chunks: string[]) => run(chunks).submitted.some((s) => isLoginCommand(s))
  it('a newline inside a multi-line prompt (Option/Shift+Enter, `\\` continuation, pasted newline) keeps the tracker unknown until the composer is known empty', () => {
    expect(holds(['Please check why the build broke', '\x1b\r', '/log output is empty on 158', '\r'])).toBe(false) // the agent's repro
    expect(holds(['Please check', '\x1b\r', '/login', '\r'])).toBe(false)
    expect(holds(['Please check', '\x1b[13;2u', '/login', '\r'])).toBe(false) // kitty Shift+Enter
    expect(holds(['first line \\', '\r', '/login', '\r'])).toBe(false) // backslash continuation
    expect(holds(['first line\n/login', '\r'])).toBe(false)
    expect(holds(['notes', '\x1b\r', '/login', '\r', '/login', '\r'])).toBe(false) // still unknown after the unknown submit
    expect(holds(['draft', '\x03', '/login', '\r'])).toBe(false) // Ctrl-C: only pty-manager knows whether it emptied the composer
  })
  it('a one-line prompt that starts with /log is sent', () => {
    expect(holds(['/log why did the gate fail', '\r'])).toBe(false)
    expect(holds(['/login please explain', '\r'])).toBe(false)
  })
  it('still holds a bare /login on a known single line, including after Ctrl-U of a known line', () => {
    expect(holds(['/login', '\r'])).toBe(true)
    expect(holds(['oops', '\x15', '/log', '\r'])).toBe(true)
  })
})

describe('isLoginCommand', () => {
  it('matches /login and the completion prefixes, with arguments; nothing else', () => {
    for (const l of ['/login', ' /login ', '/log', '/logi']) expect(isLoginCommand(l), l).toBe(true)
    for (const l of ['/logout', '/lo', 'login', 'please /login', '/loginx', '/login --org x', '/log why did the gate fail', '/log output is empty on 158', null]) expect(isLoginCommand(l as string | null), String(l)).toBe(false)
  })
})

const pane = (paneId: string, over: Partial<InterceptPane> = {}): InterceptPane => ({ paneId, sessionId: `s-${paneId}`, title: paneId, kind: 'claude', accountProfileId: 'acct_default_claude', cwd: '/proj', domainId: 'dom', ...over })

describe('loginHoldFor', () => {
  it('holds only when other Claude panes share the profile', () => {
    const panes = [pane('orch'), pane('nils'), pane('priya', { accountProfileId: 'acct_max2aaaa' }), pane('cx', { kind: 'codex' })]
    expect(loginHoldFor('s-orch', panes)).toMatchObject({ pane: { paneId: 'orch' }, sharedWith: [{ paneId: 'nils' }] })
    expect(loginHoldFor('s-priya', panes)).toBeNull()
    expect(loginHoldFor('s-cx', panes)).toBeNull()
    expect(loginHoldFor('s-unknown', panes)).toBeNull()
  })

  it('the notice names the others and the way out; it is one terminal line plus a toast, never a card', () => {
    const n = loginNotice({ pane: pane('Orchestrator'), sharedWith: [pane('Nils Y.'), pane('Priya Z.')], profileLabel: 'Default Claude' })
    expect(n.title).toBe('/login held in "Orchestrator": add a new account, or re-sign Default Claude (2 other agents)')
    expect(n.detail).toContain('Nils Y., Priya Z.'); expect(n.detail).toMatch(/^Add a new account \(recommended\)/); expect(n.detail).toContain('type /login again within 60 s')
    expect(n.line.startsWith('[workspace] /login held. Add a new account (recommended)')).toBe(true)
    expect(n.actions).toEqual([{ label: 'Add account', action: 'accounts:add-from-login:Orchestrator', accent: true }]) // Part 3: add is the default
  })

  it('keystroke evidence: several chunks and a bare Enter = typed; one chunk (a paste or a restart replay) is not', () => {
    expect(isKeystrokeSubmit({ keystrokes: 6, bareEnter: true })).toBe(true)
    expect(isKeystrokeSubmit({ keystrokes: 2, bareEnter: true })).toBe(true)
    expect(isKeystrokeSubmit({ keystrokes: 1, bareEnter: true })).toBe(false)
    expect(isKeystrokeSubmit({ keystrokes: 6, bareEnter: false })).toBe(false)
    expect(isKeystrokeSubmit({ keystrokes: 0, bareEnter: false })).toBe(false)
  })
})

describe('LoginIntercept (170: in-pane notice, keystroke evidence, second /login passes)', () => {
  function fake(over: Partial<LoginInterceptDeps> = {}) {
    const log: string[] = []
    let now = 1_000_000
    const panes = [pane('orch', { title: 'Orchestrator' }), pane('nils', { title: 'Nils Y.' })]
    const d: LoginInterceptDeps = {
      panes: () => panes,
      profileLabel: () => 'Default Claude',
      wallSoon: () => false,
      notify: (t, _detail, urgent) => { log.push(`notify${urgent ? '!' : ''} ${t}`) },
      printInPane: (sid, line) => { log.push(`print ${sid} ${line.slice(0, 30)}`) },
      now: () => now,
      ...over,
    }
    return { d, log, w: new LoginIntercept(d), tick: (ms: number) => { now += ms } }
  }
  const typed = { keystrokes: 6, bareEnter: true }

  it('holds a typed shared-dir /login with a notice in the pane and a toast; lets everything else through', () => {
    const { w, log } = fake()
    expect(w.guard('s-orch', 'fix the tests', typed)).toBe(false)
    expect(w.guard('s-orch', '/login', typed)).toBe(true)
    expect(log).toEqual(['print s-orch [workspace] /login held. Add a', 'notify /login held in "Orchestrator": add a new account, or re-sign Default Claude (1 other agent)'])
    expect(log.some((l) => /card|post/.test(l))).toBe(false)
  })

  it('no keystroke evidence (a replayed or pasted /login) → passed through, no notice: the restart of 169 posted two of these', () => {
    const { w, log } = fake()
    expect(w.guard('s-orch', '/login', { keystrokes: 1, bareEnter: true })).toBe(false)
    expect(w.guard('s-orch', '/login', { keystrokes: 0, bareEnter: false })).toBe(false)
    expect(log).toEqual([])
  })

  it('a second typed /login within 60 s goes through (the human read the notice); after the window it is noticed again', () => {
    const { w, log, tick } = fake()
    expect(w.guard('s-orch', '/login', typed)).toBe(true)
    tick(30_000)
    expect(w.guard('s-orch', '/login', typed)).toBe(false)
    tick(LOGIN_NOTICE_WINDOW_MS + 1)
    expect(w.guard('s-orch', '/login', typed)).toBe(true)
    expect(log.filter((l) => l.startsWith('notify')).length).toBe(2)
  })

  it('a sole agent on its profile is never held; the notice is urgent only when the account is near its wall', () => {
    const { w } = fake({ panes: () => [pane('orch'), pane('priya', { accountProfileId: 'acct_other000' })] })
    expect(w.guard('s-orch', '/login', typed)).toBe(false)
    const u = fake({ wallSoon: () => true })
    expect(u.w.guard('s-orch', '/login', typed)).toBe(true)
    expect(u.log.at(-1)).toMatch(/^notify! /)
  })
})
