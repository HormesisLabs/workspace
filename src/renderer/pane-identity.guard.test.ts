import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * 318 (founder, 4 Oct: "a pane's identity must never change under anyone"): selection and card code keys on the PANE
 * id, never on a PTY sessionId. A sessionId is re-minted by every respawn — a restore, a 308 budget sleep and wake, an
 * unarchive, a resume, an account move, a restart — so a card, a selection or a lookup keyed on it loses the pane the
 * moment its terminal is replaced, while the pane itself never moved.
 *
 * Scope: everything that draws, orders, selects, inspects or finds an agent card on Home, the inspected-pane store and
 * the dock header. The ONE place allowed to fall back to a sessionId (an endpoint that has no pane) is
 * renderer/lib/pane-identity.ts (`cardKey`, `findAgentByAnyId`); everything here goes through it.
 *
 * Reading a sessionId is fine (a PTY call, a display fallback, building a record); KEYING on one is not: comparing
 * it, falling back to it for an id, or using it as a map/set/object/React key.
 */

const RENDERER = __dirname

const SCOPE: RegExp[] = [
  /^views\/home\//,
  /^views\/home-[\w-]+\.ts$/,
  /^views\/(HomeActivityMap|AgentInteractions|HomeOverview|HomeWorkRail)\.tsx$/,
  /^lib\/open-home\.ts$/,
  /^layouts\/HomeDockHeader\.tsx$/,
]
const EXCLUDE = /\.test\.tsx?$|\.data\.ts$|fixture/

/** Keying on a sessionId, in its every spelling found in this tree. */
export const KEYING: Array<{ name: string; re: RegExp }> = [
  { name: 'compares a sessionId', re: /\.sessionId\s*[!=]==|[!=]==\s*[\w$.?!()[\]]*\.sessionId\b/ },
  { name: 'falls back to a sessionId for an id', re: /(\?\?|\|\|)\s*[\w$.?!]*\.sessionId\b/ },
  { name: 'keys a map, set or object by a sessionId', re: /\[\s*[\w$.?!]*\.sessionId\s*\]|\.(get|has|set|delete|add)\(\s*[\w$.?!]*\.sessionId\b/ },
  { name: 'keys a React element by a sessionId', re: /\bkey=\{[^}]*\bsessionId\b/ },
]

/** Reviewed exceptions: each names the file, the exact code, and why it is not a pane identity. A stale entry fails. */
const ALLOWED: Array<{ file: string; code: string; why: string }> = [
  { file: 'views/home-overview-model.ts', code: "return agent.sessionId === UNIDENTIFIED ? UNIDENTIFIED : `session:${agent.sessionId}`",
    why: 'endpointKey after its paneId branch: an interaction endpoint recorded with NO pane (an external caller) has only the id it came with' },
  { file: 'views/AgentInteractions.tsx', code: "const run = runs.find(r => `run:${r.runId}` === a.sessionId || a.sessionId.startsWith(`run:${r.runId}:`))",
    why: 'run endpoints carry a synthetic run:<id> in sessionId and have no pane at all' },
  { file: 'views/home-work-model.ts', code: "const agent = n?.kind === 'permission' ? n.paneId ?? (n.conversationId ? `conversation:${n.conversationId}` : undefined) ?? p.source?.tabId ?? n.sessionId : undefined",
    why: 'dedupe key of a permission notice, paneId first; the sessionId is the last resort for a notice with no pane, conversation or tab' },
  { file: 'layouts/HomeDockHeader.tsx', code: 'const suspended = useSuspendedSessionIds().has(sessionId) && !archived',
    why: "process state of the inspected leaf's CURRENT PTY (the leaf is found by paneId first); not an identity" },
  { file: 'views/home/ResumePicker.tsx', code: '<li key={c.sessionId} className="home-resume-picker-item">',
    why: 'a resume candidate is a Claude CONVERSATION id from the transcript list, not a PTY' },
  { file: 'views/home/ResumePicker.tsx', code: "{busy === c.sessionId ? 'Resuming…' : 'Resume'}",
    why: 'a resume candidate is a Claude CONVERSATION id from the transcript list, not a PTY' },
]

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

export function keyingHits(files: Array<{ file: string; text: string }>): Array<{ file: string; line: number; code: string; rule: string }> {
  const hits: Array<{ file: string; line: number; code: string; rule: string }> = []
  for (const { file, text } of files) {
    text.split('\n').forEach((raw, i) => {
      const code = raw.trim()
      if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return
      const bare = code.replace(/\/\/.*$/, '')
      for (const rule of KEYING) if (rule.re.test(bare)) hits.push({ file, line: i + 1, code, rule: rule.name })
    })
  }
  return hits
}

const inScope = () => sourceFiles(RENDERER)
  .map(f => relative(RENDERER, f))
  .filter(f => SCOPE.some(re => re.test(f)) && !EXCLUDE.test(f))
  .map(file => ({ file, text: readFileSync(join(RENDERER, file), 'utf8') }))

describe('318 guard: renderer selection and card code keys on paneId, never on a PTY sessionId', () => {
  it('scans the Home card, selection, inspector and dock code (the scope is not empty)', () => {
    const files = inScope().map(f => f.file)
    for (const must of ['views/HomeActivityMap.tsx', 'views/home-map-model.ts', 'views/home-selection.ts', 'lib/open-home.ts', 'views/home/hit-model.ts', 'views/home/Inspector.tsx', 'layouts/HomeDockHeader.tsx'])
      expect(files, must).toContain(must)
  })

  it('no file in scope compares, falls back to, or keys by a sessionId', () => {
    const hits = keyingHits(inScope()).filter(h => !ALLOWED.some(a => a.file === h.file && a.code === h.code))
    expect(hits.map(h => `${h.file}:${h.line} ${h.rule}: ${h.code}`)).toEqual([])
  })

  it('every allowance still names real code (no stale exceptions)', () => {
    const files = inScope()
    for (const a of ALLOWED) expect(files.find(f => f.file === a.file)?.text.includes(a.code), `${a.file}: ${a.code}`).toBe(true)
  })

  it('catches each spelling it claims to (the rules are not vacuous)', () => {
    const probe = (code: string) => keyingHits([{ file: 'x.ts', text: code }]).map(h => h.rule)
    expect(probe('const a = agents.find(x => x.sessionId === id)')).toEqual(['compares a sessionId'])
    expect(probe('if (id !== row.sessionId) return')).toEqual(['compares a sessionId'])
    expect(probe('const k = a.paneId ?? a.sessionId')).toEqual(['falls back to a sessionId for an id'])
    expect(probe('const k = a.paneId || a.sessionId')).toEqual(['falls back to a sessionId for an id'])
    expect(probe('out[p.sessionId] = 1')).toEqual(['keys a map, set or object by a sessionId'])
    expect(probe('seen.has(a.sessionId)')).toEqual(['keys a map, set or object by a sessionId'])
    expect(probe('<Row key={a.sessionId} />')).toEqual(['keys a React element by a sessionId'])
    // Reading one is not keying on it.
    expect(probe("ptyManager.write(leaf.sessionId, 'x')")).toEqual([])
    expect(probe('const label = `Session ${a.sessionId.slice(0, 8)}`')).toEqual([])
    expect(probe('// x.sessionId === y')).toEqual([])
  })
})
