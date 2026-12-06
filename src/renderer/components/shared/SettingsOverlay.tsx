import { HeavyMemorySettings } from './HeavyMemorySettings'
import { HEAVY_MEMORY_FLOOR_DEFAULT, normalizeHeavyMemoryFloor } from '../../../shared/heavy-memory-policy'
import { StorageSettings } from './StorageSettings'
import { Toggle, Field } from './SettingsControls'
import { TranscriptArchiveSettings } from './TranscriptArchive'
import { LearnedNotAskSettings } from './LearnedNotAskSettings'
import { DEFAULT_HELPER_MODEL, DEFAULT_ROLE_MODELS, MODEL_ROLES, type HelperModel, type RoleModels } from '../../../shared/agent-model'
import { GlobalConfigConsent } from '../onboarding/GlobalConfigConsent'
import type { ApprovalAgent, ApprovalMode } from '../../../shared/agent-approval'
import { useSidebarAccordion } from '../../lib/sidebar-accordion'
import { useAsleepPrefs } from '../../views/home/asleep-prefs'
import { MAP_MOTIONS, WIRE_CORNERS, useMapMotion } from '../../views/home/map-motion'
import { useSecondaryReason } from '../../lib/instance-info'
import { AccountsSettings } from './AccountsSettings'
import './settings.css'
import { useEffect, useMemo, useState } from 'react'
import { useTheme, type ThemeMode } from '../../lib/theme'
import { FONT_PRESETS, useTerminalPrefs } from '../../lib/terminal-prefs'
import { ArchivedProjectsOverlay } from './ArchivedProjectsOverlay'
import { TrashOverlay } from './TrashOverlay'
import { prettyPath } from '../../../shared/paths'
import { FEATURES } from '../../../shared/feature-flags'
import { SETTINGS_COPY } from './settings-copy'
import { LicenseActivateForm } from './LicenseActivateForm'
import type { LicenseStatus } from '../../../shared/license'
import { useTerminalStore } from '../../stores/terminalStore'
import {
  RECENT_SORT_LABELS,
  RECENT_SORT_HINTS,
  RECENT_SORT_DEFAULT,
  isRecentSortMode,
  type RecentSortMode,
} from '../../lib/recent-sort'
import { leaves } from '../../utils/splitTree'
import {
  useShowGroupsInTabStrip,
  setShowGroupsInTabStrip,
} from '../../lib/show-groups-in-strip'

/** Bounds mirrored from main (settings.ts owns them), so the input cannot
 *  offer a value the settings layer would clamp away. */
const SCROLLBACK_MB_MIN = 2
const SCROLLBACK_MB_MAX = 128
const SCROLLBACK_MB_DEFAULT = 16

/** MB → a human size, so the cost line reads "1.2 GB" rather than "1216 MB". */
function formatMB(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`
}
import {
  setRecentVisibleRows,
  RECENT_ROWS_EVENT,
  VISIBLE_ROWS as RECENT_DEFAULT_ROWS,
  MIN_ROWS as RECENT_MIN_ROWS,
  MAX_ROWS as RECENT_MAX_ROWS,
} from '../sidebar/RecentAgents'
import { ReportsSettings } from '../reports/ReportsSettings'
import { kbd } from '../../lib/platform'

/**
 * Settings overlay (⌘,). Three sections:
 *   - General: scan-root directory (used by the onboarding wizard /
 *     `+ Add project` flow).
 *   - Railway: API token + webhook secret. Both stored encrypted via
 *     Electron safeStorage.
 *   - MCP: install helper that generates the `~/.claude.json` snippet
 *     pointing at this workspace's MCP server. Copy-to-clipboard.
 *
 * Esc / backdrop click closes. Saves are fire-and-forget; each input
 * commits on blur with a small confirmation pulse.
 */

interface Props {
  onClose: () => void
  /** Open straight onto a tab — used by the status-bar trial item, which is a
   *  request to see the License tab, not just "open settings". */
  initialTab?: Tab
  /** Opened by "Enable usage": focus the plan-usage toggle in Accounts. */
  accountsFocus?: 'plan-usage'
}

type Tab =
  | 'storage'
  | 'general'
  | 'appearance'
  | 'workspace'
  | 'notifications'
  | 'railway'
  | 'mcp'
  | 'accounts'
  | 'reports'
  | 'license'

const BASE_TABS = [
  'general',
  'appearance',
  'workspace',
  'notifications',
  'railway',
  'mcp',
  'accounts',
  'storage',
] as const

/**
 * License tab is only offered when the licensing flag is on (direct-sale
 * trial model — docs/DECISION-LICENSE-PRICING-2026-07.md), so a flag-off
 * founder build shows exactly the old settings.
 *
 * A FUNCTION, not a module-level constant. Reading the flag at module scope
 * captures it at import time, which makes the flag-off behaviour untestable:
 * a test can mock the flags module, but the array was already computed the
 * moment this file was imported, so mutating it later changes nothing. Every
 * other flag check in this feature reads at call time for the same reason.
 */
export function tabsFor(licensing: boolean, founderTools = true, accounts = true): readonly Tab[] {
  // Railway is the founder's tool (FEATURES.founderTools); Accounts has its own
  // flag (FEATURES.accounts, on in both builds since 302).
  const base = BASE_TABS.filter((t) => (t !== 'railway' || founderTools) && (t !== 'accounts' || accounts))
  return licensing ? ([...base, 'license'] as const) : base
}

/** 338: Reports appends after the existing tabs (tab order is muscle memory), before License, only with its flag. */
export function withReportsTab(tabs: readonly Tab[], reports: boolean): readonly Tab[] {
  if (!reports) return tabs
  const i = tabs.indexOf('license')
  return i < 0 ? [...tabs, 'reports'] : [...tabs.slice(0, i), 'reports', ...tabs.slice(i)]
}

export function SettingsOverlay({ onClose, initialTab, accountsFocus }: Props) {
  // Read at render, not at import — see tabsFor().
  const tabs = useMemo(() => withReportsTab(tabsFor(FEATURES.licensing, FEATURES.founderTools, FEATURES.accounts), FEATURES.reports), [])
  // Guard against a tab the current flags don't offer (initialTab:'license'
  // in a founder build) — otherwise the overlay would open on a blank body.
  const [tab, setTab] = useState<Tab>(
    initialTab && tabs.includes(initialTab) ? initialTab : 'general',
  )
  const [themeMode, themeApplied, setThemeMode] = useTheme()
  const [loaded, setLoaded] = useState(false)

  // Current settings snapshot.
  const [scanRoot, setScanRoot] = useState('')
  const [scanRootInput, setScanRootInput] = useState('')
  const [hasRailwayToken, setHasRailwayToken] = useState(false)
  const [hasRailwayWebhook, setHasRailwayWebhook] = useState(false)
  const [railwayTokenInput, setRailwayTokenInput] = useState('')
  const [railwayWebhookInput, setRailwayWebhookInput] = useState('')

  // MCP paths from main.
  const [mcpPaths, setMcpPaths] = useState<{
    appPath: string
    mcpEntry: string
    mcpEntryDev: string
    nodeExecutable: string
  } | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle')

  // Self-install status + action state.
  const [installStatus, setInstallStatus] = useState<{
    mcp: 'installed' | 'not-installed' | 'error'
    hooks: 'installed' | 'not-installed' | 'error'
  } | null>(null)
  const [installing, setInstalling] = useState(false)
  const [installResult, setInstallResult] = useState<string | null>(null)

  // Codex (OpenAI CLI) integration status + action state.
  const [codexStatus, setCodexStatus] = useState<{
    codexPresent: boolean
    mcp: 'installed' | 'not-installed' | 'error'
    notify: 'installed' | 'not-installed' | 'error'
  } | null>(null)
  const [roleModels, setRoleModels] = useState<RoleModels>(DEFAULT_ROLE_MODELS)
  const [agentApprovals, setAgentApprovals] = useState<Record<ApprovalAgent, ApprovalMode>>({ claude: 'auto', codex: 'auto' })
  const [helperModel, setHelperModel] = useState<HelperModel>(DEFAULT_HELPER_MODEL)
  const [codexInstalling, setCodexInstalling] = useState(false)
  const [codexResult, setCodexResult] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const [settings, paths, status, codex, rootInfo] = await Promise.all([
        window.workspace.settings.get(),
        window.workspace.settings.getMcpPaths(),
        window.workspace.settings.getClaudeInstallStatus(),
        window.workspace.settings.getCodexInstallStatus().catch(() => null),
        // "Current:" shows the root the main process would really scan, not an
        // assumed default — that default is platform-specific.
        window.workspace.projects.scanRootInfo().catch(() => null),
      ])
      if (cancelled) return
      setScanRoot(rootInfo ? prettyPath(rootInfo.root) : (settings.general.scanRoot ?? ''))
      setScanRootInput(settings.general.scanRoot ?? '')
      setHasRailwayToken(settings.railway.hasToken)
      setHasRailwayWebhook(settings.railway.hasWebhookSecret)
      setMcpPaths(paths)
      setInstallStatus(status)
      setCodexStatus(codex)
      setRoleModels(settings.general.roleModels ?? DEFAULT_ROLE_MODELS)
      setAgentApprovals(settings.general.agentApprovals ?? { claude: 'auto', codex: settings.general.codexAutoReview === false ? 'manual' : 'auto' })
      setNotificationPrefs(settings.notifications)
      setLoaded(true)
      // T-65DHC7: read apart, so an older main process (no handler) leaves the rest of Settings working.
      const helper = await window.workspace.settings.getApprovalHelperModel?.().catch(() => null)
      if (!cancelled && helper) setHelperModel(helper.model)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const [notificationPrefs, setNotificationPrefs] = useState<{
    nativeEnabled: boolean
    minSeverity: 'info' | 'warn' | 'error'
    muteAll: boolean
  }>({ nativeEnabled: true, minSeverity: 'info', muteAll: false })

  async function patchNotificationPrefs(patch: Partial<typeof notificationPrefs>) {
    const next = { ...notificationPrefs, ...patch }
    setNotificationPrefs(next)
    await window.workspace.settings.setNotifications(patch)
  }

  const [archivedOpen, setArchivedOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // A child overlay (archived / trash) owns Escape while it's open — don't
        // also tear down Settings underneath it. The child's own handler closes
        // it; the next Escape then closes Settings.
        if (archivedOpen || trashOpen) return
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose, archivedOpen, trashOpen])

  async function commitScanRoot() {
    const val = scanRootInput.trim()
    await window.workspace.settings.setScanRoot(val || null)
    // Re-resolve rather than echoing the input: clearing the field falls back
    // to the platform default, which only the main process knows.
    const info = await window.workspace.projects.scanRootInfo().catch(() => null)
    setScanRoot(info ? prettyPath(info.root) : val)
  }

  /** Browse for the scan root instead of typing an absolute path by hand. */
  async function pickScanRoot() {
    const path = await window.workspace.openDirectoryDialog({
      title: 'Choose a folder to scan for projects',
    })
    if (!path) return
    setScanRootInput(path)
    await window.workspace.settings.setScanRoot(path)
    setScanRoot(prettyPath(path))
  }

  async function commitRailwayToken() {
    const val = railwayTokenInput.trim()
    if (!val) return
    await window.workspace.railway.setToken(val)
    setRailwayTokenInput('')
    setHasRailwayToken(true)
  }

  async function clearRailwayToken() {
    await window.workspace.railway.setToken(null)
    setHasRailwayToken(false)
  }

  async function commitRailwayWebhook() {
    const val = railwayWebhookInput.trim()
    if (!val) return
    await window.workspace.settings.setRailwayWebhookSecret(val)
    setRailwayWebhookInput('')
    setHasRailwayWebhook(true)
  }

  async function clearRailwayWebhook() {
    await window.workspace.settings.setRailwayWebhookSecret(null)
    setHasRailwayWebhook(false)
  }

  const mcpSnippet = (() => {
    if (!mcpPaths) return ''
    // Prefer the built entry; the dev entry needs tsx and is best
    // documented as a separate snippet.
    return JSON.stringify(
      {
        mcpServers: {
          'hormesis-workspace': {
            command: mcpPaths.nodeExecutable,
            args: [mcpPaths.mcpEntry],
          },
        },
      },
      null,
      2,
    )
  })()

  const secondaryReason = useSecondaryReason()

  async function doInstall(withHooks: boolean) {
    setInstalling(true)
    setInstallResult(null)
    try {
      const r = await window.workspace.settings.installIntoClaude({ withHooks })
      const parts: string[] = []
      parts.push(`MCP ${r.mcp.status}${r.mcp.message ? ` (${r.mcp.message})` : ''}`)
      if (withHooks) parts.push(`hooks ${r.hooks.status}${r.hooks.message ? ` (${r.hooks.message})` : ''}`)
      setInstallResult(parts.join(' · '))
      const status = await window.workspace.settings.getClaudeInstallStatus()
      setInstallStatus(status)
    } catch (err) {
      setInstallResult(`Failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setInstalling(false)
    }
  }

  async function doCodexInstall() {
    setCodexInstalling(true)
    setCodexResult(null)
    try {
      const r = await window.workspace.settings.installIntoCodex()
      setCodexResult(
        `MCP ${r.mcp.status}${r.mcp.message ? ` (${r.mcp.message})` : ''} · notify ${r.notify.status}${r.skill ? ` · instructions ${r.skill.status}${r.skill.message ? `: ${r.skill.message}` : ''}` : ''}${r.hooks ? ` · hooks ${r.hooks.status}: ${r.hooks.message ?? ''}` : ''}`,
      )
      const status = await window.workspace.settings.getCodexInstallStatus()
      setCodexStatus(status)
    } catch (err) {
      setCodexResult(`Failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCodexInstalling(false)
    }
  }

  async function copyMcpSnippet() {
    try {
      await navigator.clipboard.writeText(mcpSnippet)
      setCopyState('copied')
      setTimeout(() => setCopyState('idle'), 1500)
    } catch {
      // ignore — fallback would be a textarea hack; users can still
      // select-all manually.
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[min(620px,92vw)] max-h-[80vh] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))] flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[rgb(var(--fg))] uppercase tracking-[0.2em]">
            Settings
          </h2>
          <button
            onClick={onClose}
            className="w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            title="Close (Esc)"
          >
            <svg width="10" height="10" viewBox="0 0 8 8" fill="none">
              <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        {/* 410 (alpha audit S2b): "Claude & Codex" wrapped onto two lines inside its 24-px tab. A label is one line; a window
            too narrow for the row scrolls it sideways, it never squeezes a label. */}
        <nav className="flex items-center gap-0.5 px-2 py-1 border-b border-[rgb(var(--border))] flex-shrink-0 overflow-x-auto">
          {tabs.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-2 h-6 text-[10px] uppercase tracking-wider rounded transition-colors whitespace-nowrap flex-shrink-0 ${
                tab === t
                  ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg))]'
                  : 'text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/50'
              }`}
            >
              {t === 'mcp' ? 'Claude & Codex' : t}
            </button>
          ))}
        </nav>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
          {!loaded ? (
            <div className="text-xs text-[rgb(var(--fg-faint))] text-center py-6">Loading…</div>
          ) : tab === 'general' ? (
            <section className="space-y-3">
              <Field
                label="Scan root directory"
                hint="Where '+ Add project' and the first-run wizard look for git repos when scanning. Leave blank for the platform default."
              >
                <div className="flex gap-1.5">
                  <input
                    value={scanRootInput}
                    onChange={(e) => setScanRootInput(e.target.value)}
                    onBlur={commitScanRoot}
                    placeholder="Platform default"
                    // Stable hook for the e2e suite: it used to find this input
                    // by its placeholder, which broke the moment the placeholder
                    // stopped saying "~/Work".
                    data-test="scan-root-input"
                    className="flex-1 min-w-0 bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50"
                  />
                  <button
                    onClick={pickScanRoot}
                    title="Browse for a folder"
                    className="flex-shrink-0 px-2 py-1.5 rounded border border-[rgb(var(--border-strong))] text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
                  >
                    Browse…
                  </button>
                </div>
                <span className="settings-hint mt-1 block font-mono">
                  Current: {scanRoot}
                </span>
              </Field>
              <Field
                label="Archived projects"
                hint="Restore archived projects to the sidebar, or send them to the Trash."
              >
                <button
                  onClick={() => setArchivedOpen(true)}
                  className="text-[11px] px-3 py-1.5 rounded border border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
                >
                  Show archived…
                </button>
              </Field>
              <Field
                label="Trash"
                hint="Deleted projects land here. Restore them to the sidebar, or delete them permanently."
              >
                <button
                  onClick={() => setTrashOpen(true)}
                  className="text-[11px] px-3 py-1.5 rounded border border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
                >
                  Show trash…
                </button>
              </Field>
            </section>
          ) : tab === 'appearance' ? (
            <AppearanceTab
              themeMode={themeMode}
              themeApplied={themeApplied}
              setThemeMode={setThemeMode}
            />
          ) : tab === 'workspace' ? (
            <WorkspaceTab />
          ) : tab === 'storage' ? (
            <><StorageSettings /><TranscriptArchiveSettings /></>
          ) : tab === 'reports' ? (
            <ReportsSettings />
          ) : tab === 'notifications' ? (
            <NotificationsTab
              prefs={notificationPrefs}
              onChange={patchNotificationPrefs}
            />
          ) : tab === 'license' ? (
            <LicenseTab />
          ) : tab === 'accounts' ? (
            <AccountsSettings onLeave={onClose} focusPlanUsage={accountsFocus === 'plan-usage'} />
          ) : tab === 'railway' ? (
            <section className="space-y-3">
              <Field
                label="API token"
                hint="Encrypted via Electron safeStorage (Keychain on macOS). Used to query deploy status + logs. Generate at railway.app/account/tokens."
              >
                {hasRailwayToken ? (
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[rgb(var(--ok))]">● Configured</span>
                    <button
                      onClick={clearRailwayToken}
                      className="text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--err))] transition-colors"
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={railwayTokenInput}
                      onChange={(e) => setRailwayTokenInput(e.target.value)}
                      placeholder="rw_…"
                      className="flex-1 bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50"
                    />
                    <button
                      onClick={commitRailwayToken}
                      disabled={!railwayTokenInput.trim()}
                      className="text-[10px] px-2 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40"
                    >
                      Save
                    </button>
                  </div>
                )}
              </Field>

              <Field
                label="Webhook secret"
                hint="HMAC secret Railway uses to sign webhook payloads. Required only if you've set up webhook delivery."
              >
                {hasRailwayWebhook ? (
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[rgb(var(--ok))]">● Configured</span>
                    <button
                      onClick={clearRailwayWebhook}
                      className="text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--err))] transition-colors"
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={railwayWebhookInput}
                      onChange={(e) => setRailwayWebhookInput(e.target.value)}
                      placeholder="webhook-secret"
                      className="flex-1 bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50"
                    />
                    <button
                      onClick={commitRailwayWebhook}
                      disabled={!railwayWebhookInput.trim()}
                      className="text-[10px] px-2 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40"
                    >
                      Save
                    </button>
                  </div>
                )}
              </Field>
            </section>
          ) : (
            <section className="space-y-3">
              {/* F1: every change to the user's Claude/Codex settings goes
                  through this consent panel, and it holds the undo. */}
              <div className="rounded border border-[rgb(var(--border))] p-3 bg-[rgb(var(--bg))]/30">
                <GlobalConfigConsent compact />
              </div>

              {/* The founder's repair buttons (r2 N4): unchanged in founder builds,
                  absent in the public one, where the panel above is the only way in. */}
              {FEATURES.founderTools && <div className="rounded border border-[rgb(var(--border))] p-3 space-y-2 bg-[rgb(var(--bg))]/30">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
                      Auto-install
                    </div>
                    <div className="text-[10px] text-[rgb(var(--fg-muted))] mt-0.5">
                      MCP: {installStatus?.mcp ?? '…'} · Hooks: {installStatus?.hooks ?? '…'}
                    </div>
                  </div>
                  {secondaryReason ? null : <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => doInstall(false)}
                      disabled={installing}
                      className="text-[10px] px-2 py-1 rounded border border-[rgb(var(--border-strong))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors disabled:opacity-40"
                      title="Add the workspace MCP entry to ~/.claude.json (no hooks)."
                    >
                      Install MCP only
                    </button>
                    <button
                      onClick={() => doInstall(true)}
                      disabled={installing}
                      className="text-[10px] px-2 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40"
                      title="Add the MCP entry + the Notification/Stop hooks so every Claude session pings the workspace toast."
                    >
                      {installing ? 'Installing…' : 'Install MCP + hooks'}
                    </button>
                  </div>}
                </div>
                {secondaryReason && <p className="instance-secondary-note text-[10px] text-[rgb(var(--fg-muted))]">{secondaryReason}</p>}
                {installResult && (
                  <div className="text-[10px] text-[rgb(var(--fg-muted))] font-mono">
                    {installResult}
                  </div>
                )}
                <div className="settings-hint">
                  Both files get a <code className="font-mono">.bak</code> backup before any change. Re-run any time —
                  it's idempotent.
                </div>
              </div>

              }

              {/* Codex integration — same self-install treatment, targeting
                  ~/.codex/config.toml. Greyed to a hint when the Codex CLI
                  isn't installed on this machine. */}
              <div className="rounded border border-[rgb(var(--border))] p-3 space-y-2 bg-[rgb(var(--bg))]/30">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
                      Codex integration
                    </div>
                    <div className="text-[10px] text-[rgb(var(--fg-muted))] mt-0.5">
                      {codexStatus === null
                        ? '…'
                        : !codexStatus.codexPresent
                          ? 'Codex CLI not installed'
                          : `MCP: ${codexStatus.mcp} · Notify: ${codexStatus.notify}`}
                    </div>
                  </div>
                  {secondaryReason || !FEATURES.founderTools ? null : <button
                    onClick={doCodexInstall}
                    disabled={codexInstalling || !codexStatus?.codexPresent}
                    className="text-[10px] px-2 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40"
                    title={
                      codexStatus?.codexPresent
                        ? 'Add the workspace MCP entry + turn-complete notify shim to ~/.codex/config.toml.'
                        : 'Install the OpenAI Codex CLI first — nothing to wire up without it.'
                    }
                  >
                    {codexInstalling ? 'Installing…' : 'Install into Codex'}
                  </button>}
                </div>
                {secondaryReason && <p className="instance-secondary-note text-[10px] text-[rgb(var(--fg-muted))]">{secondaryReason}</p>}
                <div className="space-y-2 border-t border-[rgb(var(--border))] pt-2">
                  <p className="text-xs font-medium">Default Claude model by role</p>
                  {MODEL_ROLES.map(role => <label key={role} className="flex items-center gap-3 text-xs"><span className="w-16 capitalize">{role}</span><input aria-label={`${role} default model`} className="min-w-0 p-1 rounded bg-[rgb(var(--bg))] border border-[rgb(var(--border))]" value={roleModels[role]} placeholder="CLI default" onChange={e => setRoleModels(v => ({ ...v, [role]: e.target.value }))} onBlur={async () => {
                    try { await window.workspace.settings.setRoleModel(role, roleModels[role].trim()) }
                    catch (err) { setCodexResult(`Could not save model: ${String(err)}`) }
                  }} /></label>)}
                  <p className="text-xs font-medium">New agent approval policy</p>
                  {(['claude', 'codex'] as const).map(agent => <label key={agent} className="flex items-center gap-3 text-xs"><span className="w-12 capitalize">{agent}</span><select aria-label={`${agent} approval policy`} className="min-w-0 p-1 rounded bg-[rgb(var(--bg))] border border-[rgb(var(--border))]" value={agentApprovals[agent]} onChange={async e => {
                    const mode = e.target.value as ApprovalMode
                    try { await window.workspace.settings.setAgentApproval(agent, mode); setAgentApprovals(v => ({ ...v, [agent]: mode })) }
                    catch (err) { setCodexResult(`Could not save approval policy: ${String(err)}`) }
                  }}><option value="auto">Automatic review</option><option value="never">Never ask — deny unapproved actions</option><option value="manual">Use CLI settings</option></select></label>)}
                  <p className="text-[10px] text-[rgb(var(--fg-muted))]">{SETTINGS_COPY.approvalAppliesTo(FEATURES.agentGraphs)} Automatic review uses each CLI’s checks. Never ask may block work instead of prompting; Codex keeps workspace-write sandboxing. Custom launch commands and existing sessions retain their policies. Claude auto mode requires account support.</p>
                  <p className="text-xs font-medium">Approvals helper</p>
                  <label className="flex items-center gap-3 text-xs"><span className="w-12">Model</span><select aria-label="Approvals helper model" className="min-w-0 p-1 rounded bg-[rgb(var(--bg))] border border-[rgb(var(--border))]" value={helperModel} onChange={async e => {
                    const model = e.target.value as HelperModel
                    try { const saved = await window.workspace.settings.setApprovalHelperModel(model); setHelperModel(saved.model) }
                    catch (err) { setCodexResult(`Could not save the approvals helper model: ${String(err)}`) }
                  }}><option value="sonnet">Sonnet (default)</option><option value="opus">Opus</option></select></label>
                  <p className="text-[10px] text-[rgb(var(--fg-muted))]">The helper settles routine approvals for Fable and Codex panes; real decisions still reach their lead. Applies to helpers started from now on; a project can override it in Project settings. If Sonnet cannot run, Workspace starts the helper on Opus once and tells you.</p>
                </div>
                {codexResult && (
                  <div className="text-[10px] text-[rgb(var(--fg-muted))] font-mono">
                    {codexResult}
                  </div>
                )}
                {FEATURES.founderTools && <div className="settings-hint">
                  Writes <code className="font-mono">~/.codex/config.toml</code> (with a{' '}
                  <code className="font-mono">.bak</code>) so Codex sessions get the same{' '}
                  <code className="font-mono">workspace.*</code> tools as Claude.
                </div>}
              </div>

              <p className="text-[11px] text-[rgb(var(--fg-muted))] leading-relaxed" data-test="settings-manual-intro">
                {FEATURES.founderTools ? <>Manual install (if you'd rather hand-edit
                <code className="font-mono"> ~/.claude.json</code>): paste the snippet below into the
                <code className="font-mono"> mcpServers</code> section.</>
                  : <>{SETTINGS_COPY.manualIntro[0]}<code className="font-mono">~/.claude.json</code>{SETTINGS_COPY.manualIntro[1]}<code className="font-mono">mcpServers</code>{SETTINGS_COPY.manualIntro[2]}</>}
              </p>
              <pre className="bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded p-2.5 text-[10px] font-mono text-[rgb(var(--fg-muted))] overflow-x-auto whitespace-pre max-h-[200px]">
                {mcpSnippet || '(loading paths…)'}
              </pre>
              <div className="flex items-center justify-between gap-2">
                <span className="settings-hint">
                  {FEATURES.founderTools ? <>Uses Electron's bundled node — works locally; switch to a system node path if you
                  want this to survive workspace upgrades.</> : SETTINGS_COPY.manualNote}
                </span>
                <button
                  onClick={copyMcpSnippet}
                  disabled={!mcpSnippet}
                  className={`flex-shrink-0 text-[10px] px-2 py-1 rounded border transition-colors disabled:opacity-40 ${
                    copyState === 'copied'
                      ? 'border-[rgb(var(--ok))]/40 text-[rgb(var(--ok))]'
                      : 'border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10'
                  }`}
                >
                  {copyState === 'copied' ? '✓ Copied' : 'Copy snippet'}
                </button>
              </div>
              {mcpPaths && (
                <details className="text-[10px] text-[rgb(var(--fg-faint))]">
                  <summary className="cursor-pointer hover:text-[rgb(var(--fg-muted))]">
                    Paths
                  </summary>
                  <dl className="mt-1.5 space-y-1 font-mono">
                    <div>
                      <dt className="inline opacity-70">app:</dt>{' '}
                      <dd className="inline">{mcpPaths.appPath}</dd>
                    </div>
                    <div>
                      <dt className="inline opacity-70">mcp entry:</dt>{' '}
                      <dd className="inline">{mcpPaths.mcpEntry}</dd>
                    </div>
                    <div>
                      <dt className="inline opacity-70">dev entry:</dt>{' '}
                      <dd className="inline">{mcpPaths.mcpEntryDev}</dd>
                    </div>
                    <div>
                      <dt className="inline opacity-70">node:</dt>{' '}
                      <dd className="inline">{mcpPaths.nodeExecutable}</dd>
                    </div>
                  </dl>
                </details>
              )}
            </section>
          )}
        </div>
      </div>
      {archivedOpen && (
        <ArchivedProjectsOverlay onClose={() => setArchivedOpen(false)} />
      )}
      {trashOpen && <TrashOverlay onClose={() => setTrashOpen(false)} />}
    </div>
  )
}

function AppearanceTab({
  themeMode,
  themeApplied,
  setThemeMode,
}: {
  themeMode: ThemeMode
  themeApplied: 'light' | 'dark'
  setThemeMode: (m: ThemeMode) => void
}) {
  const [prefs, setPrefs] = useTerminalPrefs()
  return (
    <section className="space-y-4">
      <Field
        label="Theme"
        hint="Warm-dark by default. Auto follows your OS preference. Running Claude panes keep their startup theme — switch prompts a restart to re-spawn them."
      >
        <div className="grid grid-cols-3 gap-1">
          {(['auto', 'light', 'dark'] as ThemeMode[]).map((m) => {
            const active = themeMode === m
            return (
              <button
                key={m}
                onClick={() => setThemeMode(m)}
                className={`px-3 py-1.5 text-[11px] rounded border transition-colors ${
                  active
                    ? 'border-[rgb(var(--accent))]/60 bg-[rgb(var(--accent))]/10 text-[rgb(var(--accent))]'
                    : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
                }`}
              >
                {m === 'auto' ? 'Auto' : m === 'light' ? 'Light' : 'Dark'}
              </button>
            )
          })}
        </div>
        <span className="settings-hint mt-1 block">
          Currently rendering: <span className="font-mono">{themeApplied}</span>
        </span>
      </Field>

      <Field label="Terminal font" hint="Applies to every xterm pane live. Nerd Fonts give Powerlevel10k / Starship prompts their glyphs.">
        <select
          value={prefs.fontFamily}
          onChange={(e) => setPrefs({ fontFamily: e.target.value })}
          className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] focus:outline-none focus:border-[rgb(var(--accent))]/50"
        >
          {FONT_PRESETS.map((p) => (
            <option key={p.label} value={p.family}>
              {p.label}
            </option>
          ))}
          {/* Allow custom — selected by typing in below. */}
          {!FONT_PRESETS.some((p) => p.family === prefs.fontFamily) && (
            <option value={prefs.fontFamily}>Custom</option>
          )}
        </select>
        <input
          type="text"
          value={prefs.fontFamily}
          onChange={(e) => setPrefs({ fontFamily: e.target.value })}
          placeholder='Custom CSS font stack — e.g. "Operator Mono", Menlo, monospace'
          className="mt-2 w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-[11px] text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50"
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Font size" hint="9 – 24 px">
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={9}
              max={24}
              step={1}
              value={prefs.fontSize}
              onChange={(e) => setPrefs({ fontSize: Number(e.target.value) })}
              className="settings-range flex-1"
            />
            <span className="text-xs text-[rgb(var(--fg))] tabular-nums w-8 text-right">
              {prefs.fontSize}
            </span>
          </div>
        </Field>
        <Field label="Line height" hint="Tighter = denser scrollback">
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={1.0}
              max={2.0}
              step={0.05}
              value={prefs.lineHeight}
              onChange={(e) => setPrefs({ lineHeight: Number(e.target.value) })}
              className="settings-range flex-1"
            />
            <span className="text-xs text-[rgb(var(--fg))] tabular-nums w-10 text-right">
              {prefs.lineHeight.toFixed(2)}
            </span>
          </div>
        </Field>
      </div>
    </section>
  )
}

/**
 * Settings that were real but had no UI: you could only reach them by editing
 * settings.json by hand. The memory budget in particular is the knob that
 * matters most on a machine running ~35 agents.
 */
function WorkspaceTab() {
  const [rows, setRows] = useState(RECENT_DEFAULT_ROWS)
  const [perf, setPerf] = useState({
    heavyMemoryFloorPercent: HEAVY_MEMORY_FLOOR_DEFAULT,
    liveAgentBudget: 8,
    idleSuspendMinutes: 30,
    scrollbackMB: SCROLLBACK_MB_DEFAULT,
  })
  // Restart-resume (D38, D44): what happens to cut-off turns after a restart.
  const [restore, setRestore] = useState<{ autoContinueInterrupted: boolean; autoResumeScheduledGraphNodes: boolean; keepAwakeOnPower: boolean }>({ autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true, keepAwakeOnPower: true })
  const [idleRedeliver, setIdleRedeliver] = useState(5)
  // 319: when an idle agent sleeps, when an asleep one is archived, and whether the map draws sleepers (off by default).
  const [archive, setArchive] = useState({ archiveIdleMinutes: 45, archiveTierHours: 7 * 24 })
  const asleepOnMap = useAsleepPrefs((s) => s.onMap)
  // 385: how much the Home map moves (full / subtle / off; subtle by default).
  const mapMotion = useMapMotion((s) => s.motion)
  const wireCorners = useMapMotion((s) => s.corners)
  // How many panes hold a journal RIGHT NOW, so the memory cost below is this
  // workspace's number rather than a generic one. Every non-view leaf has one.
  const paneCount = useTerminalStore((st) =>
    Object.values(st.tabs).reduce(
      (n, t) => n + leaves(t.tree).filter((l) => l.paneKind !== 'view').length,
      0,
    ),
  )
  // Auto-reveal, one flag per list. They default apart because the lists cost
  // different things — see UI_DEFAULTS in main/services/settings.
  const [reveal, setReveal] = useState({ projects: false, recent: true })
  const [recentSort, setRecentSort] = useState<RecentSortMode>(RECENT_SORT_DEFAULT)
  // Read through the same hook the strip uses, so this control and the strip
  // are looking at one value rather than two copies that can drift.
  const autoCollapse = useSidebarAccordion((s) => s.on)
  const groupsInStrip = useShowGroupsInTabStrip()

  useEffect(() => {
    void window.workspace.settings
      .get()
      .then((s) => {
        if (typeof s?.ui?.recentVisibleRows === 'number') setRows(s.ui.recentVisibleRows)
        if (isRecentSortMode(s?.ui?.recentSort)) setRecentSort(s.ui.recentSort)
        if (s?.ui) {
          useSidebarAccordion.getState().setOn(s.ui.sidebarAutoCollapse === true)
          setReveal({
            projects: s.ui.revealActiveInProjects ?? true,
            recent: s.ui.revealActiveInRecent ?? true,
          })
        }
        if (s?.performance) setPerf({ ...s.performance, heavyMemoryFloorPercent: normalizeHeavyMemoryFloor(s.performance.heavyMemoryFloorPercent) })
        if (s?.restore) setRestore((r) => ({ ...r, ...s.restore }))
        if (s?.archive) setArchive({ archiveIdleMinutes: s.archive.archiveIdleMinutes, archiveTierHours: s.archive.archiveTierHours })
        if (typeof s?.general?.agentInbox?.idleRedeliverMin === 'number') setIdleRedeliver(s.general.agentInbox.idleRedeliverMin)
      })
      .catch(() => undefined)
    // Keep in step with the sidebar's drag handle — one value, two controls.
    const onChanged = (e: Event) => {
      const n = (e as CustomEvent<{ rows: number }>).detail?.rows
      if (typeof n === 'number') setRows(n)
    }
    window.addEventListener(RECENT_ROWS_EVENT, onChanged)
    return () => window.removeEventListener(RECENT_ROWS_EVENT, onChanged)
  }, [])

  return (
    <section className="space-y-4">
      <Field
        label="Recent agents shown"
        hint={`How many rows the sidebar's Recent list shows before scrolling (${RECENT_MIN_ROWS}-${RECENT_MAX_ROWS}). Dragging the divider under the list sets the same value, over the same range. Collapse the section entirely from its header.`}
      >
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={RECENT_MIN_ROWS}
            max={RECENT_MAX_ROWS}
            value={rows}
            onChange={(e) => {
              // Clamp in the UI as well as in setUiPrefs: a number input still
              // accepts typed values outside min/max.
              const next = setRecentVisibleRows(Number(e.target.value))
              setRows(next)
            }}
            className="w-20 px-2 py-1 text-[11px] rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]"
          />
          <span className="text-[10px] text-[rgb(var(--fg-faint))]">rows</span>
        </div>
      </Field>

      <Field
        label="Scrollback per pane"
        hint={
          `How much history each pane keeps, in MB (${SCROLLBACK_MB_MIN}-${SCROLLBACK_MB_MAX}). This is the ceiling on how far back you can ever scroll — ` +
          `anything trimmed off the top is gone. Raising it takes effect for new output straight away; lowering it stops journals growing but never deletes ` +
          `history you already have (the smaller size applies on the next restart).`
        }
      >
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={SCROLLBACK_MB_MIN}
            max={SCROLLBACK_MB_MAX}
            value={perf.scrollbackMB}
            onChange={(e) => {
              const v = Math.max(
                SCROLLBACK_MB_MIN,
                Math.min(SCROLLBACK_MB_MAX, Math.round(Number(e.target.value) || 0)),
              )
              setPerf((p) => ({ ...p, scrollbackMB: v }))
              void window.workspace.settings.setPerformance?.({ scrollbackMB: v })
            }}
            className="w-20 px-2 py-1 text-[11px] rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]"
          />
          <span className="text-[10px] text-[rgb(var(--fg-faint))]">MB per pane</span>
        </div>
        {/* THE COST, spelled out. The journal is held per pane in the main
            process, so the bill is panes x this number — invisible from the
            label, and at ~35 panes a naked number invites setting 512 and then
            wondering why the app is heavy. */}
        <div className="mt-1 text-[10px] text-[rgb(var(--fg-muted))]">
          ≈ {formatMB(perf.scrollbackMB * Math.max(paneCount, 1))} across your{' '}
          {paneCount === 1 ? '1 open pane' : `${paneCount} open panes`}, if every one fills up.
          {' '}A pane that has produced 1 MB holds 1 MB.
        </div>
      </Field>

      <Field
        label="Recent sort order"
        hint="How the Recent list is ordered. Also on the right-click menu of the RECENT header. Whichever you pick, the same panes are listed — only the order changes."
      >
        <div className="grid grid-cols-1 gap-1">
          {(['stable', 'interaction', 'activity'] as const).map((m) => {
            const active = recentSort === m
            return (
              <button
                key={m}
                onClick={() => {
                  setRecentSort(m)
                  void window.workspace.settings.setUi?.({ recentSort: m })
                }}
                className={`settings-choice px-2 py-1 rounded text-left transition-colors ${
                  active
                    ? 'bg-[rgb(var(--accent))]/12 text-[rgb(var(--fg))]'
                    : 'text-[rgb(var(--fg-muted))] hover:bg-[rgb(var(--bg-elev))]'
                }`}
              >
                {/* 288 (286 #36): dot and label share the first grid row, centred on it; the hint is row 2. */}
                <span
                  aria-hidden
                  className={`settings-choice-dot rounded-full border ${
                    active
                      ? 'bg-[rgb(var(--accent))] border-[rgb(var(--accent))]'
                      : 'border-[rgb(var(--border-strong))]'
                  }`}
                />
                <span className="settings-choice-label">{RECENT_SORT_LABELS[m]}</span>
                <span className="settings-choice-hint">{RECENT_SORT_HINTS[m]}</span>
              </button>
            )
          })}
        </div>
      </Field>

      <Field
        label="Auto-collapse the sidebar tree"
        hint="Accordion: expanding a project or group collapses the one open beside it, and switching projects collapses the old one. Off by default."
      >
        <Toggle
          checked={autoCollapse}
          onChange={(v) => {
            useSidebarAccordion.getState().setOn(v)
            void window.workspace.settings.setUi?.({ sidebarAutoCollapse: v })
          }}
          label={autoCollapse ? 'On' : 'Off'}
        />
      </Field>

      <Field
        label="Reveal the active tab in Projects"
        hint="Scroll the project tree to the tab you switch to. Off by default: the tree is something you arrange, and it would scroll on every switch — including ones an agent causes. It never expands or collapses anything, so a tab inside a project you collapsed stays hidden."
      >
        <Toggle
          checked={reveal.projects}
          onChange={(v) => {
            setReveal((r) => ({ ...r, projects: v }))
            void window.workspace.settings.setUi?.({ revealActiveInProjects: v })
          }}
          label={reveal.projects ? 'On' : 'Off'}
        />
      </Field>

      <Field
        label="Reveal the active tab in Recent"
        hint="Scroll the Recent list to the tab you switch to. On by default: it is a short flat list whose job is telling you where you are, so a row or two of scroll costs nothing you arranged. Your own scrolling always wins."
      >
        <Toggle
          checked={reveal.recent}
          onChange={(v) => {
            setReveal((r) => ({ ...r, recent: v }))
            void window.workspace.settings.setUi?.({ revealActiveInRecent: v })
          }}
          label={reveal.recent ? 'On' : 'Off'}
        />
      </Field>

      <Field
        label="Show tab groups in the tab strip"
        hint="Draw each group in the tab strip as a box you can fold, the way the sidebar draws it. Off by default: the headers take horizontal room the tabs would otherwise have, which is scarcer up top than down the side. Groups always show in the sidebar either way, and folding one surface leaves the other alone."
      >
        <Toggle
          checked={groupsInStrip}
          onChange={setShowGroupsInTabStrip}
          label={groupsInStrip ? 'On' : 'Off'}
        />
      </Field>

      <HeavyMemorySettings value={perf.heavyMemoryFloorPercent} onSave={async value => {
        await window.workspace.settings.setPerformance({ heavyMemoryFloorPercent: value })
        setPerf(p => ({ ...p, heavyMemoryFloorPercent: value }))
      }} />

      <Field
        label="Live agent budget"
        hint="Max agent processes kept resident. Beyond this the least-recently-used IDLE agent is suspended to its journal. Each live claude costs ~150-400 MB, so this is what keeps a big workspace off swap. 0 disables the budget."
      >
        <input
          type="number"
          min={0}
          max={64}
          value={perf.liveAgentBudget}
          onChange={(e) => {
            const v = Math.max(0, Math.min(64, Math.round(Number(e.target.value) || 0)))
            setPerf((p) => ({ ...p, liveAgentBudget: v }))
            void window.workspace.settings.setPerformance?.({ liveAgentBudget: v })
          }}
          className="w-20 px-2 py-1 text-[11px] rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]"
        />
      </Field>

      <Field
        label="Suspend idle agents after"
        hint="Suspend an idle agent after this many minutes even when under budget. 0 disables idle reclaim."
      >
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={0}
            max={480}
            value={perf.idleSuspendMinutes}
            onChange={(e) => {
              const v = Math.max(0, Math.min(480, Math.round(Number(e.target.value) || 0)))
              setPerf((p) => ({ ...p, idleSuspendMinutes: v }))
              void window.workspace.settings.setPerformance?.({ idleSuspendMinutes: v })
            }}
            className="w-20 px-2 py-1 text-[11px] rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]"
          />
          <span className="text-[10px] text-[rgb(var(--fg-faint))]">minutes</span>
        </div>
      </Field>

      <Field
        label="Show asleep agents on the map"
        hint={`Off: an asleep agent leaves the map for its project's moon chip, and nothing on the map moves when it does. Double-clicking it in that list, picking it in ${kbd('⌘K')} or messaging it wakes it in its place; a single click there previews it and Find on map shows it, without waking it. A group's own Show on map overrides this. Leads, agents that need you and agents with open work are always on the map.`}
      >
        <Toggle checked={asleepOnMap} onChange={(v) => useAsleepPrefs.getState().setOnMap(v)} label={asleepOnMap ? 'On' : 'Off'} />
      </Field>

      <Field
        label="Map motion"
        hint="Full: a hand-off sends a pulse with a short tail down its wire and a ripple where it lands, and working cards keep pulsing. Subtle: one pulse per hand-off; a card pulses when it starts working, then rests. Off: nothing on the map moves; a hand-off lights its wire for a moment. Your system's Reduce motion setting always applies."
      >
        <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Map motion">
          {MAP_MOTIONS.map((m) => {
            const active = mapMotion === m
            return (
              <button
                key={m}
                role="radio"
                aria-checked={active}
                onClick={() => useMapMotion.getState().setMotion(m)}
                className={`px-3 py-1.5 text-[11px] rounded border transition-colors capitalize ${
                  active
                    ? 'border-[rgb(var(--accent))]/60 bg-[rgb(var(--accent))]/10 text-[rgb(var(--accent))]'
                    : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
                }`}
              >
                {m}
              </button>
            )
          })}
        </div>
      </Field>

      <Field
        label="Wire style"
        hint="Rounded: thin wires that bend round the cards. Straight: wires turn in a tight bend. Curved: free curves between cards, as in the teaser; a curve passes behind any card in its way."
      >
        <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Wire style">
          {WIRE_CORNERS.map((c) => {
            const active = wireCorners === c
            return (
              <button
                key={c}
                role="radio"
                aria-checked={active}
                onClick={() => useMapMotion.getState().setCorners(c)}
                className={`px-3 py-1.5 text-[11px] rounded border transition-colors capitalize ${
                  active
                    ? 'border-[rgb(var(--accent))]/60 bg-[rgb(var(--accent))]/10 text-[rgb(var(--accent))]'
                    : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
                }`}
              >
                {c}
              </button>
            )
          })}
        </div>
      </Field>

      <Field
        label="Put idle agents to sleep after"
        hint="An agent nobody is using sleeps after this many minutes idle: its process stops and its conversation is saved, so it wakes where it left off. Anything working, waiting on you or holding open work never sleeps."
      >
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={5}
            max={10080}
            value={archive.archiveIdleMinutes}
            onChange={(e) => {
              const v = Math.max(5, Math.min(10080, Math.round(Number(e.target.value) || 0)))
              setArchive((a) => ({ ...a, archiveIdleMinutes: v }))
              void window.workspace.settings.setArchive?.({ archiveIdleMinutes: v })
            }}
            className="w-20 px-2 py-1 text-[11px] rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]"
          />
          <span className="text-[10px] text-[rgb(var(--fg-faint))]">minutes</span>
        </div>
      </Field>

      <Field
        label="Archive asleep agents after"
        hint={`An agent asleep this long with nothing open moves out of the sidebar's list into its project's Archived section. It resumes when you open it, pick it in ${kbd('⌘K')} or message it. Leads and anything still owed work are never archived.`}
      >
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={720}
            value={archive.archiveTierHours}
            onChange={(e) => {
              const v = Math.max(1, Math.min(720, Math.round(Number(e.target.value) || 0)))
              setArchive((a) => ({ ...a, archiveTierHours: v }))
              void window.workspace.settings.setArchive?.({ archiveTierHours: v })
            }}
            className="w-20 px-2 py-1 text-[11px] rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]"
          />
          <span className="text-[10px] text-[rgb(var(--fg-faint))]">hours</span>
        </div>
      </Field>


      <Field
        label="Deliver a waiting message after"
        hint={'An agent\'s message for a pane you have used waits behind its "message waiting" chip. Once you have left that pane alone for this many minutes (no key press, pointer or agent output) it is typed for the agent — the chip counts down, and Keep parked stops it. A pane with a draft in its composer never delivers on its own. 0 turns the countdown off.'}
      >
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={0}
            max={1440}
            value={idleRedeliver}
            onChange={(e) => {
              const v = Math.max(0, Math.min(1440, Math.round(Number(e.target.value) || 0)))
              setIdleRedeliver(v)
              void window.workspace.settings.setIdleRedeliver?.(v)
            }}
            className="w-20 px-2 py-1 text-[11px] rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]"
          />
          <span className="text-[10px] text-[rgb(var(--fg-faint))]">minutes</span>
        </div>
      </Field>

      <Field
        label="Auto-continue interrupted agents"
        hint={`After a restart, every agent and graph step whose turn the restart cut off is asked to pick up where it left off — four at a time, a few seconds apart, waking archived or suspended panes to do it. On by default. A pane you left a draft in is never typed over: the message waits behind the pane\'s chip until you send or clear your draft. Anything that cannot be continued ${FEATURES.hostHealth ? 'is listed in Workspace Health' : 'stays marked Interrupted, with its Continue button'}. Off: cut-off agents are marked Interrupted with a Continue button, and nothing continues without you.`}
      >
        <Toggle
          checked={restore.autoContinueInterrupted}
          onChange={(v) => {
            setRestore((r) => ({ ...r, autoContinueInterrupted: v }))
            void window.workspace.settings.setRestore?.({ autoContinueInterrupted: v })
          }}
          label={restore.autoContinueInterrupted ? 'On' : 'Off'}
        />
      </Field>

      <Field
        label="Resume scheduled graph runs after a restart"
        hint="A run started by a schedule has nobody watching it. On by default: its cut-off steps get their resume message once the workspace is back. Runs you or an agent started wait for Continue."
      >
        <Toggle
          checked={restore.autoResumeScheduledGraphNodes}
          onChange={(v) => {
            setRestore((r) => ({ ...r, autoResumeScheduledGraphNodes: v }))
            void window.workspace.settings.setRestore?.({ autoResumeScheduledGraphNodes: v })
          }}
          label={restore.autoResumeScheduledGraphNodes ? 'On' : 'Off'}
        />
      </Field>

      <Field
        label="Keep this Mac awake while agents are working"
        // 428c: the 10 % is KEEP_AWAKE_BATTERY_FLOOR (main/services/keep-awake.ts).
        hint="The Mac does not go to sleep by itself while an agent is working, waiting on another agent or watching a task, on power and on battery down to 10 %. The display still sleeps, and closing the lid still sleeps the Mac. If it sleeps, you are told afterwards how long agents were paused."
      >
        <Toggle
          checked={restore.keepAwakeOnPower}
          onChange={(v) => {
            setRestore((r) => ({ ...r, keepAwakeOnPower: v }))
            void window.workspace.settings.setRestore?.({ keepAwakeOnPower: v })
          }}
          label={restore.keepAwakeOnPower ? 'On' : 'Off'}
        />
      </Field>
    </section>
  )
}

function NotificationsTab({
  prefs,
  onChange,
}: {
  prefs: { nativeEnabled: boolean; minSeverity: 'info' | 'warn' | 'error'; muteAll: boolean }
  onChange: (
    patch: Partial<{ nativeEnabled: boolean; minSeverity: 'info' | 'warn' | 'error'; muteAll: boolean }>,
  ) => void | Promise<void>
}) {
  return (
    <section className="space-y-4">
      <Field
        label="Mute all"
        hint="Drops every toast (in-app and native). For demo recording or pairing without distractions."
      >
        <Toggle
          checked={prefs.muteAll}
          onChange={(v) => onChange({ muteAll: v })}
          label={prefs.muteAll ? 'Muted' : 'Unmuted'}
        />
      </Field>

      <Field
        label={SETTINGS_COPY.nativeLabel}
        hint={SETTINGS_COPY.nativeHint}
      >
        <Toggle
          checked={prefs.nativeEnabled && !prefs.muteAll}
          disabled={prefs.muteAll}
          onChange={(v) => onChange({ nativeEnabled: v })}
          label={prefs.nativeEnabled ? 'Enabled' : 'Off'}
        />
      </Field>

      <Field
        label="Minimum severity"
        hint="Drop toasts below this level. Set to 'warn' to suppress success / progress toasts, 'error' to only get real failures."
      >
        <div className="grid grid-cols-3 gap-1">
          {(['info', 'warn', 'error'] as const).map((s) => {
            const active = prefs.minSeverity === s
            return (
              <button
                key={s}
                onClick={() => onChange({ minSeverity: s })}
                disabled={prefs.muteAll}
                className={`px-3 py-1.5 text-[11px] rounded border transition-colors capitalize ${
                  active
                    ? 'border-[rgb(var(--accent))]/60 bg-[rgb(var(--accent))]/10 text-[rgb(var(--accent))]'
                    : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
                } disabled:opacity-40 disabled:cursor-not-allowed`}
              >
                {s}
              </button>
            )
          })}
        </div>
      </Field>

      <Field label="Test" hint="Fires a sticky toast right now so you can verify both the in-app and native paths.">
        <button
          onClick={() => void window.workspace.settings.testNotification()}
          className="text-[11px] px-3 py-1.5 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
        >
          Send test notification
        </button>
      </Field>

      <LearnedNotAskSettings />
    </section>
  )
}

// ── License tab (flag-gated; direct-sale trial + one-time purchase) ──────

function LicenseTab() {
  const [status, setStatus] = useState<LicenseStatus | null>(null)

  useEffect(() => {
    void window.workspace.license.status().then(setStatus).catch(() => setStatus(null))
  }, [])

  return (
    <section className="space-y-3">
      <div className="rounded border border-[rgb(var(--border))] p-3 bg-[rgb(var(--bg))]/30 space-y-1">
        <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
          Status
        </div>
        {status === null ? (
          <div className="text-[10px] text-[rgb(var(--fg-faint))]">…</div>
        ) : status.state === 'licensed' ? (
          <div className="text-[10px] text-[rgb(var(--ok))]">
            ● Licensed to {status.email}
            <span className="text-[rgb(var(--fg-muted))]">
              {' '}· updates {status.updatesLapsed ? 'lapsed' : `included until ${status.updatesUntil?.slice(0, 10)}`}
            </span>
          </div>
        ) : status.state === 'trial' ? (
          <div className="text-[10px] text-[rgb(var(--warn))]">
            ● Trial — {status.trialDaysLeft} day{status.trialDaysLeft === 1 ? '' : 's'} left
            <span className="text-[rgb(var(--fg-muted))]">
              {' '}· everything is unlocked until then
            </span>
          </div>
        ) : (
          <div className="text-[10px] text-[rgb(var(--err))] leading-relaxed">
            ● Trial expired — new agent panes are paused until you activate a license.
            Shells, existing panes, and your Tools shelf keep working.
          </div>
        )}
      </div>

      {status?.state !== 'licensed' && (
        <div className="rounded border border-[rgb(var(--border))] p-3 bg-[rgb(var(--bg))]/30 space-y-2">
          <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
            Activate
          </div>
          {/* Same component the trial-ended screen mounts, so the two surfaces
              cannot drift on what a rejected key means. */}
          <LicenseActivateForm onActivated={setStatus} />
        </div>
      )}

      <p className="settings-hint">
        License validation is fully offline — the key is verified against a public key
        embedded in the app. Nothing phones home.
      </p>
    </section>
  )
}
