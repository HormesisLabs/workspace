// Pure pieces of the Workspace link rig (529): argument parsing, scenario results, the report. Tested by
// scripts/link-rig.test.mjs; the rig itself is scripts/link-rig.mjs.

export const SCENARIOS = ['pair', 'message', 'reply', 'park', 'stale', 'unreachable', 'resync', 'revoke']

export function parseArgs(argv) {
  const out = { out: null, transport: 'pipe', only: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out') out.out = argv[++i] ?? null
    else if (a === '--transport') out.transport = argv[++i] ?? 'pipe'
    else if (a === '--only') out.only = (argv[++i] ?? '').split(',').filter(Boolean)
    else throw new Error(`unknown argument ${a}`)
  }
  if (out.transport !== 'pipe') throw new Error('this rig runs --transport pipe only; the ssh path is the real-machine run (link/CLAUDE.md)')
  if (out.only) for (const s of out.only) if (!SCENARIOS.includes(s)) throw new Error(`unknown scenario ${s}`)
  return out
}

/** One scenario's line: pass/fail, the measured time against its bound, and what was seen. */
export function result(id, { ok, ms = null, boundMs = null, seen = '' }) {
  const withinBound = boundMs === null || ms === null || ms <= boundMs
  return { id, pass: !!ok && withinBound, ms, boundMs, seen: String(seen).slice(0, 300) }
}

export function reportMarkdown({ results, meta }) {
  const lines = [
    `# Workspace link rig (529) — ${meta.at}`,
    '',
    `Transport: ${meta.transport} (two OS processes, each with its own link key, records, mailbox and gateway socket; the dial side runs the shipped hormesis-link helper). Host: ${meta.host}.`,
    '',
    '| Scenario | Result | Time | Bound | Seen |',
    '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.ms === null ? '—' : `${r.ms} ms`} | ${r.boundMs === null ? '—' : `${r.boundMs} ms`} | ${r.seen.replace(/\|/g, '\\|')} |`),
    '',
    `${results.filter((r) => r.pass).length} of ${results.length} passed.`,
    '',
    'Not proved here: the real SSH hop (sshd, forced command, host key pinning), a Windows named pipe, the app wiring (routes, queueInput, cards).',
  ]
  return `${lines.join('\n')}\n`
}

export function exitCode(results) {
  return results.length && results.every((r) => r.pass) ? 0 : 1
}
