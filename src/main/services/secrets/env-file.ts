import { promises as fsp, constants as fsc } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'

/**
 * 306: write ONE key into a project .env file, only when git ignores that file.
 *
 * The file must resolve inside the project (symlinks resolved, never followed out), its name must be `.env`
 * or `.env.<suffix>`, and `git check-ignore` must say it is ignored. A tracked file is never ignored by
 * check-ignore, so a committed .env is refused too. The value goes only into the file's bytes, and the file is
 * always left 0600.
 *
 * r2 (F1): fail closed. ONLY a positive "ignored" answer allows the write. Not ignored, not a repository, git
 * missing, a broken `.git`, a timeout: all refuse, with nothing written.
 */

export const ENV_FILE_NAME_RE = /^\.env(\.[A-Za-z0-9_.-]+)?$/

/** `git check-ignore` exit status: 0 ignored, 1 not ignored; anything else (128 not a repository, a broken `.git`,
 *  git missing, a timeout) is `unknown`, which refuses like `not-ignored`. */
export type GitIgnoreCheck = (projectPath: string, relPath: string) => Promise<'ignored' | 'not-ignored' | 'unknown'>

export const gitCheckIgnore: GitIgnoreCheck = (projectPath, relPath) => new Promise((done) => {
  execFile('git', ['-C', projectPath, 'check-ignore', '-q', '--', relPath], { timeout: 10_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err) => {
    if (!err) return done('ignored')
    // execFile reports the exit status as a NUMBER in `code` (a spawn failure has a string code like ENOENT).
    const code = (err as unknown as { code?: number | string }).code
    done(code === 1 ? 'not-ignored' : 'unknown')
  })
})

export type EnvWriteResult =
  | { ok: true; file: string; key: string; action: 'added' | 'replaced'; gitignored: true }
  | { ok: false; status: 400 | 403 | 500; error: string }

/**
 * dotenv quoting (661). A value that needs none is written BARE: `KEY=value`. On 16-19 Nov a plain id was written
 * `KEY='value'`, a simple parser kept the quotes, and the API it was sent to answered 401.
 * Bare: no whitespace, `#`, quote (`'`, `"`, backtick), `$` or backslash, and not empty. Otherwise single quotes
 * (literal in dotenv and in a shell); a value with a single quote or a newline goes in double quotes, escaped.
 * The same rule is stated in the workspace.secrets.writeEnv tool description (mcp-server/server.ts).
 */
export function dotenvQuote(value: string): string {
  if (/^[^\s#'"`$\\]+$/.test(value)) return value
  if (!/['\n\r]/.test(value)) return `'${value}'`
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`
}

function inside(root: string, p: string): boolean {
  const rel = relative(root, p)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`))
}

export async function writeEnvKey(opts: { projectPath: string; file: string; key: string; value: string; checkIgnore?: GitIgnoreCheck }): Promise<EnvWriteResult> {
  const check = opts.checkIgnore ?? gitCheckIgnore
  if (!ENV_FILE_NAME_RE.test(basename(opts.file))) return { ok: false, status: 400, error: 'the file must be named .env or .env.<suffix>' }
  let root: string
  try { root = await fsp.realpath(opts.projectPath) } catch { return { ok: false, status: 400, error: 'the project folder does not exist' } }
  const target = resolve(root, opts.file)
  if (!inside(root, target)) return { ok: false, status: 403, error: 'the file must be inside the project' }
  let dirReal: string
  try { dirReal = await fsp.realpath(dirname(target)) } catch { return { ok: false, status: 400, error: 'the folder for that file does not exist' } }
  if (!inside(root, dirReal)) return { ok: false, status: 403, error: 'the file must be inside the project (a symlinked folder leads outside it)' }
  const real = join(dirReal, basename(target))
  let existing: string | null = null
  try {
    const st = await fsp.lstat(real)
    if (st.isSymbolicLink()) return { ok: false, status: 403, error: 'the file is a symlink; refusing to write through it' }
    if (!st.isFile()) return { ok: false, status: 400, error: 'that path is not a regular file' }
    existing = await fsp.readFile(real, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, status: 500, error: 'could not read the file' }
  }
  const rel = relative(root, real)
  const ignore = await check(root, rel).catch(() => 'unknown' as const)
  if (ignore === 'not-ignored') return { ok: false, status: 403, error: `git does not ignore ${rel} (or it is tracked); add it to .gitignore first, then ask again` }
  if (ignore !== 'ignored') return { ok: false, status: 403, error: `could not confirm that git ignores ${rel} (not a git repository, git unavailable or failing); nothing was written` }

  const line = `${opts.key}=${dotenvQuote(opts.value)}`
  const keyRe = new RegExp(`^\\s*(export\\s+)?${opts.key}\\s*=`)
  let action: 'added' | 'replaced' = 'added'
  const lines = existing === null ? [] : existing.split('\n')
  if (existing !== null && existing.endsWith('\n')) lines.pop()
  const kept: string[] = []
  for (const l of lines) {
    if (keyRe.test(l)) { if (action === 'added') { kept.push(line); action = 'replaced' } continue }
    kept.push(l)
  }
  if (action === 'added') kept.push(line)
  const tmp = join(dirReal, `.${basename(real)}.${randomUUID()}.tmp`)
  try {
    // r2 (F2): 0600 whether the file is new or was 0644 before (the mode option is masked by umask; chmod is not).
    await fsp.writeFile(tmp, `${kept.join('\n')}\n`, { mode: 0o600, flag: fsc.O_CREAT | fsc.O_EXCL | fsc.O_WRONLY })
    await fsp.chmod(tmp, 0o600)
    await fsp.rename(tmp, real)
  } catch {
    await fsp.unlink(tmp).catch(() => undefined)
    return { ok: false, status: 500, error: 'could not write the file' }
  }
  return { ok: true, file: rel, key: opts.key, action, gitignored: true }
}
