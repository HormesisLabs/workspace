import { readFile } from 'fs/promises'
import { join } from 'path'
import { CODEX_LOGIN_TTL_MS } from '../../shared/codex-usage'

/**
 * 212 (PM ruling, narrow exception to T4.5 "no code path reads provider credentials"): the Codex chip shows the
 * ACTUAL account. `codex login status` prints only "Logged in using ChatGPT", so the email comes from the one place
 * that has it: the `email` claim of the id_token in `<CODEX_HOME>/auth.json`.
 *
 * This module is the ONLY code allowed to open that file (codex-auth-email.guard.test.ts). The rules:
 *  - the JWT payload is decoded locally — no signature check (display only, never trusted for anything);
 *  - only `email` leaves: the file text, the tokens and every other claim are dropped inside `emailFromCodexAuth`
 *    before it returns; nothing is stored, logged, sent or exposed — this module imports no logger;
 *  - it runs only for a home the CLI says is signed in with ChatGPT, and at most once per home per 10 min (the
 *    email, or its absence, is what is cached — never the file).
 */

const MAX_BYTES = 256 * 1024
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/

/** auth.json text → the id_token's `email` claim, or null. Pure; never throws; returns nothing but that string. */
export function emailFromCodexAuth(text: string): string | null {
  try {
    const idToken = (JSON.parse(text) as { tokens?: { id_token?: unknown } } | null)?.tokens?.id_token
    if (typeof idToken !== 'string') return null
    const parts = idToken.split('.')
    if (parts.length !== 3) return null
    const email = (JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { email?: unknown } | null)?.email
    return typeof email === 'string' && email.length <= 254 && EMAIL_RE.test(email) ? email : null
  } catch {
    return null
  }
}

export type ReadAuthText = (codexHome: string) => Promise<string | null>

/** The file's text, or null when it is missing, unreadable or implausibly large. Never logs the path's contents. */
export const readCodexAuthText: ReadAuthText = async (codexHome) => {
  try {
    const buf = await readFile(join(codexHome, 'auth.json'))
    return buf.length > MAX_BYTES ? null : buf.toString('utf8')
  } catch {
    return null
  }
}

export class CodexAuthEmailReader {
  private cache = new Map<string, { email: string | null; at: number }>()
  private inflight = new Map<string, Promise<string | null>>()

  constructor(private read: ReadAuthText = readCodexAuthText, private ttlMs: number = CODEX_LOGIN_TTL_MS) {}

  /** The home's account email, at most one file read per home per ttlMs (a miss is cached too). */
  get(codexHome: string, now: number = Date.now()): Promise<string | null> {
    const hit = this.cache.get(codexHome)
    if (hit && now - hit.at < this.ttlMs) return Promise.resolve(hit.email)
    let p = this.inflight.get(codexHome)
    if (!p) {
      p = this.read(codexHome)
        .then((text) => (text === null ? null : emailFromCodexAuth(text)), () => null)
        .then((email) => { this.cache.set(codexHome, { email, at: now }); return email })
        .finally(() => { this.inflight.delete(codexHome) })
      this.inflight.set(codexHome, p)
    }
    return p
  }
}

export const codexAuthEmail = new CodexAuthEmailReader()
