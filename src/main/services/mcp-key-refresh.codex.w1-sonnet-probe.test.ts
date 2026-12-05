import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent', getAppPath: () => '/nonexistent', isPackaged: false } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
import { refreshCodexMcpKey } from './codex-config'

/**
 * W1 r2: the Sonnet first pass's probe (tmp/next191/357/REVIEW-W1-SONNET-probe.test.ts, 2 RED on 01fb4f224), kept as a
 * test. Cases 1 and 2 as written. Case 3 was a control for the r1 code ("a second env value equal to the key is refused"):
 * r2 replaces only the HORMESIS_API_KEY value token (REVIEW-W1-CODEX 1), so that entry is now refreshed with OTHER left as
 * written; its no-leak half moves to a value that can't be replaced in place (escapes), which is still refused.
 */

const OLD = 'c'.repeat(64), NEW = 'd'.repeat(64)
const base = (env: string, tail: string[]) => ['[mcp_servers.hormesis-workspace]', 'command = "/n"', 'args = ["/s.js"]', env, ...tail, '[profiles.fast]', 'model = "m"', ''].join('\n')

describe('probe: only the key value changes', () => {
  it('a comment inside/after our block that quotes the old key stays as written', () => {
    const note = `# retired key, kept for reference: ${OLD}`
    const raw = base(`env = { HORMESIS_API_KEY = "${OLD}" }`, ['', note])
    const out = refreshCodexMcpKey(raw, NEW).out!
    expect(out).toContain(note)
    expect(out.split(NEW).length - 1).toBe(1)
  })
  it('a short placeholder value does not rewrite comment text', () => {
    const raw = base('env = { HORMESIS_API_KEY = "x" }', ['# next profile: experimental'])
    const r = refreshCodexMcpKey(raw, NEW)
    expect(r.out === null || r.out.includes('# next profile: experimental')).toBe(true)
  })
  it('a second env value equal to the key keeps its value; only HORMESIS_API_KEY changes', () => {
    const raw = base(`env = { HORMESIS_API_KEY = "${OLD}", OTHER = "${OLD}" }`, [])
    expect(refreshCodexMcpKey(raw, NEW).out).toBe(base(`env = { HORMESIS_API_KEY = "${NEW}", OTHER = "${OLD}" }`, []))
  })
  it('control: a value that can\'t be replaced in place is refused without leaking either key', () => {
    const escaped = OLD.replace(/c/g, '\\u0063')
    const r = refreshCodexMcpKey(base(`env = { HORMESIS_API_KEY = "${escaped}" }`, []), NEW)
    expect(r.out).toBeNull()
    expect(r.error).toBeTruthy()
    expect(r.error).not.toContain(OLD)
    expect(r.error).not.toContain(NEW)
  })
})
