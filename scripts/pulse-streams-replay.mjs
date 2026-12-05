// 694 lane 2 (BRIEF-2-r2): replays a saved reading through `buildStreams` and writes the membership it found, per task:
// stream root, rule, evidence (ids only), provisional flag and candidates. It compares nothing: the design owner and the
// reviewer score the output against their own key. Inputs and output are private files on the founder's machine.
//
//   node scripts/pulse-streams-replay.mjs --interactions <file> --lanes <file> [--threads <file>] --now <ISO> --out <file>
//
// The brief text is read here only to extract reference tokens with the shared `briefRefs` (what main will do); the
// verdict is read with the base's answer-line rule. No text is written to the output.
import { build } from 'esbuild'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function args(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1]
  for (const k of ['interactions', 'lanes', 'now', 'out']) if (!out[k]) throw new Error(`missing --${k}`)
  return out
}

async function load(root) {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-replay-'))
  try {
    const outfile = join(dir, 'model.mjs')
    await build({
      stdin: { contents: "export * from './src/shared/pulse-streams'; export { firstAnswer } from './src/shared/answer-line'", resolveDir: root, loader: 'ts' },
      bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error',
    })
    return await import(outfile)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Which closing line the ledger recorded, read with the base's own answer-line rule (the ledger keeps the line in
 * `closed.evidence`): `answer` is 'delivered' for DELIVERED/DONE, 'not-delivered', 'verdict', or null when the line is
 * none of those (a pane closing, an older close). A VERDICT never delivers work, whatever its polarity; `verdict` is
 * PASS or FAIL when the line says which, in any case ("VERDICT T-x: pass" is a pass, "… on X: FAIL" a fail).
 */
export function answerOf(m, closed) {
  const line = String(closed?.evidence ?? '').replace(/^\s*(?:turn|message|toast|reply):\s*/i, '')
  const a = m.firstAnswer(line)
  const answer = a ? (a.word === 'delivered' ? 'delivered' : a.word === 'not-delivered' ? 'not-delivered' : a.word === 'verdict' ? 'verdict' : null) : null
  const verdict = answer === 'verdict' ? (/\bFAIL(?:ED)?\b/i.test(a.summary) ? 'fail' : /\bPASS(?:ED)?\b/i.test(a.summary) ? 'pass' : undefined) : undefined
  return { answer, verdict }
}

/**
 * One lane record as the model reads it. `shippedIn` (src/shared/lanes.ts) is a commit on the base branch that carries
 * the work: a named release commit when `release` is set, else a plain merge. Neither proves deployment, so neither is
 * Live; only an explicit `deployed` record (installed or deployed artifact) is.
 */
export function laneFact(l) {
  const s = l.shippedIn ?? null
  const deliveredAt = (l.events ?? []).filter((e) => e.kind === 'delivered' && Number.isFinite(e.at)).map((e) => e.at)
  const mergedAt = l.artifacts?.merged ? { at: l.artifacts.merged.at, revision: l.artifacts.merged.commit ?? null } : null
  return {
    id: l.id, project: l.project, ownerPaneId: l.owner?.paneId ?? null, leadPaneId: l.lead?.paneId ?? null, reviewerPaneId: l.reviewer?.paneId ?? null,
    state: l.state, round: l.round ?? 1, createdAt: l.createdAt, updatedAt: l.updatedAt, stateSince: l.stateSince ?? l.updatedAt,
    // The lane's own delivered head, only once it delivered (an undelivered lane's sha is its base), and when.
    revision: (l.deliveries ?? 0) > 0 ? (l.artifacts?.sha ?? null) : null,
    revisionAt: deliveredAt.length ? Math.max(...deliveredAt) : null,
    baseRevision: l.baseSha ?? null,
    merged: mergedAt ?? (s && !s.release ? { at: s.at, revision: s.sha ?? null } : null),
    released: s && s.release ? { at: s.at, release: s.release, revision: s.sha ?? null } : null,
    deployed: l.deployed && Number.isFinite(l.deployed.at) && l.deployed.artifact ? { at: l.deployed.at, artifact: String(l.deployed.artifact) } : null,
    release: typeof l.release === 'string' ? l.release : null,
  }
}

export function factsFrom(m, raw) {
  const { interactions, lanes, threads } = raw
  const projects = new Set()
  const tasks = [], replies = [], messages = new Map()
  for (const r of interactions) {
    if ((r.kind === 'delegation' || r.kind === 'review') && r.taskId) {
      const refs = m.briefRefs(r.text)
      const ev = r.closed ? m.briefRefs(r.closed.evidence) : null
      const kind = r.closed ? answerOf(m, r.closed) : null
      const closed = r.closed ? { at: r.closed.at, by: r.closed.by, ...(r.closed.failed ? { failed: true } : {}), answer: kind.answer, ...(kind.verdict ? { verdict: kind.verdict } : {}), revisions: ev.revisions, lanes: ev.lanes } : null
      tasks.push({
        receiptId: r.id, taskId: r.taskId, kind: r.kind, at: r.at, status: r.status,
        source: { paneId: r.source.paneId ?? r.source.sessionId, project: r.source.projectId ?? null },
        target: { paneId: r.target.paneId ?? r.target.sessionId, project: r.target.projectId ?? null },
        deliveredAt: r.delivery?.at ?? (r.status === 'delivered' ? r.at : null),
        ...(r.replyTo ? { replyTo: r.replyTo } : {}), ...(r.replaces ? { replaces: r.replaces } : {}), ...(r.about ? { about: r.about } : {}),
        closed, refs,
      })
      if (r.target.projectId) projects.add(r.target.projectId)
    } else if (r.kind === 'reply' && r.replyTo) {
      replies.push({ receiptId: r.id, replyTo: r.replyTo, at: r.at, status: r.status })
    } else if (r.kind === 'message' && !r.taskId) {
      const p = r.target.projectId ?? r.source.projectId ?? null
      messages.set(p, (messages.get(p) ?? 0) + 1)
    }
  }
  const laneFacts = lanes.map(laneFact)
  for (const l of laneFacts) if (l.project) projects.add(l.project)
  return [...projects].sort().map((project) => ({ project, tasks, replies, lanes: laneFacts, panes: [], asks: [], heavy: [], threads, messages: messages.get(project) ?? 0, trains: null, history: null }))
}

async function main() {
  const a = args(process.argv.slice(2))
  const m = await load(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
  const read = async (p) => (p ? JSON.parse(await readFile(p, 'utf8')) : null)
  const ints = await read(a.interactions), lanes = await read(a.lanes), threads = await read(a.threads)
  const now = Date.parse(a.now)
  if (!Number.isFinite(now)) throw new Error('--now must be an ISO time')
  const raw = { interactions: ints.interactions ?? ints, lanes: lanes.lanes ?? lanes, threads: threads?.threads ?? threads ?? [] }
  const out = { about: 'buildStreams membership per task (ids only). Scored by the design owner and the reviewer; this file compares nothing.', now: a.now, projects: {} }
  for (const facts of factsFrom(m, raw)) {
    const t0 = performance.now()
    const board = m.buildStreams(facts, now)
    const ms = performance.now() - t0
    const report = m.taskMembership(board)
    out.projects[facts.project] = { denominator: board.denominator, counts: board.counts, truncated: board.truncated, omitted: board.omitted, complete: report.complete, omittedTasks: report.omittedTasks, partialCandidates: report.partialCandidates, ms: Math.round(ms * 100) / 100, membership: report.rows }
  }
  await writeFile(a.out, JSON.stringify(out, null, 1) + '\n')
  for (const [p, v] of Object.entries(out.projects)) console.log(`${p}: ${JSON.stringify(v.denominator)} ${JSON.stringify(v.counts)} ${v.ms} ms`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
