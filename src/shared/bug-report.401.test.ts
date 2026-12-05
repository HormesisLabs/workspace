import { describe, expect, it, vi } from 'vitest'
import { BUG_REPORT_ADDRESS, BUG_REPORT_SUBJECT, bugReportBody, bugReportClipboard, archFact, bugReportMailto, chipFact, diagnosticsText, osVersionFact, versionFact, type BugFacts, type Diagnostics } from './bug-report'

/**
 * 401: what "Report a bug" pre-fills. The rule under test is the privacy one: four facts and an empty template, and
 * nothing that could be a path, a name, an address or a token, even if a fact's source ever carried one.
 */
vi.mock('./feature-flags', () => ({ FEATURES: { hostHealth: true, accounts: true, projectPulse: false } }))
const facts: BugFacts = { version: '1.0.0', platform: 'darwin', osVersion: '15.5', chip: 'Apple M3 Pro', arch: 'arm64' }
const diag: Diagnostics = { ...facts, memoryGb: 36, cores: 12, translated: false, uptimeMinutes: 61.4, windows: 1, flags: ['hostHealth', 'accounts'] }

// What must never appear, planted in every input the builders take.
const PLANTED = ['/Users/dana', 'C:\\Users\\dana', '~/Work/BirdBite', 'dana@example.com', 'BirdBite', 'Mara A.', 'sk-' + 'ant-api03-abcDEF123', 'gh' + 'p_0123456789abcdef', 'https://example.com/x?token=1']
const hostile = (s: string): BugFacts => ({ version: `1.0.0 ${s}`, platform: 'darwin', osVersion: `15.5 ${s}`, chip: `Apple M3 ${s}`, arch: `arm64 ${s}` })

/** Anything shaped like a home path, an address, a URL or a token. */
const LEAK_SHAPES: Array<[string, RegExp]> = [
  ['a path', /[/\\~]/],
  ['an address', /[^\s]+@[^\s]+/],
  ['a URL', /\b[a-z]+:\/\//i],
  ['a token', /\b(sk-|ghp_|gho_|xox[a-z]-|AKIA)[A-Za-z0-9_-]{6,}/],
]
const withoutOurAddress = (s: string): string => s.split(BUG_REPORT_ADDRESS).join('')

describe('401: bug report text', () => {
  it('the body is an empty template, the diagnostics hint and the three fact lines', () => {
    expect(bugReportBody(facts)).toBe([
      'What happened:', '', '', 'What I expected:', '', '',
      'To add more detail: Help → Save diagnostics…, then attach the file.',
      '', '--', 'Hormesis Workspace 1.0.0', 'macOS 15.5', 'Apple M3 Pro, arm64',
    ].join('\n'))
  })

  it('names the OS by platform', () => {
    expect(bugReportBody({ ...facts, platform: 'win32', osVersion: '10.0.26100' })).toContain('\nWindows 10.0.26100\n')
    expect(bugReportBody({ ...facts, platform: 'linux', osVersion: '6.8.0' })).toContain('\nLinux 6.8.0\n')
  })

  it('the mail link holds the address, the subject and that body, and no other field', () => {
    const url = new URL(bugReportMailto(facts))
    expect(url.protocol).toBe('mailto:')
    expect(url.pathname).toBe(BUG_REPORT_ADDRESS)
    expect([...url.searchParams.keys()]).toEqual(['subject', 'body'])
    expect(url.searchParams.get('subject')).toBe(BUG_REPORT_SUBJECT)
    expect(url.searchParams.get('body')).toBe(bugReportBody(facts))
    expect(bugReportMailto(facts).length).toBeLessThan(1000)
  })

  it('with no facts (the crash screen) the link carries the template only', () => {
    const body = new URL(bugReportMailto(null)).searchParams.get('body')!
    expect(body).toBe(bugReportBody(null))
    expect(body).not.toContain('--')
    expect(body).not.toMatch(/\d/)
  })

  it('the clipboard text is the same report with where to send it', () => {
    expect(bugReportClipboard(facts)).toBe(`To: ${BUG_REPORT_ADDRESS}\nSubject: ${BUG_REPORT_SUBJECT}\n\n${bugReportBody(facts)}`)
  })

  it('each fact must have its own shape, or it prints as unknown', () => {
    expect(versionFact('1.0.0')).toBe('1.0.0')
    expect(versionFact('1.0.0-founder.288')).toBe('1.0.0-founder.288')
    expect(versionFact('1.0.0 extra')).toBe('unknown')
    expect(versionFact(undefined)).toBe('unknown')
    expect(osVersionFact('15.5')).toBe('15.5')
    expect(osVersionFact('10.0.26100')).toBe('10.0.26100')
    expect(osVersionFact('6.8.0-45-generic')).toBe('unknown')
    expect(osVersionFact('15.5 Atlas7')).toBe('unknown')
    expect(osVersionFact('Sequoia')).toBe('unknown')
    expect(archFact('arm64')).toBe('arm64')
    expect(archFact('x64')).toBe('x64')
    expect(archFact('ia32')).toBe('unknown')
    expect(archFact('arm64; rm -rf')).toBe('unknown')
    expect(bugReportBody({ ...facts, platform: 'haiku' })).toContain('\nUnknown system 15.5\n')
  })

  it('a version qualifier is one of our own build channels or the version is unknown (r2)', () => {
    for (const ok of ['1.0.0-founder.288', '1.0.0-alpha.1', '1.0.0-beta.12', '1.0.0-rc.2']) expect(versionFact(ok)).toBe(ok)
    for (const bad of ['1.0.0-privateacct.42', '1.0.0-dana.1', '1.0.0-atlas.7', '1.0.0-founder', '1.0.0-founder.288.dana', '1.0.0-Founder.1', '1.0.0+dana']) expect(versionFact(bad), bad).toBe('unknown')
  })

  it('a chip is a known model name in full, else a fixed word; no word of the value is kept (r2)', () => {
    for (const ok of ['Apple M1', 'Apple M2 Pro', 'Apple M3 Pro', 'Apple M4 Max', 'Apple M5', 'Apple M2 Ultra']) expect(chipFact(ok, 'darwin', 'arm64')).toBe(ok)
    expect(chipFact('Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz', 'darwin', 'x64')).toBe('Intel')
    expect(chipFact('Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz', 'win32', 'x64')).toBe('Intel')
    expect(chipFact('AMD Ryzen 7 5800X 8-Core Processor', 'win32', 'x64')).toBe('AMD')
    // Not on the list: the Mac's family from the architecture, nothing from the value.
    expect(chipFact('Apple M3 BirdBite /Users/dana dana@example.com', 'darwin', 'arm64')).toBe('Apple silicon')
    expect(chipFact('Apple M3 sk-' + 'ant-123ab', 'darwin', 'arm64')).toBe('Apple silicon')
    expect(chipFact('Apple M3 Atlas7', 'darwin', 'arm64')).toBe('Apple silicon')
    expect(chipFact('Apple M9', 'darwin', 'arm64')).toBe('Apple silicon')
    expect(chipFact('Apple M3  Pro', 'darwin', 'arm64')).toBe('Apple silicon')
    expect(chipFact('Atlas7', 'darwin', 'x64')).toBe('Intel')
    expect(chipFact('Intel Atlas7 sk-' + 'ant-123ab', 'darwin', 'x64')).toBe('Intel')
    expect(chipFact('IntelAtlas7', 'win32', 'x64')).toBe('unknown')
    expect(chipFact('AMDana42', 'linux', 'x64')).toBe('unknown')
    expect(chipFact('Atlas7', 'win32', 'x64')).toBe('unknown')
    expect(chipFact('Atlas7', 'darwin', 'Atlas7')).toBe('unknown')
    expect(chipFact('Atlas7')).toBe('unknown')
    expect(chipFact('', 'darwin', 'arm64')).toBe('Apple silicon')
    expect(chipFact({ toString: () => 'Apple M3' })).toBe('unknown')
  })

  it('every chip answer is one of a closed set of strings (r2)', () => {
    const closed = new Set(['Apple silicon', 'Intel', 'AMD', 'unknown'])
    for (const n of [1, 2, 3, 4, 5]) for (const t of ['', ' Pro', ' Max', ' Ultra']) closed.add(`Apple M${n}${t}`)
    const values = ['Apple M3 Pro', 'Apple M3 Pro Atlas7', 'Atlas7 Apple M3 Pro', 'Intel Dana123', 'AMD Client42', 'sk-' + 'ant-123ab', 'M3', 'apple m3', 'Apple M3\nAtlas7', 'Apple M3\tPro', ...PLANTED]
    for (const v of values) for (const p of ['darwin', 'win32', 'linux', v]) for (const a of ['arm64', 'x64', v]) expect(closed.has(chipFact(v, p, a)), `${v} · ${p} · ${a} → ${chipFact(v, p, a)}`).toBe(true)
  })
})

// 401 r2: the reviewer's inputs (REVIEW-codex.md, the agent): short token-shaped strings and names with a digit passed as
// "model codes", and a private label passed as a version qualifier.
describe('401 r2: private text cannot pass as a model code or a release label', () => {
  const outputsOf = (f: BugFacts): string[] => [
    bugReportBody(f),
    decodeURIComponent(bugReportMailto(f)),
    new URL(bugReportMailto(f)).searchParams.get('body')!,
    bugReportClipboard(f),
    diagnosticsText({ ...diag, ...f }),
  ]

  for (const planted of ['sk-' + 'ant-123ab', 'sk-proj-12ab', 'sk-abc123456', 'Atlas7', 'Dana123', 'Client42', 'i7-dana', '8-Core']) {
    it(`a chip carrying ${planted} prints a fixed word in the draft, the link, the clipboard and the file`, () => {
      for (const chip of [`Apple M3 ${planted}`, `Intel ${planted}`, `${planted} Apple M3`, planted]) {
        for (const out of outputsOf({ ...facts, chip })) expect(out, chip).not.toContain(planted)
      }
      expect(bugReportBody({ ...facts, chip: `Apple M3 ${planted}` })).toContain('\nApple silicon, arm64')
    })
  }

  for (const label of ['privateacct', 'dana', 'atlas', 'birdbite']) {
    it(`a version labelled ${label} prints as unknown in the draft, the link, the clipboard and the file`, () => {
      for (const out of outputsOf({ ...facts, version: `1.0.0-${label}.42` })) {
        expect(out).not.toContain(label)
        expect(out).toContain('Hormesis Workspace unknown\n')
      }
    })
  }

  it('the ordinary values still print: plain and founder versions, Apple, Intel and AMD chips', () => {
    expect(bugReportBody({ ...facts, version: '1.0.0-founder.288' })).toContain('\nHormesis Workspace 1.0.0-founder.288\nmacOS 15.5\nApple M3 Pro, arm64')
    expect(bugReportBody({ ...facts, chip: 'Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz', arch: 'x64' })).toContain('\nIntel, x64')
    expect(bugReportBody({ ...facts, platform: 'win32', osVersion: '10.0.26100', chip: 'AMD Ryzen 7 5800X 8-Core Processor', arch: 'x64' })).toContain('\nWindows 10.0.26100\nAMD, x64')
    expect(diagnosticsText({ ...diag, chip: 'Apple M4 Max' })).toContain('\nApple M4 Max, arm64\n')
  })
})

describe('401: nothing private can be pre-filled', () => {
  for (const planted of PLANTED) {
    it(`a fact carrying ${JSON.stringify(planted)} does not reach the draft, the clipboard or the file`, () => {
      const whole: BugFacts = { version: planted, platform: planted, osVersion: planted, chip: planted, arch: planted }
      const outputs = [hostile(planted), whole].flatMap((f) => [
        bugReportBody(f),
        decodeURIComponent(bugReportMailto(f)).replace(/^mailto:/, ''),
        bugReportClipboard(f),
        diagnosticsText({ ...diag, ...f, flags: [planted, 'hostHealth'] }),
      ])
      for (const out of outputs) {
        const text = withoutOurAddress(out)
        expect(text).not.toContain(planted)
        for (const [what, shape] of LEAK_SHAPES) expect(text, `${what} in: ${text}`).not.toMatch(shape)
      }
    })
  }

  it('the ordinary report has no path, address, URL or token shape either', () => {
    for (const out of [bugReportBody(facts), bugReportClipboard(facts), diagnosticsText(diag)]) {
      for (const [what, shape] of LEAK_SHAPES) expect(withoutOurAddress(out), what).not.toMatch(shape)
    }
  })
})

describe('401: diagnostics file', () => {
  it('is facts, numbers and flag names, in full', () => {
    expect(diagnosticsText(diag)).toBe([
      'Hormesis Workspace diagnostics',
      'This file holds only what is listed here. Attach it to your bug report if you wish.',
      '',
      'Hormesis Workspace 1.0.0', 'macOS 15.5', 'Apple M3 Pro, arm64',
      'Memory: 36 GB', 'Processor cores: 12', 'Running translated (Rosetta): no', 'Running for: 61 min', 'Open windows: 1',
      'Features on: accounts, hostHealth',
      '',
    ].join('\n'))
  })

  it('numbers that are not numbers print as 0, never as text', () => {
    const bad = { ...diag, memoryGb: '/Users/dana' as unknown as number, cores: Number.NaN, uptimeMinutes: -5, windows: Infinity, translated: 'yes' as unknown as boolean, flags: [] }
    const text = diagnosticsText(bad)
    expect(text).toContain('Memory: 0 GB')
    expect(text).toContain('Processor cores: 0')
    expect(text).toContain('Running for: 0 min')
    expect(text).toContain('Open windows: 0')
    expect(text).toContain('Running translated (Rosetta): no')
    expect(text).toContain('Features on: none')
  })
})
