import { isAbsolute } from 'path'
import { firstBriefs } from './agent-handbook-host'
import { tellSender } from './delivery-plumbing'
import { getLogger } from './logger'
import { ptyManager, type QueuedStartOutcome } from './pty-manager'
import { deliverQueueInput } from './queue-input-deliver'

/**
 * 571: what happens to a pane spawned at a full live-agent budget. `openClaudePane({ brief })` used to reach a pane only
 * through an automatic lane, so a worker on a shared checkout lost its brief without a word, and two reviewers waited
 * 2 h at an empty prompt (BirdBite PROD lead, 5 Nov). Now the brief waits in the held pane's inbox and is typed when its
 * agent starts, recorded in the ledger like any delegation, and the spawner hears how it went either way.
 */
const logger = getLogger('queued-spawn')

/** A file path is a pointer to read; anything else is the brief itself. */
export function spawnBriefText(brief: string): string {
  const text = brief.trim()
  const pointer = isAbsolute(text) && !text.includes('\n') && text.length <= 1024
  return pointer ? `Your task brief is ${text}. Read it in full, then do the work.` : text
}

export interface QueuedSpawnDeps {
  deliver: typeof deliverQueueInput
  /** The role guide and first-brief lines armed for this pane. */
  firstBrief(sessionId: string, prompt: string): string
  /** A brief that never left: the next one still owes the guide. */
  restoreFirstBrief(sessionId: string, prompt: string): void
  tell: typeof tellSender
  watchStart(sessionId: string, fn: (outcome: QueuedStartOutcome) => void): boolean
  /** Records it on the pane's lane, so the lane's brief-at-start does not type it again. */
  noteLaneBrief(laneId: string, status: 'parked' | 'delivered'): void | Promise<void>
}

const liveDeps: QueuedSpawnDeps = {
  deliver: deliverQueueInput,
  firstBrief: (sessionId, prompt) => firstBriefs.take(sessionId, prompt)?.prompt ?? prompt,
  restoreFirstBrief: (sessionId, prompt) => firstBriefs.untake(sessionId, prompt),
  tell: tellSender,
  watchStart: (sessionId, fn) => ptyManager.watchQueuedStart(sessionId, fn),
  noteLaneBrief: async (laneId, status) => { (await import('./lanes/host')).lanes().noteSpawnBrief(laneId, status) },
}

export interface QueuedSpawn {
  sessionId: string
  title: string
  /** The agent pane that spawned it, if any: told how the start went. */
  spawnerSessionId?: string | null
  brief?: string | null
  laneId?: string | null
}

/** A pane admitted in the moment after its hold types the brief at once, which can take a minute: the spawn answers first. */
const PARK_ANSWER_MS = 2_000

const started = (title: string, typed: boolean): string => `${title} started${typed ? ' and its brief was typed' : ''}: it held for a slot and is running now.`
const closed = (title: string): string => `${title} closed before it started. Nothing ran.`
const failed = (title: string): string => `${title} could not start: its agent exited at launch. Workspace Health has a Restart for it.`

/**
 * Called once for a spawn the budget held. The spawner is told once. With a brief its own delivery says how it went (a
 * failed one through the ledger's `message-not-delivered`), so only a pane with no brief needs the start watch.
 * Answers whether a brief is waiting in the pane.
 */
export async function afterQueuedSpawn(spawn: QueuedSpawn, deps: QueuedSpawnDeps = liveDeps): Promise<{ briefParked: boolean }> {
  const { sessionId, title, spawnerSessionId: spawner } = spawn
  const tell = (event: 'queued-pane-started' | 'queued-pane-failed', text: string) => { void deps.tell({ event, senderSessionId: spawner, text }) }
  const brief = spawn.brief?.trim()
  if (!brief) {
    if (spawner) deps.watchStart(sessionId, (outcome) => {
      if (outcome === 'started') tell('queued-pane-started', started(title, false))
      else tell('queued-pane-failed', outcome === 'closed' ? closed(title) : failed(title))
    })
    return { briefParked: false }
  }
  const prompt = deps.firstBrief(sessionId, spawnBriefText(brief))
  const refused = (err: unknown): { briefParked: false } => {
    // The route still answers: the pane exists, and the lead can brief it once it runs.
    logger.warn(`brief for queued pane ${sessionId} could not be parked: ${err instanceof Error ? err.message : String(err)}`)
    deps.restoreFirstBrief(sessionId, prompt)
    tell('queued-pane-failed', `${title}'s brief could not be queued. Send it once the pane has started.`)
    return { briefParked: false }
  }
  const delivery = deps.deliver({
    sourceSessionId: spawner ?? 'external',
    targetSessionId: sessionId,
    prompt,
    kind: 'delegation',
    onDelivered: () => {
      tell('queued-pane-started', started(title, true))
      if (spawn.laneId) void deps.noteLaneBrief(spawn.laneId, 'delivered')
    },
  }).then((outcome) => ({ briefParked: outcome.body.parked === true }), refused)
  let timer: ReturnType<typeof setTimeout> | undefined
  const answer = await Promise.race([delivery, new Promise<{ briefParked: true }>((resolve) => { timer = setTimeout(() => resolve({ briefParked: true }), PARK_ANSWER_MS) })])
  clearTimeout(timer)
  if (answer.briefParked && spawn.laneId) await deps.noteLaneBrief(spawn.laneId, 'parked')
  return answer
}
