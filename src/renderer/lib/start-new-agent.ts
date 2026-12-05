import { requestAgentSpawn, type AgentSpawnRequest } from './spawn-request'
import { requestAddProject } from './open-home'

/**
 * 665: "Start a new agent" from a place that has no agent to offer (the session browser's empty list). It starts the
 * agent this computer has, Claude first, in the given project; with no project it opens Add project, where a folder
 * becomes one. With neither CLI found it still asks for Claude: the pane then says what to install.
 */
export async function startNewAgent(
  where: { domainId: string | null | undefined; homeOpen: boolean },
  bridge: { listAgentAdapters: () => Promise<{ name: string; available: boolean }[]> },
  act: { spawn: (req: AgentSpawnRequest) => void; addProject: () => void } = { spawn: requestAgentSpawn, addProject: requestAddProject },
): Promise<'spawned' | 'add-project'> {
  if (!where.domainId) { act.addProject(); return 'add-project' }
  let found: { name: string; available: boolean }[] = []
  try { found = await bridge.listAgentAdapters() } catch { /* unknown: ask for Claude, the pane reports a missing CLI */ }
  const has = (name: string) => found.some((c) => c.name === name && c.available)
  const paneKind = !has('claude') && has('codex') ? 'codex' : 'claude'
  act.spawn({ domainId: where.domainId, paneKind, ...(where.homeOpen ? { dock: true } : {}) })
  return 'spawned'
}
