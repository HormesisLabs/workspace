/**
 * N5 (359): the words an isolated worker is given about its automatic lane, pure so the agent-tools guard
 * (`agent-handbook-tools.guard.test.ts`) reads exactly what is typed. `docs` is a required argument of
 * `workspace.lanes.deliver` (`mcp-server/server.ts` lanes.deliver `required`; the live service refuses a delivery
 * without it as `docs-required`, `service.ts` `requireDocs`), so the call it shows names it.
 */

/** The deliver call, with every required argument. */
export function autoLaneDeliverCall(id: string, branch: string, report: string): string {
  return `workspace.lanes.deliver({ id: '${id}', branch: '${branch}', report: '${report}', docs: '<the docs you updated, or none — why>' })`
}

/** The line the worker's first brief carries (beside its isolation line). */
export function autoLaneLine(id: string, branch: string): string {
  return `This work has a lane: when it is done, commit on ${branch} and deliver it with ${autoLaneDeliverCall(id, branch, '<your DELIVERY note>')}; a separate reviewer is assigned then, and your lead merges it after a PASS.`
}
