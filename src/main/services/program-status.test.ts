import { describe, it, expect } from 'vitest'
import {
  MAX_APP_BYTES, MAX_ID_BYTES, MAX_ID_DEPTH, MAX_KEY_BYTES, MAX_MSG_DECODED, MAX_MSG_ENCODED, MAX_RECORDS, MAX_REPLIES_PER_SECOND,
  MAX_SEQUENCE_BYTES, MAX_TITLE_DECODED, MAX_TITLE_ENCODED,
  HUNG_MS, ProgramStatusRecords, ProgramStatusScanner, ProgramStatusTracker, parseProgramStatus, reportIsHung, reportedPaneState,
  type ProgramStatusEvent, type ProgramStatusFact,
} from './program-status'
import { STALL_DEFAULTS } from '../../shared/pulse'
import { ANTIGRAVITY_START, CLAUDE_2_1_318, CODEX_0_166_0 } from './program-status.fixtures'
import { TRUST_DIALOG, TERMS_DIALOG } from './agent-dialogs.fixtures'
import { AGENT_BUSY_WINDOW_MS } from '../../shared/agent-busy'

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
const osc = (body: string, end = '\x07') => `\x1b]7501;${body}${end}`
const reports = (events: ProgramStatusEvent[]) => events.flatMap((e) => (e.type === 'report' ? [e.report] : []))

describe('parseProgramStatus: the grammar', () => {
  it('reads every key of a full report', () => {
    expect(parseProgramStatus('state=blocked:id=a/b:kind=auth:progress=40:app=claude-code:title=VGl0bGU=:msg=SGk=')).toEqual({
      state: 'blocked', id: 'a/b', kind: 'auth', progress: 40, app: 'claude-code',
    })
  })
  it('reads the spec\'s own example', () => {
    expect(parseProgramStatus('state=blocked:kind=permission:app=terraform:msg=QXBwbHkgMyB0byBhZGQsIDEgdG8gY2hhbmdlLCAwIHRvIGRlc3Ryb3k/')).toEqual({ state: 'blocked', kind: 'permission', app: 'terraform' })
  })
  it('requires a known state, so a later state never turns into idle here', () => {
    expect(parseProgramStatus('app=x')).toBeNull()
    expect(parseProgramStatus('state=paused')).toBeNull()
    expect(parseProgramStatus('state=')).toBeNull()
    expect(parseProgramStatus('')).toBeNull()
  })
  it('ignores unknown keys, last value wins, whitespace around keys and values goes', () => {
    expect(parseProgramStatus('state=idle:future=1')).toEqual({ state: 'idle' })
    expect(parseProgramStatus('state=idle:state=working')).toEqual({ state: 'working' })
    expect(parseProgramStatus(' state = working : app = cargo ')).toEqual({ state: 'working', app: 'cargo' })
  })
  it('skips a malformed pair and keeps the rest: no =, empty key, a byte outside the value set', () => {
    expect(parseProgramStatus('nonsense:state=idle')).toEqual({ state: 'idle' })
    expect(parseProgramStatus('=x:state=idle')).toEqual({ state: 'idle' })
    expect(parseProgramStatus('state=idle:app=bad!value')).toEqual({ state: 'idle' })
    expect(parseProgramStatus('STATE=idle:state=done')).toEqual({ state: 'done' })
  })
  it('a skipped pair can be the state, and then nothing is left', () => {
    expect(parseProgramStatus('state=idle!')).toBeNull()
  })
  it('keeps kind only on blocked and progress only on working or blocked', () => {
    expect(parseProgramStatus('state=idle:kind=auth:progress=10')).toEqual({ state: 'idle' })
    expect(parseProgramStatus('state=working:kind=auth:progress=10')).toEqual({ state: 'working', progress: 10 })
    expect(parseProgramStatus('state=blocked:kind=magic')).toEqual({ state: 'blocked' })
  })
  it('treats any progress but an integer 0 to 100 as absent', () => {
    for (const bad of ['101', '-1', '1.5', 'half', '1000', '']) expect(parseProgramStatus(`state=working:progress=${bad}`)).toEqual({ state: 'working' })
    expect(parseProgramStatus('state=working:progress=0')).toEqual({ state: 'working', progress: 0 })
    expect(parseProgramStatus('state=working:progress=100')).toEqual({ state: 'working', progress: 100 })
  })
  it('treats an app outside its character set as absent', () => {
    expect(parseProgramStatus('state=idle:app=a,b')).toEqual({ state: 'idle' })
    expect(parseProgramStatus('state=idle:app=')).toEqual({ state: 'idle' })
  })
  it('ignores a report with a bad id, never falling back to the root', () => {
    for (const id of ['', 'a//b', '/a', 'a/', 'a,b', 'a=b']) expect(parseProgramStatus(`state=idle:id=${id}`)).toBeNull()
    expect(parseProgramStatus('state=idle:id=build/test-1.a+b_c')).toEqual({ state: 'idle', id: 'build/test-1.a+b_c' })
  })
  it('reads clear, with and without an id', () => {
    expect(parseProgramStatus('state=clear')).toEqual({ state: 'clear' })
    expect(parseProgramStatus('state=clear:id=us-east')).toEqual({ state: 'clear', id: 'us-east' })
  })
})

describe('parseProgramStatus: base64 text', () => {
  it('accepts standard base64 with or without padding', () => {
    expect(parseProgramStatus('state=idle:msg=SGk=')).toEqual({ state: 'idle' })
    expect(parseProgramStatus('state=idle:msg=SGk')).toEqual({ state: 'idle' })
    expect(parseProgramStatus(`state=idle:msg=${b64('Tea · Coffee')}`)).toEqual({ state: 'idle' })
  })
  it('discards the whole report on text that does not decode', () => {
    for (const bad of ['not_base64', 'a-b', 'A', 'AAAAA', 'SGk==', 'S=Gk', '=']) expect(parseProgramStatus(`state=idle:msg=${bad}`)).toBeNull()
    expect(parseProgramStatus('state=idle:title=not_base64')).toBeNull()
  })
  it('discards it on invalid UTF-8', () => {
    expect(parseProgramStatus(`state=idle:msg=${Buffer.from([0xff, 0xfe]).toString('base64')}`)).toBeNull()
  })
  it('discards it on any control character: C0, DEL, C1, newline, tab', () => {
    for (const ch of ['\u0000', '\u0007', '\t', '\n', '\u001b', '\u007f', '\u0080', '\u009f']) {
      expect(parseProgramStatus(`state=idle:msg=${b64(`a${ch}b`)}`)).toBeNull()
      expect(parseProgramStatus(`state=idle:title=${b64(`a${ch}b`)}`)).toBeNull()
    }
  })
})

describe('parseProgramStatus: limits, on each side of the line', () => {
  it('key', () => {
    expect(parseProgramStatus(`state=idle:${'k'.repeat(MAX_KEY_BYTES)}=1`)).toEqual({ state: 'idle' })
    expect(parseProgramStatus(`state=idle:${'k'.repeat(MAX_KEY_BYTES + 1)}=1`)).toBeNull()
  })
  it('msg, encoded size checked before decoding, decoded size after', () => {
    expect(parseProgramStatus(`state=idle:msg=${b64('a'.repeat(MAX_MSG_DECODED))}`)).toEqual({ state: 'idle' })
    expect(parseProgramStatus(`state=idle:msg=${b64('a'.repeat(MAX_MSG_DECODED + 1))}`)).toBeNull()
    expect(parseProgramStatus(`state=idle:msg=${'A'.repeat(MAX_MSG_ENCODED + 1)}`)).toBeNull()
  })
  it('title', () => {
    expect(parseProgramStatus(`state=idle:title=${b64('a'.repeat(MAX_TITLE_DECODED))}`)).toEqual({ state: 'idle' })
    expect(parseProgramStatus(`state=idle:title=${b64('a'.repeat(MAX_TITLE_DECODED + 1))}`)).toBeNull()
    expect(parseProgramStatus(`state=idle:title=${'A'.repeat(MAX_TITLE_ENCODED + 1)}`)).toBeNull()
  })
  it('app', () => {
    expect(parseProgramStatus(`state=idle:app=${'a'.repeat(MAX_APP_BYTES)}`)).toEqual({ state: 'idle', app: 'a'.repeat(MAX_APP_BYTES) })
    expect(parseProgramStatus(`state=idle:app=${'a'.repeat(MAX_APP_BYTES + 1)}`)).toBeNull()
  })
  it('id: 32 per segment, 8 levels, 128 in all', () => {
    expect(parseProgramStatus(`state=idle:id=${'a'.repeat(32)}`)?.id).toBe('a'.repeat(32))
    expect(parseProgramStatus(`state=idle:id=${'a'.repeat(33)}`)).toBeNull()
    expect(parseProgramStatus(`state=idle:id=${Array(MAX_ID_DEPTH).fill('a').join('/')}`)).not.toBeNull()
    expect(parseProgramStatus(`state=idle:id=${Array(MAX_ID_DEPTH + 1).fill('a').join('/')}`)).toBeNull()
    const long = Array(5).fill('a'.repeat(32)).join('/')
    expect(long.length).toBeGreaterThan(MAX_ID_BYTES)
    expect(parseProgramStatus(`state=idle:id=${long}`)).toBeNull()
  })
  it('a limit broken anywhere discards the whole report, a valid state included', () => {
    expect(parseProgramStatus(`state=working:app=cargo:msg=${'A'.repeat(MAX_MSG_ENCODED + 1)}`)).toBeNull()
  })
})

describe('ProgramStatusScanner', () => {
  const scan = (...chunks: string[]) => { const s = new ProgramStatusScanner(); return chunks.flatMap((c) => s.push(c)) }

  it('reads BEL and ST, and tells a query from a report', () => {
    expect(scan(osc('?'))).toEqual([{ type: 'query', terminator: '\x07' }])
    expect(scan(osc('?', '\x1b\\'))).toEqual([{ type: 'query', terminator: '\x1b\\' }])
    expect(scan(osc('state=idle', '\x1b\\'))).toEqual([{ type: 'report', report: { state: 'idle' } }])
  })
  it('finds reports among TUI bytes, without touching anything else', () => {
    expect(reports(scan(`${TRUST_DIALOG}${osc('state=working')}\x1b[2J${TERMS_DIALOG}`))).toEqual([{ state: 'working' }])
  })
  it('sees the real query inside the terms dialog capture of 230', () => {
    expect(scan(TERMS_DIALOG).filter((e) => e.type === 'query')).toEqual([{ type: 'query', terminator: '\x07' }])
  })
  it('passes other OSCs by, including ones that start alike', () => {
    expect(scan('\x1b]0;title\x07\x1b]750;x\x07\x1b]75011;state=idle\x07\x1b]1337;a\x07')).toEqual([])
  })
  it('an ESC, CAN or SUB aborts a report, and an ESC may start the next sequence', () => {
    expect(scan('\x1b]7501;state=idle\x18')).toEqual([])
    expect(scan('\x1b]7501;state=idle\x1a')).toEqual([])
    expect(scan('\x1b]7501;state=idle\x1b[2J')).toEqual([])
    expect(reports(scan(`\x1b]7501;state=idle${osc('state=working')}`))).toEqual([{ state: 'working' }])
  })
  it('marks a shell prompt, not Claude\'s turn mark and not the other 133 marks', () => {
    expect(scan('\x1b]133;A\x07')).toEqual([{ type: 'prompt' }])
    expect(scan('\x1b]133;A;aid=1\x1b\\')).toEqual([{ type: 'prompt' }])
    expect(scan('\x1b]133;A;redraw=0\x07')).toEqual([])
    expect(scan('\x1b]133;B\x07\x1b]133;C\x07\x1b]133;D;0\x07')).toEqual([])
  })
  it('reads RIS, and DECSTR is not one', () => {
    expect(scan('\x1bc')).toEqual([{ type: 'reset' }])
    expect(scan('\x1b[!p')).toEqual([])
  })
  it('a sequence of exactly the limit is read; one byte more is dropped', () => {
    const fit = (extra: number) => osc(`state=idle:x=${'a'.repeat(MAX_SEQUENCE_BYTES - 'x\x1b]7501;state=idle:x=\x07'.length + 1 + extra)}`)
    expect(Buffer.byteLength(fit(0))).toBe(MAX_SEQUENCE_BYTES)
    expect(reports(scan(fit(0)))).toEqual([{ state: 'idle' }])
    expect(reports(scan(fit(1)))).toEqual([])
  })
  it('counts the limit in bytes, not characters', () => {
    const body = `state=idle:x=${'é'.repeat(MAX_SEQUENCE_BYTES / 2)}`
    expect(body.length).toBeLessThan(MAX_SEQUENCE_BYTES)
    expect(reports(scan(osc(body)))).toEqual([])
  })
  it('an oversized report dropped mid-stream leaves the scanner in step', () => {
    const flood = 'A'.repeat(MAX_SEQUENCE_BYTES * 3)
    expect(reports(scan('\x1b]7501;state=idle:x=', flood, flood, `\x07${osc('state=done')}`))).toEqual([{ state: 'done' }])
    expect(reports(scan('\x1b]7501;state=idle:x=', flood, `\x1b\\${osc('state=done')}`))).toEqual([{ state: 'done' }])
    expect(reports(scan('\x1b]7501;state=idle:x=', flood, `\x18${osc('state=done')}`))).toEqual([{ state: 'done' }])
    expect(reports(scan('\x1b]7501;state=idle:x=', flood, osc('state=done')))).toEqual([{ state: 'done' }])
  })
  it('leaves skip mode at the sequence\'s end, so plain output is free again', () => {
    const s = new ProgramStatusScanner()
    const skipping = () => (s as unknown as { skipping: boolean }).skipping
    s.push(`\x1b]7501;state=idle:x=${'A'.repeat(MAX_SEQUENCE_BYTES * 2)}`)
    expect(skipping()).toBe(true)
    s.push('still the same sequence')
    expect(skipping()).toBe(true)
    s.push('\x07')
    expect(skipping()).toBe(false)
  })
  it('never holds more than one sequence, however long the stream', () => {
    const s = new ProgramStatusScanner()
    const held = () => (s as unknown as { carry: string }).carry.length
    s.push('\x1b]7501;')
    for (let i = 0; i < 200; i++) { s.push('A'.repeat(1000)); expect(held()).toBeLessThanOrEqual(MAX_SEQUENCE_BYTES) }
  })
  it('a stream with no ESC costs nothing and holds nothing', () => {
    const s = new ProgramStatusScanner()
    expect(s.push('plain output\r\n')).toEqual([])
    expect((s as unknown as { carry: string }).carry).toBe('')
  })
})

describe('the real bytes', () => {
  const noise = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m working\r\n'
  const play = (sequences: string[], chunk: number) => {
    const stream = sequences.join(noise)
    const s = new ProgramStatusScanner()
    const events: ProgramStatusEvent[] = []
    for (let i = 0; i < stream.length; i += chunk) events.push(...s.push(stream.slice(i, i + chunk)))
    return events
  }
  it('every chunk size finds every sequence, in order', () => {
    for (const capture of [CLAUDE_2_1_318, CODEX_0_166_0, ANTIGRAVITY_START]) {
      const whole = play(capture, Infinity)
      expect(whole).toHaveLength(capture.length)
      for (let chunk = 1; chunk < 200; chunk++) expect(play(capture, chunk)).toEqual(whole)
    }
  })
  it('Claude walks idle, working, done, blocked with its kinds, and ends with nothing left', () => {
    const records = new ProgramStatusRecords()
    const seen: Array<string | undefined> = []
    for (const r of reports(play(CLAUDE_2_1_318, Infinity))) { records.apply(r, 1); seen.push(records.current()?.state === 'blocked' ? `blocked/${records.current()?.kind}` : records.current()?.state) }
    expect(seen).toEqual(['idle', 'working', 'done', 'working', 'blocked/permission', 'idle', 'working', 'blocked/question', 'idle', 'working', 'idle', 'working', undefined, undefined, undefined])
    expect(records.size).toBe(0)
  })
  it('Codex says who it is and what blocks it', () => {
    const blocked = reports(play(CODEX_0_166_0, Infinity)).find((r) => r.state === 'blocked')
    expect(blocked).toEqual({ state: 'blocked', kind: 'permission', app: 'codex' })
  })
  it('the keys may come in any order', () => {
    expect(reports(play(ANTIGRAVITY_START, Infinity))[0]).toEqual({ state: 'blocked', kind: 'auth', app: 'antigravity' })
  })
})

describe('fuzz', () => {
  /** Seeded, so a failure replays. */
  const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  // Loose bytes to break the scanner, whole sequences so a run really produces events.
  const ATOMS = ['\x1b', ']', '7501', ';', '?', ':', '=', '\x07', '\\', 'c', 'state', 'idle', 'working', 'blocked', 'clear', 'msg', 'id', 'kind', 'auth', '/', 'a', 'é', '\x18', '\x1a', '133', 'A', '\x1b]7501;', '\x1b]133;', '─', '\n',
    '\x1b]7501;state=working\x07', '\x1b]7501;state=done:app=codex\x1b\\', '\x1b]7501;?\x07', '\x1b]7501;state=blocked:kind=auth\x07', '\x1b]133;A\x07', '\x1b]7501;state=idle', 'state=idle\x07', '\x1b[2J']
  const stream = (next: () => number, atoms: number) => Array.from({ length: atoms }, () => ATOMS[Math.floor(next() * ATOMS.length)]).join('')

  it('any bytes, any split: no throw, the same events as one push, and the carry stays bounded', () => {
    const seen = new Set<string>()
    let total = 0
    for (let seed = 1; seed <= 400; seed++) {
      const next = rng(seed)
      const text = stream(next, 400)
      const whole = new ProgramStatusScanner().push(text)
      const split = new ProgramStatusScanner()
      const events: ProgramStatusEvent[] = []
      for (let i = 0; i < text.length;) {
        const n = 1 + Math.floor(next() * 40)
        events.push(...split.push(text.slice(i, i + n)))
        i += n
        expect((split as unknown as { carry: string }).carry.length).toBeLessThanOrEqual(MAX_SEQUENCE_BYTES)
      }
      // One push can leave a trailing sequence open just as a split can, so both saw the same complete ones.
      expect(events).toEqual(whole)
      total += whole.length
      for (const e of whole) seen.add(e.type)
    }
    // Not vacuous: the runs above really met every kind of event, and many of them.
    expect([...seen].sort()).toEqual(['prompt', 'query', 'report', 'reset'])
    expect(total).toBeGreaterThan(5_000)
  })
  it('a long unterminated run never grows the carry, and the split still matches', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const next = rng(seed)
      const text = `\x1b]7501;state=idle:x=${'a'.repeat(MAX_SEQUENCE_BYTES + 50)}\x07${stream(next, 200)}`
      const split = new ProgramStatusScanner()
      const events: ProgramStatusEvent[] = []
      for (let i = 0; i < text.length; i += 97) events.push(...split.push(text.slice(i, i + 97)))
      expect(events).toEqual(new ProgramStatusScanner().push(text))
    }
  })
  it('parseProgramStatus takes any string and answers null or a valid report', () => {
    const states = new Set(['idle', 'working', 'done', 'blocked', 'error', 'clear'])
    for (let seed = 1; seed <= 2000; seed++) {
      const r = parseProgramStatus(stream(rng(seed), 30))
      if (r) expect(states.has(r.state)).toBe(true)
    }
  })
  it('records stay capped, whatever the stream asks for', () => {
    const t = new ProgramStatusTracker()
    const records = (t as unknown as { records: ProgramStatusRecords }).records
    for (let i = 0; i < 5_000; i++) t.observe(osc(`state=working:id=job-${i}`), i)
    expect(records.size).toBe(MAX_RECORDS)
  })
})

describe('ProgramStatusRecords', () => {
  const facts = (...bodies: string[]) => { const r = new ProgramStatusRecords(); bodies.forEach((b, i) => r.apply(parseProgramStatus(b)!, i)); return r }

  it('a report replaces its record completely', () => {
    expect(facts('state=blocked:kind=auth:app=brew', 'state=working').current()).toEqual({ state: 'working', at: 1 })
  })
  it('the pane reads the root record, whatever children are doing', () => {
    expect(facts('state=idle:app=deploy', 'state=working:id=us-east').current()).toEqual({ state: 'idle', app: 'deploy', at: 0 })
  })
  it('a blocked child outranks a root that is not, and takes app from its nearest ancestor', () => {
    expect(facts('state=working:app=deploy', 'state=blocked:kind=permission:id=eu/west').current()).toEqual({ state: 'blocked', kind: 'permission', app: 'deploy', at: 1 })
    expect(facts('state=working:app=root', 'state=idle:id=eu:app=mid', 'state=blocked:id=eu/west').current()?.app).toBe('mid')
  })
  it('only children, none blocked: no pane fact', () => {
    expect(facts('state=working:id=a').current()).toBeUndefined()
  })
  it('clear takes the record and everything beneath it, and never a sibling that shares a prefix', () => {
    const r = facts('state=idle', 'state=working:id=build', 'state=working:id=build/test', 'state=working:id=build2')
    r.apply({ state: 'clear', id: 'build' }, 9)
    expect(r.size).toBe(2)
    r.apply({ state: 'clear' }, 9)
    expect(r.size).toBe(0)
  })
  it('past the cap, the record updated least recently goes', () => {
    const r = new ProgramStatusRecords()
    for (let i = 0; i < MAX_RECORDS; i++) r.apply({ state: 'working', id: `j${i}` }, i)
    r.apply({ state: 'working', id: 'j0' }, 999)
    r.apply({ state: 'blocked', id: 'new' }, 1000)
    expect(r.size).toBe(MAX_RECORDS)
    r.apply({ state: 'clear', id: 'j1' }, 1001)
    expect(r.size).toBe(MAX_RECORDS)
    r.apply({ state: 'clear', id: 'j0' }, 1002)
    expect(r.size).toBe(MAX_RECORDS - 1)
  })
  it('a shell prompt drops working, blocked and idle; done and error survive it', () => {
    for (const [state, left] of [['working', 0], ['blocked', 0], ['idle', 0], ['done', 1], ['error', 1]] as const) {
      const r = facts(`state=${state}`)
      r.prompt()
      expect(r.size).toBe(left)
    }
  })
  it('a full reset removes everything', () => {
    const r = facts('state=done', 'state=error:id=a')
    r.reset()
    expect(r.size).toBe(0)
  })
})

describe('ProgramStatusTracker', () => {
  it('owes one constant reply per query, in the query\'s terminator', () => {
    const t = new ProgramStatusTracker()
    expect(t.observe(osc('?'), 0)).toEqual(['\x1b]7501;?\x07'])
    expect(t.observe(osc('?', '\x1b\\'), 1)).toEqual(['\x1b]7501;?\x1b\\'])
  })
  it('never sends a report\'s text back', () => {
    const t = new ProgramStatusTracker()
    expect(t.observe(`${osc(`state=blocked:id=secret:msg=${b64('secret')}`)}${osc('?')}`, 0).join('')).toBe('\x1b]7501;?\x07')
  })
  it('caps replies per second, so an echoing TTY cannot loop us, and opens again after', () => {
    const t = new ProgramStatusTracker()
    expect(t.observe(osc('?').repeat(100), 0)).toHaveLength(MAX_REPLIES_PER_SECOND)
    expect(t.observe(osc('?'), 999)).toHaveLength(0)
    expect(t.observe(osc('?'), 1000)).toHaveLength(1)
  })
  it('stamps a report with its arrival, and a shell prompt or RIS ends it', () => {
    const t = new ProgramStatusTracker()
    t.observe(osc('state=working'), 42)
    expect(t.current()).toEqual({ state: 'working', at: 42 })
    t.observe('\x1b]133;A\x07', 43)
    expect(t.current()).toBeUndefined()
    t.observe(osc('state=done'), 44)
    t.observe('\x1bc', 45)
    expect(t.current()).toBeUndefined()
  })
  it('done survives a shell prompt as a record, but classifies nothing until the next report', () => {
    const t = new ProgramStatusTracker()
    const records = (t as unknown as { records: ProgramStatusRecords }).records
    t.observe(osc('state=done'), 1)
    t.observe('\x1b]133;A\x07', 2)
    expect(records.size).toBe(1)
    expect(t.current()).toBeUndefined()
    t.observe(osc('state=working'), 3)
    expect(t.current()).toEqual({ state: 'working', at: 3 })
  })
  it('a query changes no record: the spec gives it no part in a record\'s life', () => {
    for (const state of ['working', 'blocked', 'idle', 'done', 'error']) {
      const t = new ProgramStatusTracker()
      t.observe(osc(`state=${state}`), 1)
      expect(t.observe(osc('?'), 2)).toHaveLength(1)
      expect(t.current()).toEqual({ state, at: 1 })
    }
  })
  it('a child asking leaves its parent and its siblings as they were', () => {
    const t = new ProgramStatusTracker()
    t.observe(osc('state=working:app=deploy'), 1)
    t.observe(osc('state=blocked:id=eu:kind=permission'), 2)
    t.observe(osc('?'), 3)
    expect(t.current()).toEqual({ state: 'blocked', kind: 'permission', app: 'deploy', at: 2 })
  })
  it('a query does not bring back a run that is over', () => {
    const t = new ProgramStatusTracker()
    t.observe(osc('state=done'), 1)
    t.observe('\x1b]133;A\x07', 2)
    t.observe(osc('?'), 3)
    expect(t.current()).toBeUndefined()
  })
  it('a report split by a chunk boundary still lands, stamped when it completed', () => {
    const t = new ProgramStatusTracker()
    t.observe('\x1b]7501;state=wor', 1)
    expect(t.current()).toBeUndefined()
    t.observe('king\x07', 2)
    expect(t.current()).toEqual({ state: 'working', at: 2 })
  })
})

describe('reportIsHung', () => {
  const working: ProgramStatusFact = { state: 'working', at: 0 }
  const past = HUNG_MS + 1
  const quiet = { lastOutputAt: 0, transcriptAt: 0, now: past }

  it('takes no output AND no transcript write past Pulse\'s threshold, and no less', () => {
    expect(HUNG_MS).toBe(STALL_DEFAULTS.hungMs)
    expect(reportIsHung(working, quiet)).toBe(true)
    expect(reportIsHung(working, { ...quiet, now: HUNG_MS })).toBe(false)
  })
  it('any one sign of life keeps it working: output, a transcript write, a hook, a fresh report', () => {
    expect(reportIsHung(working, { ...quiet, lastOutputAt: 2 })).toBe(false)
    expect(reportIsHung(working, { ...quiet, transcriptAt: 2 })).toBe(false)
    expect(reportIsHung(working, { ...quiet, turnSeenAt: 2 })).toBe(false)
    expect(reportIsHung({ ...working, at: 2 }, quiet)).toBe(false)
  })
  it('unknown evidence never judges', () => {
    expect(reportIsHung(working, { ...quiet, transcriptAt: null })).toBe(false)
  })
  it('only a working report can hang', () => {
    for (const state of ['idle', 'done', 'blocked', 'error'] as const) expect(reportIsHung({ ...working, state }, quiet)).toBe(false)
  })
  it('time asleep does not count, or every quiet pane would hang at the wake', () => {
    expect(reportIsHung(working, { ...quiet, now: past + 3_600_000, asleep: () => 3_600_000 })).toBe(true)
    expect(reportIsHung(working, { ...quiet, now: past + 3_600_000, asleep: () => 3_600_000 + 2 })).toBe(false)
  })
})

describe('reportedPaneState', () => {
  const fact = (state: ProgramStatusFact['state'], at = 100): ProgramStatusFact => ({ state, at })
  const none = { blocked: false, awaiting: false }

  it('maps the five states', () => {
    expect(reportedPaneState(fact('working'))).toBe('working')
    expect(reportedPaneState(fact('blocked'))).toBe('blocked')
    expect(reportedPaneState(fact('idle'))).toBe('idle')
    expect(reportedPaneState(fact('done'))).toBe('idle')
    expect(reportedPaneState(fact('error'))).toBe('idle')
  })
  it('a hook blocked at or after the report stands; before it, the report does', () => {
    expect(reportedPaneState(fact('working'), { ...none, blocked: true, blockedAt: 101 })).toBe('blocked')
    expect(reportedPaneState(fact('working'), { ...none, blocked: true, blockedAt: 100 })).toBe('blocked')
    expect(reportedPaneState(fact('working'), { ...none, blocked: true, blockedAt: 99 })).toBe('working')
    expect(reportedPaneState(fact('idle'), { ...none, blocked: true, blockedAt: 99 })).toBe('idle')
  })
  it('a latch with no stamp is never guessed away', () => {
    expect(reportedPaneState(fact('working'), { ...none, blocked: true })).toBe('blocked')
  })
  it('just after a resting report the classifier keeps its working, for its own window and no longer', () => {
    const during = { state: 'working' as const, now: 100 + AGENT_BUSY_WINDOW_MS - 1 }
    const after = { state: 'working' as const, now: 100 + AGENT_BUSY_WINDOW_MS }
    for (const s of ['idle', 'done', 'error'] as const) {
      expect(reportedPaneState(fact(s), none, during)).toBe('working')
      expect(reportedPaneState(fact(s), none, after)).toBe('idle')
    }
  })
  it('the window only ever keeps working: any other classification changes nothing', () => {
    expect(reportedPaneState(fact('done'), none, { state: 'idle', now: 101 })).toBe('idle')
    expect(reportedPaneState(fact('done'), none, { state: 'starting', now: 101 })).toBe('idle')
    expect(reportedPaneState(fact('done'), { ...none, awaiting: true, standing: true }, { state: 'awaiting', now: 101 })).toBe('awaiting')
  })
  it('701b: done and idle end a prose question; a standing ask (a refusal, a pending question tool) and an error report keep awaiting', () => {
    for (const st of ['idle', 'done'] as const) expect(reportedPaneState(fact(st), { ...none, awaiting: true })).toBe('idle')
    for (const st of ['idle', 'done', 'error'] as const) expect(reportedPaneState(fact(st), { ...none, awaiting: true, standing: true })).toBe('awaiting')
    expect(reportedPaneState(fact('error'), { ...none, awaiting: true })).toBe('awaiting')
    expect(reportedPaneState(fact('idle'), { ...none, standing: true })).toBe('idle')
    expect(reportedPaneState(fact('working'), { ...none, awaiting: true })).toBe('working')
    expect(reportedPaneState(fact('blocked'), { ...none, awaiting: true })).toBe('blocked')
  })
})
