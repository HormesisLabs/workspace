import { readFile, writeFile, access, mkdir } from 'fs/promises'
import { dirname, basename, resolve } from 'path'
import { homedir } from 'os'

/**
 * Per-project plan files live alongside the project as `PLAN.md`. We never
 * read or write outside the user's home directory, regardless of what path
 * the renderer hands us, so a compromised renderer can't exfiltrate / clobber
 * system files via these IPC channels.
 */
const HOME = homedir()

function isSafePath(path: string): boolean {
  // Reject relative paths, sneaky `..`, and anything outside the user's home.
  const resolved = resolve(path)
  if (!resolved.startsWith(HOME + '/') && resolved !== HOME) return false
  if (resolved.includes('/..')) return false
  // Plan files MUST be named PLAN.md (case-insensitive). This stops the
  // renderer from accidentally clobbering, say, a CLAUDE.md or .zshrc.
  if (basename(resolved).toLowerCase() !== 'plan.md') return false
  return true
}

export async function loadPlanFile(path: string): Promise<string | null> {
  if (!isSafePath(path)) return null
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

export async function savePlanFile(path: string, content: string): Promise<boolean> {
  if (!isSafePath(path)) return false
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content, 'utf8')
    return true
  } catch {
    return false
  }
}

export async function planExists(path: string): Promise<boolean> {
  if (!isSafePath(path)) return false
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
