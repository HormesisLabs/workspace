import { historyIsScoped } from '../history-scope'
import { join } from 'path'
import { homedir } from 'os'
import { readdirSync } from 'fs'
import { accountStore } from '../accounts/profiles'

/** Only Claude transcript roots, including account directories no longer registered. */
export function transcriptRoots(): string[] {
  if (historyIsScoped()) return []
  const home = homedir(), roots = [join(home, '.claude', 'projects')]
  try { roots.push(...accountStore().claudeProjectsRoots()) } catch { /* boot */ }
  try {
    const parent = join(home, '.claude-accounts')
    for (const entry of readdirSync(parent, { withFileTypes: true })) if (entry.isDirectory()) roots.push(join(parent, entry.name, 'projects'))
  } catch { /* no account folders */ }
  return [...new Set(roots)]
}
