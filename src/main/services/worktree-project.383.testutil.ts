import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * 383 test fixture: a real repository with real linked worktrees in a temp folder, laid out as the founder's case:
 *   <tmp>/BirdBite                      the main checkout (the project)
 *   <tmp>/BirdBite-wt/morning-card      `git worktree add` BESIDE it
 *   <tmp>/BirdBite/worktrees/in         a worktree nested inside it
 *   <tmp>/Other                         an unrelated repository
 * git runs with no user or system config, so nothing of the machine's is read or written.
 */
export interface Fixture {
  tmp: string
  main: string
  beside: string
  nested: string
  other: string
  cleanup(): void
}

export function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    stdio: 'ignore',
    env: { PATH: process.env.PATH ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', HOME: cwd },
  })
}

export function makeFixture(): Fixture {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'hw383-')))
  const main = join(tmp, 'BirdBite')
  const other = join(tmp, 'Other')
  for (const dir of [main, other]) {
    mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'README.md'), 'x\n')
    git(dir, 'add', 'README.md')
    git(dir, 'commit', '-q', '-m', 'init')
  }
  const beside = join(tmp, 'BirdBite-wt', 'morning-card')
  mkdirSync(join(tmp, 'BirdBite-wt'), { recursive: true })
  git(main, 'worktree', 'add', '-q', '-b', 'morning-card', beside)
  const nested = join(main, 'worktrees', 'in')
  git(main, 'worktree', 'add', '-q', '-b', 'in', nested)
  mkdirSync(join(beside, 'src', 'deep'), { recursive: true })
  return { tmp, main, beside, nested, other, cleanup: () => rmSync(tmp, { recursive: true, force: true }) }
}

// A type alias, not an interface: tests keep rows in tables typed Record<string, unknown>.
export type Row = {
  id: string
  name: string
  projectPath: string | null
  isActive: boolean
  parentId: string | null
  trashedAt: string | null
}

export const row = (id: string, projectPath: string | null, extra: Partial<Row> = {}): Row => ({
  id, name: id, projectPath, isActive: true, parentId: null, trashedAt: null, ...extra,
})
