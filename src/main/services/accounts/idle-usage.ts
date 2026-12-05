import type { AccountTrendSample } from '../../../shared/accounts'
import { USAGE_READ_TIMED_OUT } from '../../../shared/capacity-gauge'

export const IDLE_USAGE_INTERVAL_MS = 30 * 60_000
export const IDLE_USAGE_TIMEOUT_MS = 15_000
export interface UsageAccount { id: string; fingerprint: string; configDir: string | null }
export type UsageGauge = Pick<AccountTrendSample, 'fiveHourUsed' | 'sevenDayUsed' | 'fiveHourResetsAt' | 'sevenDayResetsAt' | 'fableUsed' | 'fableResetsAt'>
export interface UsageReadStatus { attemptedAt: number; error: string | null }
export class UsageTokenCostError extends Error {
  constructor(readonly tokens: number) { super(tokens > 0 ? `Usage refresh consumed ${tokens} model tokens; retrying in 1 h` : 'Usage refresh reported a model charge; retrying in 1 h') }
}
interface Ports {
  accounts(): UsageAccount[]
  read(account: UsageAccount, signal: AbortSignal): Promise<UsageGauge>
  record(account: UsageAccount, sample: AccountTrendSample): void
  changed?(): void
}
const key = (a: UsageAccount) => JSON.stringify([a.id, a.fingerprint, a.configDir])

/** Bounded, serial, account-scoped reads. A snapshot never waits for a subprocess. */
export class IdleUsagePoller {
  private statuses = new Map<string, UsageReadStatus>()
  private groups = new Map<string, { retryAt: number; failures: number; index: number }>()
  private started = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private active: AbortController | null = null
  private running = false
  private stopped = false
  constructor(private ports: Ports) {}

  start(): void {
    if (this.started) return
    this.started = true
    this.stopped = false
    this.request()
  }
  private schedule(): void {
    if (!this.started || this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    const next = Math.min(Date.now() + IDLE_USAGE_INTERVAL_MS, ...[...this.groups.values()].map((g) => g.retryAt))
    const remaining = next - Date.now()
    this.timer = setTimeout(() => this.request(), remaining > 0 ? remaining : 1000)
    this.timer.unref?.()
  }
  stop(): void {
    this.stopped = true
    this.started = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.active?.abort()
  }
  status(account: UsageAccount): UsageReadStatus | null { return this.statuses.get(key(account)) ?? null }
  request(): void {
    if (this.running || this.stopped) return
    this.running = true
    void this.sweep().catch(() => undefined).finally(() => { this.running = false; this.schedule() })
  }
  private async sweep(): Promise<void> {
    const accounts = this.ports.accounts()
    const keys = new Set(accounts.map(key))
    for (const k of this.statuses.keys()) if (!keys.has(k)) { this.statuses.delete(k) }
    const aliases = new Map<string, UsageAccount[]>()
    for (const account of accounts) aliases.set(account.fingerprint, [...(aliases.get(account.fingerprint) ?? []), account])
    for (const fp of this.groups.keys()) if (!aliases.has(fp)) this.groups.delete(fp)
    for (const [fingerprint, members] of aliases) {
      if (this.stopped) break
      // One request per verified account. Retry another directory after failure, never another identity.
      members.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)
      const group = this.groups.get(fingerprint) ?? { retryAt: 0, failures: 0, index: 0 }
      this.groups.set(fingerprint, group)
      if (Date.now() < group.retryAt) continue
      const account = members[group.index % members.length]
      const k = key(account)
      const prior = members.map((a) => this.statuses.get(key(a))).reduce<UsageReadStatus | undefined>((latest, s) => s && (!latest || s.attemptedAt > latest.attemptedAt) ? s : latest, undefined)
      const attemptedAt = Date.now()
      group.retryAt = attemptedAt + IDLE_USAGE_INTERVAL_MS
      this.statuses.set(k, { attemptedAt, error: prior?.error ?? null })
      const abort = new AbortController()
      this.active = abort
      let timer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { timedOut = true; abort.abort(); reject(new Error('timeout')) }, IDLE_USAGE_TIMEOUT_MS)
        abort.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
      try {
        const result = await Promise.race([this.ports.read(account, abort.signal), timeout])
        if (this.stopped || !this.ports.accounts().some((a) => key(a) === k)) continue
        this.ports.record(account, { ...result, at: Date.now(), fp: account.fingerprint })
        this.statuses.set(k, { attemptedAt, error: null })
        group.failures = 0
        group.retryAt = Date.now() + IDLE_USAGE_INTERVAL_MS
      } catch (error) {
        if (!this.stopped && this.ports.accounts().some((a) => key(a) === k)) {
          // A failed/terminated CLI may not report its cost. Every failure waits at least
          // an hour; repeated failures back off to four hours, even with Accounts closed.
          group.failures++
          group.index = (group.index + 1) % members.length
          group.retryAt = Date.now() + (error instanceof UsageTokenCostError ? 3600_000 : Math.min(4 * 3600_000, 3600_000 * 2 ** Math.min(group.failures - 1, 2)))
          this.statuses.set(k, { attemptedAt, error: error instanceof UsageTokenCostError ? error.message : timedOut ? USAGE_READ_TIMED_OUT : 'Could not read usage' })
        }
      } finally {
        if (timer) clearTimeout(timer)
        this.active = null
        this.ports.changed?.()
      }
    }
  }
}
