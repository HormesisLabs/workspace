import { readFile, writeFile, access, mkdir } from 'fs/promises'
import nodePath, { dirname, type win32 } from 'path'
import { homedir } from 'os'

/**
 * Per-project plan files live alongside the project as `PLAN.md`. We never
 * read or write outside the user's home directory, regardless of what path
 * the renderer hands us, so a compromised renderer can't exfiltrate / clobber
 * system files via these IPC channels.
 */
const HOME = homedir()

/** The rules above, for one platform's paths. Parents are compared by path, not by text: `HOME + '/'` never matched a
 *  Windows path, so every plan read came back empty and every save was refused there. */
export function planPathAllowed(path: string, home: string, api: Pick<typeof win32, 'resolve' | 'relative' | 'isAbsolute' | 'basename' | 'sep'> = nodePath): boolean {
  // Reject relative paths, sneaky `..`, and anything outside the user's home.
  const resolved = api.resolve(path)
  const rel = api.relative(api.resolve(home), resolved)
  if (rel === '' || api.isAbsolute(rel)) return false
  if (rel.split(api.sep).some((part) => part.startsWith('..'))) return false
  // Plan files MUST be named PLAN.md (case-insensitive). This stops the
  // renderer from accidentally clobbering, say, a CLAUDE.md or .zshrc.
  return api.basename(resolved).toLowerCase() === 'plan.md'
}

function isSafePath(path: string): boolean {
  return planPathAllowed(path, HOME)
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
