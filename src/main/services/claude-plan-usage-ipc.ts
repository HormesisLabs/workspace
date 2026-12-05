import type { IpcMain } from 'electron'
import { existsSync } from 'fs'
import { isSecondaryInstance, mayInstallGlobalConfig, SECONDARY_CONFIG_REASON } from './instance'
import { getLogger } from './logger'
import {
  CLAUDE_PLAN_USAGE_IPC,
  type ClaudePlanUsageSetResult,
  type ClaudePlanUsageStatus,
} from '../../shared/claude-plan-usage'

/**
 * "Show Claude plan usage": the ONLY path that installs the statusLine.
 *
 * Renderer IPC, deliberately not an HTTP route: every agent pane holds the
 * local API key, and an agent must not be able to opt the human into a change
 * to their global Claude settings.
 */
export interface ClaudePlanUsageDeps {
  isEnabled(): boolean
  persist(enabled: boolean): Promise<void>
  enable(): Promise<{ chained: boolean }>
  disable(): Promise<unknown>
  installStatus(): Promise<{ installed: boolean; chained: boolean }>
  clearReadings(): Promise<void>
  /** Remove the generated script after a failed enable (nothing references it). */
  discardScript(): Promise<void>
  hasPendingState(): boolean
  /** The app log (the statusLine's other lines are in scope `claude-config`). */
  log?(line: string): void
}

/** Boot's line for an entry that is gone while the setting is on: nothing reinstalls it (see syncOnBoot), so without
 *  this line the outage is silent. 12 Oct ~20:40 a whole-file rewrite of settings.json removed it, and plan usage
 *  stayed stale for 3 days with no log line (research round 4, gauges item 7). */
export const STATUSLINE_DRIFTED_LINE = 'claude statusLine: plan usage on but not installed (drifted)'

async function defaultDeps(): Promise<ClaudePlanUsageDeps> {
  const settings = await import('./settings')
  const config = await import('./claude-config')
  const { claudePlanUsage } = await import('./agent-activity/claude-plan-usage')
  const { unlink } = await import('fs/promises')
  const { accountStore } = await import('./accounts/profiles')
  const { join } = await import('path')
  // Account profiles (S4) each have their own settings.json: the toggle bridges
  // every one, so plan usage reads the same on every subscription's panes.
  // A profile whose folder was deleted is skipped: writing its settings would
  // recreate the folder and turn its panes' "folder missing" into a fresh start.
  const profileTargets = () => accountStore().snapshot().profiles
    .filter((p) => p.configDir && existsSync(p.configDir))
    .map((p) => ({ settingsPath: join(p.configDir!, 'settings.json'), stateKey: p.id }))
  return {
    isEnabled: settings.getClaudePlanUsageSync,
    persist: settings.setClaudePlanUsage,
    enable: async () => {
      const result = await config.enableClaudeStatusLine()
      for (const t of profileTargets()) await config.enableClaudeStatusLine(t).catch(() => undefined)
      return result
    },
    disable: async () => {
      for (const t of profileTargets()) await config.disableClaudeStatusLine(t).catch(() => undefined)
      return config.disableClaudeStatusLine()
    },
    installStatus: config.getClaudeStatusLineStatus,
    clearReadings: () => claudePlanUsage.clear(),
    discardScript: async () => {
      if (!(await config.getClaudeStatusLineStatus()).installed) await unlink(config.claudeStatusLinePaths().scriptPath).catch(() => {})
    },
    hasPendingState: () => existsSync(config.claudeStatusLinePaths().statePath),
    log: (line) => getLogger('claude-config').warn(line),
  }
}

const message = (err: unknown): string => err instanceof Error ? err.message : String(err)

export class ClaudePlanUsageControl {
  private queue: Promise<unknown> = Promise.resolve()
  constructor(private deps: () => Promise<ClaudePlanUsageDeps> = defaultDeps, private env: NodeJS.ProcessEnv = process.env) {}

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  async status(): Promise<ClaudePlanUsageStatus> {
    const d = await this.deps()
    const enabled = d.isEnabled()
    try {
      const { installed, chained } = await d.installStatus()
      return { enabled, chained, install: installed ? 'installed' : enabled ? 'drifted' : 'not-installed' }
    } catch {
      return { enabled, chained: false, install: 'error' }
    }
  }

  setEnabled(enabled: boolean): Promise<ClaudePlanUsageSetResult> {
    return this.exclusive(async () => {
      const d = await this.deps()
      // A test boot's userData is throwaway; a statusLine pointing into it would
      // break every later Claude session's status line on this machine.
      // A secondary never touches the global statusLine, in EITHER direction:
      // turning it off would rewrite the primary's settings.json (verifier F, B1).
      if (isSecondaryInstance(this.env)) return { ok: false, error: SECONDARY_CONFIG_REASON, status: await this.status() }
      if (enabled && !mayInstallGlobalConfig(this.env)) return { ok: false, error: 'disabled under E2E', status: await this.status() }
      if (enabled) {
        try {
          await d.enable()
          await d.persist(true)
          return { ok: true, status: await this.status() }
        } catch (err) {
          await d.discardScript().catch(() => {})
          return { ok: false, error: message(err), status: await this.status() }
        }
      }
      // Off first, so the receiver stops accepting readings before we restore.
      await d.persist(false)
      try {
        await d.disable()
        return { ok: true, status: await this.status() }
      } catch (err) {
        return { ok: false, error: message(err), status: await this.status() }
      } finally {
        await d.clearReadings().catch(() => {})
      }
    })
  }

  /**
   * Boot: refresh the script and Node path of an entry the human enabled, and
   * finish an interrupted opt-out. Never installs a missing entry — if the user
   * removed it from settings.json by hand, that edit wins until they toggle.
   */
  syncOnBoot(): Promise<void> {
    return this.exclusive(async () => {
      if (!mayInstallGlobalConfig(this.env)) return
      const d = await this.deps()
      if (d.isEnabled()) {
        if ((await d.installStatus()).installed) await d.enable()
        else d.log?.(STATUSLINE_DRIFTED_LINE)
      } else if (d.hasPendingState()) {
        await d.disable()
      }
    })
  }
}

export const claudePlanUsageControl = new ClaudePlanUsageControl()

export function registerClaudePlanUsageHandlers(ipc: Pick<IpcMain, 'handle'>, control: ClaudePlanUsageControl = claudePlanUsageControl): void {
  ipc.handle(CLAUDE_PLAN_USAGE_IPC.status, () => control.status())
  ipc.handle(CLAUDE_PLAN_USAGE_IPC.setEnabled, async (_event, input: unknown) => {
    const data = input as { enabled?: unknown } | null
    if (!data || typeof data !== 'object' || Object.keys(data).some(k => k !== 'enabled') || typeof data.enabled !== 'boolean') {
      return { ok: false, error: 'invalid input', status: await control.status() } satisfies ClaudePlanUsageSetResult
    }
    return control.setEnabled(data.enabled)
  })
}
