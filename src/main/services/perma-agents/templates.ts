import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { permaAgentsDir } from './loader'
import { withClaudeModel } from '../../../shared/agent-model'
import { parsePermaAgent, PERMA_ID, type PermaAgent } from './schema'

/**
 * Perma-agent TEMPLATES (docs/PLAN-TRAIN-LEAD.md s1): a definition plus its
 * brief, written into a project's `.hormesis/agents/` as editable files. The
 * first one is the release-train lead: the persistent agent that owns the
 * judgment rows of LEAD-GUIDE §2 so no decision waits on a chat session. The
 * mechanical rows are the harness's (lanes), which the brief says outright.
 */

export const PERMA_TEMPLATE_IDS = ['train-lead', 'secretary'] as const
export type PermaTemplateId = (typeof PERMA_TEMPLATE_IDS)[number]

export interface PermaTemplateInput {
  template: string
  /** Definition id (file stem). Default: the template id. */
  id?: string
  release?: number | null
  /** Integrator pane or name, written into the brief for the lead to route to. */
  integrator?: string | null
  displayName?: string
}

export interface RenderedPermaTemplate {
  id: string
  /** Relative to the project root. */
  definitionPath: string
  briefPath: string
  definition: Record<string, unknown>
  brief: string
  agent: PermaAgent
  warnings: string[]
}

export type RenderResult = { ok: true; value: RenderedPermaTemplate } | { ok: false; error: string }

/** The state files the train lead keeps (relative to the project root). */
export const TRAIN_LEAD_STATUS = 'tmp/train/STATUS.md'
export const TRAIN_LEAD_CURSOR = 'tmp/train/cursor'

export function trainLeadBrief(opts: { release: number | null; integrator: string | null }): string {
  const release = opts.release != null ? `founder.${opts.release}` : 'the current release'
  return `# Release-train lead — ${release}

You are this project's release-train lead: a persistent agent, not a chat session. Full guide: docs/LEAD-GUIDE.md in the Hormesis Workspace repo (§2 never be the single point of failure). Plan: docs/PLAN-TRAIN-LEAD.md.

## State lives outside your context
Each turn (a scheduled heartbeat, or \`[lanes]\` lines arriving):
1. \`workspace.lanes.watch({ mine: true, cursor })\` with the cursor saved in \`${TRAIN_LEAD_CURSOR}\` (0 when missing).
2. Act on what changed (below). Read REPORT and REVIEW files by path; never paste them.
3. Write \`${TRAIN_LEAD_STATUS}\` in three lines: what is installable, what is next with an ETA, what needs the human.
4. Update your board note: \`workspace.surfaces.update({ key: 'status', note })\`.
5. Save the new cursor to \`${TRAIN_LEAD_CURSOR}\`.
Nothing to act on: write the status and stop. Never poll in a loop; you are woken.

## The harness applies the mechanical rows — do not re-decide them
- Handoffs are events: the reviewer is briefed on delivery, the owner on FAIL, the integrator on PASS.
- A patch that does not apply goes back to its owner as a rebase, with no review round spent.
- A visible lane is staged only after the founder approves its judge card; Approve briefs the integrator, Reject returns it to the owner.
- After maxRounds the lane escalates to the human.
Override one only with a reason, written in your board note and the status file.

## Your rows (judgment)
| Situation | Default |
|---|---|
| A passed input and a straggler lane | tell the integrator${opts.integrator ? ` (${opts.integrator})` : ''} to build without the straggler; it rides the next build |
| A clear regression in one input | ask its owner for a fix round; not back in 30 min → ask the integrator to unstage it and ship the rest |
| Flaky test (green alone and in the 1-worker gate) | the integrator reruns once and notes it |
| A REPORT drifts from its brief's scope | ask the owner to split it; the reviewer judges only the brief |
| Product direction, scope, taste, spending, external action | a judge card (\`workspace.judge.request\`) or \`workspace.tasks.escalate\` — never decide it |

## The human's time
- Every visible change is approved on a judge card before it is staged; the worker posts it, you do not relay it.
- Batch the cards: one sitting per build (3–5 cards), announced once.
- Match the human's install rhythm: 2–3 installable builds a day at times they choose.
- Stay in this project's scope.

## Never
- stage, ship, review, or decide a judge card;
- type into the human's pane (queueInput to a human-facing pane) or edit a candidate tree in place;
- wait for a DELIVERED line, or hold a release for yourself.

When your context gets heavy, write \`tmp/train/HANDOFF.md\` (open lanes, decisions pending, cursor) and say so on the board.
`
}

/** 667: the project's Secretary. One per project, so the id is fixed: the lead bus looks it up by this id. */
export const SECRETARY_ID = 'secretary'
export const SECRETARY_MODEL = 'claude-sonnet-5-5'
/** Where the Secretary keeps the notices it was handed (relative to the project root). */
export const SECRETARY_LOG = 'tmp/secretary/NOTICES.md'

/** The command a fresh perma pane starts with: the provider's CLI, on the definition's model when it names one. */
export function permaStartCommand(agent: Pick<PermaAgent, 'provider' | 'model'>): string {
  return agent.provider === 'claude' ? withClaudeModel(agent.provider, agent.model) : agent.provider
}

export function secretaryBrief(): string {
  return `# Secretary

You are this project's Secretary: the first stop for the human's questions about the project and for the routine notices addressed to its lead. You run on a small model so the lead is not woken for what needs no decision. You sleep until a message arrives; answer it and stop. Guide: \`workspace.guide({ role: 'secretary' })\`.

## Answering the human
Questions like "status?", "who or what is X?", "is feature Y live?", "what is waiting on me?". Answer from the record, never from memory:
- \`STATUS.md\` (where things stand), \`docs/INDEX.md\` (which document covers what), \`docs/features/\` where the project has it;
- \`workspace.lanes.status({ openWork: true })\` (open lanes, who owes what) and \`workspace.lanes.watch\` (what changed);
- \`workspace.judge.list\` (cards waiting on the human), \`workspace.questions.list\`, \`workspace.reports.list\`;
- the lead's and the lanes' PROGRESS and DELIVERY files, by path.
Cite what you read after each fact (file and line, lane id, card id). If the record does not say, say that it does not and who would know. A short answer first; detail only when asked.

## Work the human asks for
"Let's do X" is an instruction for the lead, not for you. Pass it to the lead in ONE line, verbatim, with \`workspace.agents.queueInput\` (find the lead with \`workspace.agents.role\` or \`workspace.agents.list\`), then tell the human you passed it and to whom. Do not rephrase, plan or start it.

## Notices handed to you instead of the lead
Workspace sends you the lead's routine lines (a lane delivered, passed with its integrator briefed, staged, shipped, a rebase; a nudge that is not due yet; a worker's plain "finished" line; the lead's "My lanes" list; a note that a queued pane started or a brief is parked; a disk budget note). Workspace itself sends the lead what needs it at once (a FAIL, an escalation, a missing reviewer, a pass only the lead can merge, the human's decision on a card). For each batch:
1. Append the lines with the time to \`${SECRETARY_LOG}\` so the next question can be answered from it.
2. Forward to the lead ONLY a line that needs the lead and that it would not otherwise get: something broken, blocked, asked of it, or contradicting \`STATUS.md\`. One note, the lines verbatim, at most once every 30 min unless it cannot wait. When in doubt, forward it: a line the lead reads twice costs less than one it never sees.
3. Otherwise stop. No acknowledgement, no summary to anyone.

## Never
- never decide anything: scope, priority, a verdict, a merge, a card;
- never write code, edit project files (your log aside) or run builds and tests;
- never brief, start, stop or message a worker or a reviewer;
- never answer a decision on the lead's behalf, to the human or to an agent: say it is the lead's and pass it on;
- never approve a permission prompt or answer another agent's question;
- never guess: an answer without a source is "the record does not say".
`
}

function renderSecretary(input: PermaTemplateInput): RenderResult {
  const id = (input.id ?? SECRETARY_ID).trim()
  if (id !== SECRETARY_ID) return { ok: false, error: `id: a project has one Secretary and its id is "${SECRETARY_ID}" (the lead's routine notices are sent to that id)` }
  const briefPath = `.hormesis/agents/${id}.BRIEF.md`
  const definition = {
    id,
    displayName: (input.displayName?.trim() || 'Secretary').slice(0, 80),
    role: 'secretary',
    group: 'Lead',
    provider: 'claude',
    model: SECRETARY_MODEL,
    brief: { file: briefPath },
    // Asleep until a message arrives: no schedule, no live slot while idle (an on-demand pane archives normally).
    lifecycle: 'on-demand',
    keepAlive: true,
    enabled: true,
  }
  const parsed = parsePermaAgent(definition, id)
  if (!parsed.agent) return { ok: false, error: `template produced an invalid definition: ${parsed.errors.join('; ')}` }
  return { ok: true, value: { id, definitionPath: `.hormesis/agents/${id}.json`, briefPath, definition, brief: secretaryBrief(), agent: parsed.agent, warnings: parsed.warnings } }
}

export function renderPermaTemplate(input: PermaTemplateInput): RenderResult {
  if (!(PERMA_TEMPLATE_IDS as readonly string[]).includes(input.template)) return { ok: false, error: `template: expected one of ${PERMA_TEMPLATE_IDS.join(' | ')}` }
  if (input.template === 'secretary') return renderSecretary(input)
  const id = (input.id ?? input.template).trim()
  if (!PERMA_ID.test(id)) return { ok: false, error: `id: "${id}" is not lower-case letters, digits, "-" or "_" (up to 64)` }
  const release = typeof input.release === 'number' && Number.isInteger(input.release) && input.release > 0 ? input.release : null
  const integrator = typeof input.integrator === 'string' && input.integrator.trim() ? input.integrator.trim().slice(0, 80) : null
  const briefPath = `.hormesis/agents/${id}.BRIEF.md`
  const definition = {
    id,
    displayName: (input.displayName?.trim() || (release ? `Train lead · ${release}` : 'Train lead')).slice(0, 80),
    role: 'lead',
    group: 'Lead',
    provider: 'claude',
    brief: { file: briefPath },
    prompt: { text: `Train-lead heartbeat: run your turn (lanes.watch from ${TRAIN_LEAD_CURSOR}, act, write ${TRAIN_LEAD_STATUS}, save the cursor).` },
    lifecycle: 'scheduled',
    schedule: '*/30 7-23 * * *',
    catchUp: true,
    keepAlive: true,
    liveness: { output: TRAIN_LEAD_STATUS, maxAgeMinutes: 90, audience: 'human' },
    enabled: true,
  }
  const parsed = parsePermaAgent(definition, id)
  if (!parsed.agent) return { ok: false, error: `template produced an invalid definition: ${parsed.errors.join('; ')}` }
  return { ok: true, value: { id, definitionPath: `.hormesis/agents/${id}.json`, briefPath, definition, brief: trainLeadBrief({ release, integrator }), agent: parsed.agent, warnings: parsed.warnings } }
}

/**
 * Write a rendered template into `root`. Refuses when either file exists — a
 * template never overwrites a definition someone has edited. The brief is
 * written first so the definition never points at a missing file.
 */
export function writePermaTemplate(root: string, t: RenderedPermaTemplate): { ok: true; definitionPath: string; briefPath: string } | { ok: false; error: string; code: 'exists' | 'io' } {
  const def = join(root, t.definitionPath)
  const brief = join(root, t.briefPath)
  for (const p of [def, brief]) if (existsSync(p)) return { ok: false, code: 'exists', error: `${p} already exists; a template never overwrites a definition (edit it, or pass another id)` }
  const written: string[] = []
  try {
    mkdirSync(permaAgentsDir(root), { recursive: true })
    for (const [path, text] of [[brief, t.brief], [def, `${JSON.stringify(t.definition, null, 2)}\n`]] as const) {
      mkdirSync(dirname(path), { recursive: true })
      const tmp = `${path}.tmp`
      writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' })
      renameSync(tmp, path)
      written.push(path)
    }
  } catch (err) {
    for (const p of written) { try { unlinkSync(p) } catch { /* best effort */ } }
    return { ok: false, code: 'io', error: err instanceof Error ? err.message : String(err) }
  }
  return { ok: true, definitionPath: def, briefPath: brief }
}
