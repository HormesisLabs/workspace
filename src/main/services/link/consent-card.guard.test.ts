import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * 529 a r5 guard (lead addition a): an agent cannot raise a card that passes for the Workspace link's consent card.
 * The policy admits a link card only by `linkHuman` (attention-policy-host.ts), so (1) only `link/cards.ts` may set it,
 * and (2) the agents' toast route builds its payload field by field and never forwards actions, a class or the stamp.
 */
const ROOT = join(__dirname, '..', '..', '..', '..')
function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (name === 'node_modules' || name === 'dist') continue
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}

describe('529 a r5: only the link sets the link-consent stamp', () => {
  it('no source outside link/cards.ts (the producer), toast.ts (its type) and the classifier mentions linkHuman', () => {
    const allowed = new Set(['src/main/services/link/cards.ts', 'src/main/services/toast.ts', 'src/main/services/attention-policy-host.ts'])
    const hits = [...files(join(ROOT, 'src')), ...files(join(ROOT, 'mcp-server'))]
      .filter((f) => readFileSync(f, 'utf8').includes('linkHuman'))
      .map((f) => relative(ROOT, f).split('\\').join('/'))
    expect(hits.filter((f) => !allowed.has(f))).toEqual([])
    expect(hits).toContain('src/main/services/link/cards.ts')
  })

  it('POST /api/toast forwards no actions, class or stamp from an agent\'s body', () => {
    const src = readFileSync(join(ROOT, 'src/main/services/api-server.ts'), 'utf8')
    const start = src.indexOf("app.post('/api/toast'")
    expect(start).toBeGreaterThan(0)
    const end = src.indexOf('\n  app.', start + 10)
    const route = src.slice(start, end > start ? end : undefined)
    expect(route).toContain('pushAttributedAgentToast(')
    for (const banned of ['linkHuman', 'attentionClass', 'body.actions', '...body', '...req.body']) expect(route, banned).not.toContain(banned)
  })
})
