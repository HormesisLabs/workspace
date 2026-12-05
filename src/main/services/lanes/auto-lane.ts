import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { isAbsolute, join } from 'path'
import { getLogger } from '../logger'
import { lanes } from './host'

/**
 * 435 S5b: the automatic lane, at spawn (PLAN §2; the agent's rulings). An isolated worker spawned by a lead gets a lane
 * at once, so its branch always has a route to main: owner = the worker, integrator and lead = the spawning pane,
 * reviewer = assigned at the first delivery (lazy). The lane is SILENT (no brief typed before the lead's own); the
 * worker learns its id from the line returned here, which the spawn route adds to the first brief's isolation line.
 * A lead's own lane for that worker replaces this one while nothing is delivered on it (`LaneService.create`).
 */

const logger = getLogger('lanes')

export interface AutoLaneSpawn {
  /** 571: the role it was spawned with. */
  role?: string
  ownerPaneId: string
  leadPaneId: string
  /** 527: `baseBranch`, the branch the tree started from (the default branch), is the lane's target. */
  isolation: { tree: string; branch: string; main: string; baseBranch?: string }
  title: string
  projectId: string | null
  userData: string
  /** 482: the lead's task brief (`openClaudePane({ brief })`): an absolute file path. A queued pane gets it at start. */
  brief?: string | null
}

/** 571: a reviewer reads and reports. Its verdict is the delivery; a branch route to main would stay empty for good. */
const READ_ONLY_ROLE = /\b(reviewer|checker|verifier)\b/i

export async function autoLaneForSpawn(i: AutoLaneSpawn): Promise<{ id: string; line: string } | null> {
  if (i.role && READ_ONLY_ROLE.test(i.role)) return null
  const slug = i.isolation.branch.replace(/^hw\//, '').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 70)
  const id = `auto/${slug}`
  const dir = join(i.userData, 'lanes', 'auto')
  const brief = join(dir, `${slug}.md`)
  // 482: only a real file is a task brief; anything else is ignored (said in the log), never a refusal of the spawn.
  const taskBrief = typeof i.brief === 'string' && isAbsolute(i.brief.split('#')[0]) && existsSync(i.brief.split('#')[0]) && !i.brief.includes('\n') && i.brief.length <= 1_000 ? i.brief : null
  if (i.brief && !taskBrief) logger.warn(`[lanes] automatic lane ${id}: brief ${String(i.brief).slice(0, 200)} is not an absolute path to a file; not recorded`)
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(brief, [
      `# Automatic lane ${id}`,
      '',
      `Opened by Workspace when this isolated worker was spawned: its branch ${i.isolation.branch} (worktree ${i.isolation.tree})`,
      `has a route to ${i.isolation.baseBranch ? `${i.isolation.baseBranch} in ${i.isolation.main}` : `${i.isolation.main}'s base branch`} through review and merge.`,
      '',
      taskBrief ? `The task brief: ${taskBrief}. When the work is done, the worker commits on its branch and` : 'The brief is the lead\'s own first message to the worker. When the work is done, the worker commits on its branch and',
      `delivers it with workspace.lanes.deliver({ id: '${id}', branch: '${i.isolation.branch}', report: '<its DELIVERY note>' }).`,
      'A separate reviewer is assigned at that first delivery; on PASS the lead (the integrator) merges with workspace.lanes.merge.',
      '',
    ].join('\n'))
  } catch (err) {
    logger.warn(`[lanes] automatic lane brief not written (${err}); no automatic lane for ${i.ownerPaneId}`)
    return null
  }
  const res = await lanes().createAuto({ id, title: i.title, owner: i.ownerPaneId, lead: i.leadPaneId, base: i.isolation.main, brief, project: i.projectId, taskBrief, target: i.isolation.baseBranch ?? null })
  if (!res.ok) {
    logger.warn(`[lanes] automatic lane not opened for ${i.ownerPaneId}: ${res.error}`)
    return null
  }
  return {
    id,
    line: `This work has a lane: when it is done, commit on ${i.isolation.branch} and deliver it with workspace.lanes.deliver({ id: '${id}', branch: '${i.isolation.branch}', report: '<your DELIVERY note>' }); a separate reviewer is assigned then, and your lead merges it after a PASS.`,
  }
}
