import { spawn } from 'node:child_process'
import type { UsageAccount, UsageGauge } from './idle-usage'
import { UsageTokenCostError } from './idle-usage'

/** The provider owns authentication. This process never reads a credential or falls back to another directory. */
export function usageEnvironment(account: UsageAccount, inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const name of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'USER', 'LOGNAME']) {
    if (inherited[name] !== undefined) env[name] = inherited[name]
  }
  if (account.configDir !== null) env.CLAUDE_CONFIG_DIR = account.configDir
  return env
}

// A local CLI command only. Zero model turns is deliberate: unsupported commands must fail, never become prompts.
export const USAGE_ARGS = ['--print', '/usage', '--output-format', 'stream-json', '--verbose', '--max-turns', '0',
  '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', 'project,local',
  '--settings', '{"disableAllHooks":true}', '--no-session-persistence']

const object = (x: unknown): Record<string, unknown> | null => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : null
const percent = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100
const reset = (x: unknown): number | null => typeof x === 'string' && Number.isFinite(Date.parse(x)) ? Date.parse(x) : null

/** 576: the one row Claude Code labels as the Fable meter (`seven_day_overage_included`, its "Fable limit"), classified on
 *  `kind` as its schema says, never on a label alone. A surface scope, a second such row, or a row with no reset (it could
 *  never expire) reads as no row. */
function fableRow(rows: Array<Record<string, unknown> | null>): { fableUsed: number; fableResetsAt: number } | null {
  const found = rows.filter((r) => {
    const scope = object(r?.scope)
    const name = object(scope?.model)?.display_name
    return r?.kind === 'weekly_scoped' && (scope?.surface ?? null) === null && typeof name === 'string' && name.toLowerCase() === 'fable'
  })
  if (found.length !== 1 || !percent(found[0]!.percent)) return null
  const resetsAt = reset(found[0]!.resets_at)
  return resetsAt === null ? null : { fableUsed: found[0]!.percent, fableResetsAt: resetsAt }
}

/** Only structured, provider-labelled plan windows; never infer quota from cost, tokens or prose, and a model-specific row
 *  never stands for a plan window: the Fable row rides beside them (`fableRow`) and alone is no reading. */
export function usageGaugeFromMessage(input: unknown): UsageGauge | null {
  const message = object(input)
  if (message?.type !== 'assistant' || object(message.local_command_run)?.command !== 'usage') return null
  const report = object(message.usage_report)
  const limits = object(report?.rate_limits)?.limits
  if (!Array.isArray(limits)) return null
  const rows = limits.map(object)
  const week = rows.find((r) => r?.kind === 'weekly_all')
  const five = rows.find((r) => r?.kind === 'session')
  if ((!week || !percent(week.percent)) && (!five || !percent(five.percent))) return null
  return {
    sevenDayUsed: week && percent(week.percent) ? week.percent : null,
    fiveHourUsed: five && percent(five.percent) ? five.percent : null,
    sevenDayResetsAt: reset(week?.resets_at),
    fiveHourResetsAt: reset(five?.resets_at),
    ...fableRow(rows),
  }
}

export type UsageReadPhase = 'spawn' | 'first-byte' | 'gauge' | 'zero-cost-result' | 'exit'

/** No shell, no PTY, no model turn, bounded output, no stdout/stderr logging. */
export async function readIdleUsage(account: UsageAccount, signal: AbortSignal, cwd: string, binary: string, onPhase?: (phase: UsageReadPhase) => void): Promise<UsageGauge> {
  const phases = new Set<UsageReadPhase>()
  const phase = (value: UsageReadPhase) => {
    if (phases.has(value)) return
    phases.add(value)
    try { onPhase?.(value) } catch { /* diagnostics never affect reads */ }
  }
  // Use the same captured login PATH as CLI discovery, including npm's env-node launchers.
  // Never merge login credentials or hooks into the child environment.
  let loginPath: string | undefined
  if (process.platform !== 'win32') {
    try { loginPath = (await (await import('../login-env')).whenLoginEnvReady(2000))?.PATH } catch { /* native/system install may still work */ }
  }
  if (signal.aborted) throw new Error('aborted')
  const inherited = { ...process.env, ...(loginPath ? { PATH: loginPath } : {}) }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, USAGE_ARGS, { cwd, env: usageEnvironment(account, inherited), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    phase('spawn')
    let firstByte = false
    const noteByte = () => { if (!firstByte) { firstByte = true; phase('first-byte') } }
    let buffer = '', bytes = 0, result: UsageGauge | null = null, settled = false, zeroCostResult = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', abort)
      child.kill('SIGKILL')
      if (error || !result || !zeroCostResult) reject(error instanceof UsageTokenCostError ? error : new Error('Could not read usage'))
      else resolve(result)
    }
    const abort = () => finish(new Error('aborted'))
    child.on('error', () => finish(new Error('spawn failed')))
    child.on('close', (code) => { phase('exit'); finish(code === 0 ? undefined : new Error('command failed')) })
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    child.stdout.on('data', (chunk: Buffer) => {
      noteByte()
      bytes += chunk.length
      if (bytes > 256 * 1024) { finish(new Error('output limit')); return }
      buffer += chunk.toString('utf8')
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
        try {
          const message = JSON.parse(line)
          const gauge = usageGaugeFromMessage(message)
          if (gauge) { result = gauge; phase('gauge') }
          if (message.type === 'result') {
            // A CLI regression must not be mistaken for a token-free gauge read.
            const usage = object(message.usage)
            const tokens = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((sum, key) => sum + (typeof usage?.[key] === 'number' && Number.isFinite(usage[key]) ? Math.max(0, usage[key] as number) : 0), 0)
            const spent = tokens > 0
            zeroCostResult = message.is_error === false && message.total_cost_usd === 0 && !!usage && usage.input_tokens === 0 && usage.output_tokens === 0 && !spent
            if (zeroCostResult) phase('zero-cost-result')
            if (spent) finish(new UsageTokenCostError(tokens))
            else if (typeof message.total_cost_usd === 'number' && message.total_cost_usd > 0) finish(new UsageTokenCostError(0))
          }
        } catch { /* Non-protocol output is never a gauge. */ }
      }
    })
    child.stderr.on('data', (chunk: Buffer) => { noteByte(); bytes += chunk.length; if (bytes > 256 * 1024) finish(new Error('output limit')) })
  })
}
