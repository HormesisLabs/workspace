import { claudeEnvPrefix, claudeThemeFlag, shellQuote, type ColorScheme } from '../../../shared/claude'
import { buildCodexCommand } from '../../../shared/codex'

/**
 * 200: start an agent from the map, into a project and a sidebar group, without leaving Home. The same three calls the
 * Tasks panel's "assign to Claude" makes (createTerminal → tabs.add → back-reference), plus the group and the name
 * the popover picked. It never depends on a TerminalGrid being mounted for the project (the drain in
 * lib/spawn-request only serves the ACTIVE project), so it works for any project on the map.
 */
export type MapSpawnProvider = 'claude' | 'codex'
export interface MapSpawnRequest {
  projectId: string
  cwd: string
  projectTitle: string
  provider: MapSpawnProvider
  /** Sidebar group; undefined = loose in the project. */
  group?: string
  /** The agent's name (a user rename of its pane); blank = the default title. */
  name?: string
  /** The first thing it is asked to do, passed as the CLI's opening prompt; blank = none. */
  brief?: string
}
/** The process is running once `createTerminal` returns. A step after that which fails is reported, never thrown: a
 *  retry would start a SECOND agent (Verifier F, D1). `paneId` is absent only when its tab could not be recorded. */
export interface MapSpawnResult { tabId?: string; paneId?: string; failed?: { step: string; message: string } }

/** The slice of `window.workspace` this needs: injectable so the tests see exactly what is called. */
export interface MapSpawnBridge {
  createTerminal: (params: { cwd: string; domainId?: string; kind: MapSpawnProvider; autoCommand?: string }) => Promise<string>
  tabs: {
    add: (params: { sessionId: string; domainId: string | null; cwd: string; title: string; paneKind: MapSpawnProvider }) => Promise<unknown>
    setGroup: (tabId: string, group: string | null) => Promise<unknown>
    renamePane: (tabId: string, paneId: string, title: string | null) => Promise<unknown>
  }
}

/** The command line the pane types: the provider's own start command, with the brief as its opening prompt. */
export function mapSpawnCommand(provider: MapSpawnProvider, brief: string | undefined, scheme: ColorScheme): string {
  const prompt = brief?.trim()
  if (provider === 'codex') return prompt ? `${buildCodexCommand()} ${shellQuote(prompt)}` : buildCodexCommand()
  return [claudeEnvPrefix(scheme), `claude ${claudeThemeFlag(scheme)}`, prompt ? shellQuote(prompt) : ''].filter(Boolean).join(' ')
}

/** `onPlaced`: called with the new pane as soon as its tab exists — before the group and name are written — so the map
 *  can save the card's position before the agent can arrive anywhere else. Throws only while nothing has started (the
 *  terminal itself failed), the one case where trying again is safe. */
export async function spawnMapAgent(req: MapSpawnRequest, bridge: MapSpawnBridge, scheme: ColorScheme, onPlaced?: (paneId: string) => void): Promise<MapSpawnResult> {
  const sessionId = await bridge.createTerminal({ cwd: req.cwd, domainId: req.projectId, kind: req.provider, autoCommand: mapSpawnCommand(req.provider, req.brief, scheme) })
  if (!sessionId) throw new Error('The terminal did not start')
  const why = (err: unknown) => err instanceof Error ? err.message : String(err)
  let tab: { id?: string; activePaneId?: string } | null
  try { tab = await bridge.tabs.add({ sessionId, domainId: req.projectId, cwd: req.cwd, title: `${req.projectTitle} • ${req.provider}`, paneKind: req.provider }) as typeof tab }
  catch (err) { return { failed: { step: 'recording its tab', message: why(err) } } }
  if (!tab?.id || !tab.activePaneId) return { failed: { step: 'recording its tab', message: 'no tab came back' } }
  const tabId = tab.id, paneId = tab.activePaneId
  onPlaced?.(paneId)
  // Group and name are each tried once; the first failure is reported, the other step still runs.
  let failed: MapSpawnResult['failed']
  if (req.group) try { await bridge.tabs.setGroup(tabId, req.group) } catch (err) { failed = { step: `filing it in ${req.group}`, message: why(err) } }
  const name = req.name?.trim()
  if (name) try { await bridge.tabs.renamePane(tabId, paneId, name) } catch (err) { failed ??= { step: `naming it ${name}`, message: why(err) } }
  return { tabId, paneId, ...(failed ? { failed } : {}) }
}
