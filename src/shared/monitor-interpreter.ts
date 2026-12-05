/**
 * 509 (BirdBite, 26 Oct): a monitor manifest's `interpreter`. It used to be dropped by the parser, so a venv monitor ran
 * under the default from PATH and failed every run. Pure (shared): the syntax rule here; main confines the path by
 * realpath (`main/services/monitors/bundle.ts resolveInterpreter`).
 *
 * A manifest names POSIX paths (`backend/.venv/bin/python`, `/usr/bin/python3`), so they are read as POSIX text here.
 * The system dirs are Unix facts; on Windows none exists, so an absolute interpreter is refused there at resolve.
 */

/** r2 (the agent): an absolute `interpreter` is a system one only directly in one of `dirs`, and only when its realpath
 *  stays under `roots` (Homebrew's bin links into its Cellar). */
export const SYSTEM_INTERPRETERS = { dirs: ['/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin'], roots: ['/usr/bin', '/bin', '/usr/local', '/opt/homebrew'] }

/** How a manifest's interpreter is run: the default from PATH, a path inside the project, or a system one. */
export function interpreterKind(interpreter: string): 'path' | 'project' | 'system' {
  return interpreter.startsWith('/') ? 'system' : interpreter.includes('/') ? 'project' : 'path'
}

/**
 * The manifest's `interpreter` field → what runs, or why not. Absent or the default's own name → the default (an
 * approved hash stays the same); a project-relative path, or a system one directly in SYSTEM_INTERPRETERS.dirs, is
 * kept; anything else (another absolute path, ~, .., arguments, another command) is refused by name, never ignored.
 */
export function parseInterpreter(raw: unknown, defaultInterpreter: string): { ok: true; interpreter: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, interpreter: defaultInterpreter }
  const v = typeof raw === 'string' ? raw.trim() : ''
  const runs = `left out to run ${defaultInterpreter || 'the default'}`
  if (!v) return { ok: false, error: `interpreter: a path inside the project (e.g. "backend/.venv/bin/python") or a system interpreter (e.g. "/usr/bin/python3"), or ${runs}` }
  if (v === defaultInterpreter) return { ok: true, interpreter: v }
  const segments = v.split('/')
  const plain = !/[\s\0\\]/.test(v) && !segments.includes('..') && !v.startsWith('~')
  const system = v.startsWith('/') && segments.length > 2 && segments[segments.length - 1] !== '' && SYSTEM_INTERPRETERS.dirs.includes(segments.slice(0, -1).join('/'))
  const project = !v.startsWith('/') && v.includes('/')
  if (plain && (system || project)) return { ok: true, interpreter: v }
  return { ok: false, error: `interpreter: "${String(raw).slice(0, 80)}" must be a path inside the project (e.g. "backend/.venv/bin/python") or a system interpreter in ${SYSTEM_INTERPRETERS.dirs.join(', ')} (e.g. "/usr/bin/python3"), or ${runs}; another absolute path, ~, .., arguments or another command is not run` }
}
