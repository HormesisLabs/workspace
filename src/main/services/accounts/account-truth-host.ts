import { readFileSync, statSync } from 'fs'
import { join } from 'path'
import { BrowserWindow } from 'electron'
import { ACCOUNTS_CHANGED_EVENT, DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { tabStore } from '../tab-store'
import { accountStore } from './profiles'
import type { ClaudeProcessEnv, WinClaudeEnvOptions } from './process-env'
import { readLiveClaudeProcessEnvs } from './proc-environ'
import { reconcileAccounts, type AccountTruth, type TruthPane } from './account-truth'
import { ConversationLocator } from './conversation-locator'

/**
 * Wires account-truth to the live app: a reconcile shortly after boot, then
 * once a minute, and right after a move — the observed account is re-pinned
 * into the pane record (with a warning) and cached for the agents API, so the
 * API, chips, ledger and auto-switch all read the same answer.
 */

const logger = getLogger('accounts')
export const TRUTH_BOOT_DELAY_MS = 20_000
export const TRUTH_INTERVAL_MS = 60_000

let cache = new Map<string, AccountTruth>()
let timer: ReturnType<typeof setInterval> | null = null
let bootTimer: ReturnType<typeof setTimeout> | null = null
let inflight: Promise<AccountTruth[]> | null = null

/** Windows (perf plan C15): what the process table needs to name a claude's config dir and pane — every profile's
 *  dir (the default's is the unset `CLAUDE_CONFIG_DIR`), each live Claude pane's PTY pid, and the claudes' own pid
 *  files (`<dir>/sessions/<pid>.json`). */
async function winClaudeEnvOptions(): Promise<WinClaudeEnvOptions> {
  const { ptyManager } = await import('../pty-manager')
  const store = accountStore()
  const dirs = store.snapshot().profiles.map((p) => ({ dir: store.claudeDirFor(p), configDir: p.configDir ?? null }))
  const panePids = new Map<number, string>()
  for (const p of tabStore.listActiveAgentPanes()) {
    const pid = p.kind === 'claude' ? ptyManager.getPid(p.sessionId) : null
    if (pid) panePids.set(pid, p.paneId)
  }
  const readPidFile = (dir: string, pid: number) => { try { return readFileSync(join(dir, 'sessions', `${pid}.json`), 'utf8') } catch { return null } }
  return { dirs, panePids, readPidFile }
}

const readProcesses = async () => readLiveClaudeProcessEnvs(process.platform === 'win32' ? await winClaudeEnvOptions() : null)

/** Test seam: the process reader. */
let processReader: () => Promise<ClaudeProcessEnv[]> = readProcesses
export function __setProcessReaderForTest(reader: (() => Promise<ClaudeProcessEnv[]>) | null): void {
  processReader = reader ?? readProcesses
}
export function __resetAccountTruthForTest(): void { cache = new Map(); locator.forget() }

function truthPanes(): TruthPane[] {
  return tabStore.listActiveAgentPanes()
    .filter((p) => p.kind === 'claude')
    .map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, pinned: p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID, claudeSessionId: p.claudeSessionId ?? null, accountMovedAt: p.accountMovedAt, cwd: p.cwd ?? null }))
}

/** Where each pane's conversation lives, per config dir (perf round 5: cached, see conversation-locator.ts). */
const locator = new ConversationLocator()
const conversationPathIn = (dir: string, pane: Pick<TruthPane, 'claudeSessionId' | 'cwd'>): string | null =>
  locator.pathIn(dir, pane.claudeSessionId, pane.cwd)

function deps() {
  const store = accountStore()
  const dirFor = (id: string) => { const p = store.get(id); return p ? store.claudeDirFor(p) : null }
  return {
    profileForDir: (dir: string | null) => (dir === null ? DEFAULT_CLAUDE_ACCOUNT_ID : store.findByConfigDir(dir)?.id ?? null),
    hasConversation: (dir: string | null, sid: string, cwd?: string | null) => {
      const real = dir ?? dirFor(DEFAULT_CLAUDE_ACCOUNT_ID)
      return !!real && conversationPathIn(real, { claudeSessionId: sid, cwd: cwd ?? null }) !== null
    },
    transcriptDir: (pane: TruthPane) => {
      let best: { dir: string; mtime: number } | null = null
      for (const profile of store.snapshot().profiles) {
        const dir = store.claudeDirFor(profile)
        const path = conversationPathIn(dir, pane)
        if (!path) continue
        try {
          const mtime = statSync(path).mtimeMs
          if (!best || mtime > best.mtime) best = { dir, mtime }
        } catch { /* raced away */ }
      }
      return best?.dir ?? null
    },
  }
}

/**
 * One reconcile over the live Claude panes (or just `paneIds`). Mismatches
 * re-pin the record and warn; every result is cached for the API.
 */
export async function reconcileAccountTruth(paneIds?: string[]): Promise<AccountTruth[]> {
  if (inflight && !paneIds) return inflight
  const run = (async () => {
    const all = truthPanes()
    if (!paneIds) locator.keepOnly(new Set(all.map((p) => p.claudeSessionId).filter((id): id is string => !!id)))
    const panes = all.filter((p) => !paneIds || paneIds.includes(p.paneId))
    if (!panes.length) return []
    const processes = await processReader().catch(() => [] as ClaudeProcessEnv[])
    // A process census crosses awaits. Never commit evidence for a replaced PTY
    // or an account binding that changed while it was being collected.
    const current = new Map(truthPanes().map(p => [p.paneId, p]))
    const unchanged = panes.filter(p => {
      const now = current.get(p.paneId)
      return now?.sessionId === p.sessionId && now.pinned === p.pinned && now.accountMovedAt === p.accountMovedAt
    })
    const truths = reconcileAccounts(unchanged, processes.map((p) => ({ paneId: p.paneId, configDir: p.configDir })), deps())
    let repinned = 0
    for (const t of truths) {
      cache.set(t.paneId, t)
      if (!t.mismatch) continue
      const store = accountStore()
      const label = (id: string) => store.get(id)?.label ?? id
      logger.warn(`account-truth: pane ${t.paneId} is pinned to "${label(t.pinned)}" but its session runs on "${label(t.accountProfileId)}" (${t.evidence}); re-pinning the record`)
      if (tabStore.repinLeafAccount(t.sessionId, t.accountProfileId)) repinned++
    }
    if (repinned) for (const win of BrowserWindow.getAllWindows()) win.webContents.send(ACCOUNTS_CHANGED_EVENT)
    return truths
  })()
  if (!paneIds) { inflight = run.finally(() => { inflight = null }) }
  return run
}

/** A move just relaunched `paneId` on `toId`: the record is right by
 *  construction, so the API says so at once (`pinned`) and a reconcile of
 *  that pane follows to confirm it from the new session's evidence. */
export function noteAccountMove(paneId: string, sessionId: string, toId: string): void {
  cache.set(paneId, { paneId, sessionId, accountProfileId: toId, accountSource: 'pinned', pinned: toId, observed: null, mismatch: false })
  locator.forget()
  void reconcileAccountTruth([paneId]).catch((err) => logger.warn(`account-truth after move failed: ${err}`))
}

/** The cached truth of a pane (null before its first reconcile). */
export function accountTruthOf(paneId: string): AccountTruth | null {
  return cache.get(paneId) ?? null
}

/** For the agents API: effective account and where it came from. */
export function accountFactsOf(paneId: string, pinned: string | null | undefined): { accountProfileId: string; accountSource: 'pinned' | 'observed' } {
  const t = cache.get(paneId)
  return t && t.accountProfileId === (pinned ?? DEFAULT_CLAUDE_ACCOUNT_ID) ? { accountProfileId: t.accountProfileId, accountSource: t.accountSource } : { accountProfileId: pinned ?? DEFAULT_CLAUDE_ACCOUNT_ID, accountSource: 'pinned' }
}

export function startAccountTruth(): void {
  if (timer || bootTimer) return
  bootTimer = setTimeout(() => { bootTimer = null; void reconcileAccountTruth().catch((err) => logger.warn(`account-truth boot reconcile failed: ${err}`)) }, TRUTH_BOOT_DELAY_MS)
  bootTimer.unref?.()
  timer = setInterval(() => { void reconcileAccountTruth().catch((err) => logger.warn(`account-truth reconcile failed: ${err}`)) }, TRUTH_INTERVAL_MS)
  timer.unref?.()
}

export function stopAccountTruth(): void {
  if (timer) clearInterval(timer)
  if (bootTimer) clearTimeout(bootTimer)
  timer = bootTimer = null
}
