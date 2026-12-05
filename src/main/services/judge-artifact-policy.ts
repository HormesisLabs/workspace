import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'

/**
 * Which files a judge card may snapshot (R3).
 *
 * A card copies files into userData and serves them over hw-file://, so the
 * post is a read of anything the app can read unless it is fenced. The fence:
 *
 *  1. the REAL path (symlinks resolved by the caller) must sit under one of
 *     the posting agent's roots — its project folder, its pane cwd and that
 *     cwd's git top level — never anywhere else on the machine;
 *  2. regular files only, and never one with the user-execute bit;
 *  3. a deny list of credential and secret paths that holds even inside a
 *     repo: .env files, netrc/npmrc/pypirc, git-credentials, private keys,
 *     keychains, and the tool config dirs (~/.ssh, ~/.aws, ~/.gnupg, gcloud,
 *     ~/.claude*, ~/.codex*, ~/Library/Keychains) plus the app's own userData;
 *  4. a size cap (checked by the store).
 *
 * 520: inside userData exactly two folders are admitted, because isolated
 * worker trees live there by design (435): the posting pane's REGISTERED tree
 * (`userData/worker-trees/<project>/<tree>`, from its leaf's isolation record,
 * never its cwd) and the project's `userData/judge-assets/<project>/`. Rules 2
 * and 3 still apply there, and a hard-linked file is refused (a second name for
 * a file elsewhere in userData). Every other userData path stays refused.
 *
 * Pure: the caller passes what it resolved. Every refusal names its rule so
 * the agent can fix the path instead of guessing.
 */

export interface ArtifactPolicyInput {
  /** The path as the agent gave it (for the message). */
  given: string
  /** realpath() of it. */
  real: string
  isFile: boolean
  /** st.mode & 0o100 — the user-execute bit. */
  userExec: boolean
  /** Allowed roots, real paths. Empty = nothing is allowed. */
  roots: string[]
  home: string
  userData: string
  /** 520: the posting pane's registered worker trees, real paths. */
  ownTrees?: string[]
  /** 520: the project's judge-assets folder, real path. */
  assetDirs?: string[]
  /** st.nlink; above 1 is refused inside userData. */
  links?: number
}

export const JUDGE_ASSETS_DIR = 'judge-assets'
const WORKER_TREES = 'worker-trees'
/** The same project-id shape worker-trees/plan.ts `projectDirName` accepts. */
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/

/** 520: the project's judge-assets folder, or null for an id that could name another folder. */
export function judgeAssetsDir(userData: string, projectId: string | null): string | null {
  if (!projectId || !PROJECT_ID.test(projectId)) return null
  return join(resolve(userData), JUDGE_ASSETS_DIR, projectId)
}

/** The userData folders this post may read from: a registered tree exactly two levels under
 *  worker-trees/, an asset dir exactly judge-assets/<id>. Anything else unlocks nothing. */
function dataFolderCarveOuts(i: ArtifactPolicyInput, userData: string): string[] {
  const trees = (i.ownTrees ?? []).map(t => resolve(t)).filter(t => {
    const parts = relative(join(userData, WORKER_TREES), t).split(sep)
    return parts.length === 2 && parts.every(p => p && p !== '..' && p !== '.') && !isAbsolute(parts[0])
  })
  const assets = (i.assetDirs ?? []).map(a => resolve(a)).filter(a => {
    const parts = relative(join(userData, JUDGE_ASSETS_DIR), a).split(sep)
    return parts.length === 1 && PROJECT_ID.test(parts[0])
  })
  return [...trees, ...assets]
}

export type ArtifactPolicyResult = { ok: true } | { ok: false; error: string }

const DENIED_BASENAMES: Array<{ re: RegExp; rule: string }> = [
  { re: /^\.env(\..*)?$/i, rule: '.env files' },
  { re: /^\.(netrc|npmrc|pypirc|git-credentials|docker\/config\.json)$/i, rule: 'credential dotfiles' },
  { re: /^(credentials|credentials\.json|token|tokens|secrets?)(\.[a-z0-9]+)?$/i, rule: 'credential files' },
  { re: /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i, rule: 'SSH keys' },
  { re: /\.(pem|key|p12|pfx|jks|kdbx|gpg|asc)$/i, rule: 'key material' },
  { re: /\.keychain(-db)?$/i, rule: 'keychains' },
  { re: /^(api-key|\.hormesis-api-key)$/i, rule: 'the workspace API key' },
]

/** Directories (relative to home) whose whole subtree is refused. */
const DENIED_HOME_DIRS = ['.ssh', '.aws', '.gnupg', '.config/gcloud', '.claude', '.codex', '.docker', 'Library/Keychains', '.kube', '.azure']

function under(path: string, root: string): boolean {
  if (!root) return false
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function hasDeniedSegment(path: string, home: string): string | null {
  for (const dir of DENIED_HOME_DIRS) {
    if (under(path, join(home, dir))) return `~/${dir}`
  }
  // Dotted tool-config dirs anywhere in the path that start with .claude / .codex
  // (e.g. a second account's config dir) hold auth files too.
  for (const seg of path.split(sep)) {
    if (/^\.(claude|codex)(-|\.|$)/.test(seg)) return seg
  }
  return null
}

export function checkArtifactPath(i: ArtifactPolicyInput): ArtifactPolicyResult {
  if (!i.isFile) return { ok: false, error: `artifact is not a regular file: ${i.given}` }
  if (i.userExec) return { ok: false, error: `artifact is executable; only data files can be judged: ${i.given}` }
  const real = resolve(i.real)
  const userData = resolve(i.userData)
  const carveOuts = dataFolderCarveOuts(i, userData)
  const inData = under(real, userData)
  if (inData && !carveOuts.some(c => under(real, c))) {
    const where = carveOuts.length ? `; post from your own worktree or the project's judge-assets folder (${carveOuts.join(', ')})` : ''
    return { ok: false, error: `artifact is inside the workspace's own data folder${where}: ${i.given}` }
  }
  if (inData && (i.links ?? 1) > 1) return { ok: false, error: `artifact is a hard link inside the workspace's own data folder: ${i.given}` }
  const denied = hasDeniedSegment(real, resolve(i.home))
  if (denied) return { ok: false, error: `artifact is under a credential folder (${denied}): ${i.given}` }
  const name = basename(real)
  for (const d of DENIED_BASENAMES) {
    if (d.re.test(name)) return { ok: false, error: `artifact matches the deny rule "${d.rule}": ${i.given}` }
  }
  if (name.endsWith('.sqlite') || name.endsWith('.db')) {
    if (under(real, join(resolve(i.home), 'Library'))) return { ok: false, error: `artifact is a database under ~/Library: ${i.given}` }
  }
  // Inside userData the carve-out already decided (a cwd root there unlocks nothing).
  if (inData) return { ok: true }
  const roots = i.roots.map(r => resolve(r)).filter(Boolean)
  if (!roots.some(r => under(real, r))) {
    return { ok: false, error: `artifact is outside the posting agent's project (${roots.length ? roots.join(', ') : 'no project or cwd recorded'}): ${i.given}${real !== resolve(i.given) ? ` → ${real}` : ''}` }
  }
  return { ok: true }
}

/** The path of a `file:` URL, for the same check. */
export function fileUrlPath(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'file:') return null
    return decodeURIComponent(u.pathname)
  } catch {
    return null
  }
}

/** The git top level for a cwd, walking up to the first `.git`; null if none. */
export function gitTopLevel(cwd: string, exists: (p: string) => boolean): string | null {
  let dir = resolve(cwd)
  for (let i = 0; i < 64; i++) {
    if (exists(join(dir, '.git'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return null
}
