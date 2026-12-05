import { execFile } from 'child_process'
import { CODEX_LOGIN_TTL_MS, type CodexLogin } from '../../shared/codex-usage'

/**
 * 206 (PM ruling): which account a Codex home is signed in with, asked of the Codex CLI itself —
 * `CODEX_HOME=<home> codex login status`. This module never opens `auth.json` (it holds tokens; 212: only
 * codex-auth-email.ts may, for the email claim, when this says "ChatGPT"); the CLI reads its
 * own credentials and prints one line (measured, codex-cli 0.156.1, on STDERR):
 *   "Logged in using ChatGPT"  exit 0   — no email in it
 *   "Not logged in"            exit 1
 * An API-key login prints a masked key, so the raw text is matched here and dropped: only the parsed kind
 * (and an email, if a future CLI prints one) leaves this module. Nothing is logged.
 *
 * Cost: at most one run per home per CODEX_LOGIN_TTL_MS, failures included; concurrent askers share one run.
 * Note the CLI writes its own `tmp/arg0` helpers into the home on every invocation, as it does for any run.
 */

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/

/** The CLI's words → a login kind. Order matters: "Not logged in" contains "logged in". */
export function parseCodexLoginStatus(text: string, exitCode: number | null): CodexLogin {
  const t = text.trim()
  if (/\bnot logged in\b/i.test(t)) return { kind: 'signed-out' }
  if (exitCode !== 0 || !/\blogged in\b/i.test(t)) return { kind: 'unknown' }
  const email = EMAIL_RE.exec(t)?.[0]
  if (email) return { kind: 'email', email }
  if (/\bchatgpt\b/i.test(t)) return { kind: 'chatgpt' }
  if (/\bapi key\b/i.test(t)) return { kind: 'api-key' }
  return { kind: 'unknown' }
}

export type RunLoginStatus = (codexHome: string) => Promise<{ code: number | null; text: string }>

/** `codex login status` for one home, with the login shell's PATH (a GUI app's own PATH lacks Homebrew). */
export const runCodexLoginStatus: RunLoginStatus = async (codexHome) => {
  // G1b A11: the saved login PATH too, before this run's capture (a public build keeps only that on disk).
  const { getLaunchEnv } = await import('./login-env')
  const env = { ...getLaunchEnv(), CODEX_HOME: codexHome }
  return new Promise((resolve) => {
    execFile('codex', ['login', 'status'], { env, timeout: 5_000, maxBuffer: 64 * 1024, shell: process.platform === 'win32', windowsHide: true },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
        resolve({ code, text: `${stdout}\n${stderr}` })
      })
  })
}

export class CodexLoginReader {
  private cache = new Map<string, { login: CodexLogin; at: number }>()
  private inflight = new Map<string, Promise<CodexLogin>>()

  constructor(private run: RunLoginStatus = runCodexLoginStatus, private ttlMs: number = CODEX_LOGIN_TTL_MS) {}

  /** The home's login: cached for ttlMs; a failed or timed-out run caches `unknown` for the same span. */
  get(codexHome: string, now: number = Date.now()): Promise<CodexLogin> {
    const hit = this.cache.get(codexHome)
    if (hit && now - hit.at < this.ttlMs) return Promise.resolve(hit.login)
    let p = this.inflight.get(codexHome)
    if (!p) {
      p = this.run(codexHome)
        .then(({ code, text }) => parseCodexLoginStatus(text, code), (): CodexLogin => ({ kind: 'unknown' }))
        .then((login) => { this.cache.set(codexHome, { login, at: now }); return login })
        .finally(() => { this.inflight.delete(codexHome) })
      this.inflight.set(codexHome, p)
    }
    return p
  }
}

export const codexLogin = new CodexLoginReader()
