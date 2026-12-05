import { configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectImport } from './ProjectImport'

// The app marks test hooks with `data-test`, not RTL's default `data-testid`.
configure({ testIdAttribute: 'data-test' })

/**
 * The first-run wizard's "Find projects in a folder" scan-root handling, through the real component.
 *
 * The bug this exists for: the wizard hard-coded `~/Work` as its scan root
 * label and offered no way to change the folder. The main process picks the
 * default per-platform (`~/Work` on macOS/Linux, `%USERPROFILE%\source` on
 * Windows), so on Windows the wizard reported "no projects found under ~/Work"
 * about a directory it had never scanned — and the only escape hatch it named,
 * Settings (⌘,), opened *behind* the wizard's own backdrop.
 *
 * These tests pin the two halves of the fix: the label always comes from
 * `scanRootInfo()`, and "Change folder…" actually re-scans somewhere else.
 *
 * Assertions stay on plain vitest matchers — jest-dom's are imported by the
 * test setup but its types aren't wired into tsconfig.web.json, so the rest of
 * the suite avoids them too.
 */

const PROJECT = {
  path: '/picked/alpha',
  name: 'alpha',
  markers: ['.git', 'CLAUDE.md'],
  hasPlanFile: false,
  hasClaudeMd: true,
}

interface Stubs {
  scan: ReturnType<typeof vi.fn>
  scanRootInfo: ReturnType<typeof vi.fn>
  openDirectoryDialog: ReturnType<typeof vi.fn>
  setScanRoot: ReturnType<typeof vi.fn>
  createDomain: ReturnType<typeof vi.fn>
}

/** A Windows-shaped default root that is NOT under the home directory, so
 *  `prettyPath` leaves it intact and the assertions stay unambiguous — and
 *  deliberately not ~/Work, so a regression reintroducing that literal fails
 *  loudly. */
const DEFAULT_ROOT = 'D:\\dev\\roots'

/** Wire a minimal window.workspace for the wizard. `root` is what the main
 *  process would resolve. */
function stubWorkspace(opts: {
  root?: string
  exists?: boolean
  found?: (typeof PROJECT)[]
  picked?: string | null
}): Stubs {
  const stubs: Stubs = {
    scan: vi.fn(async () => opts.found ?? []),
    scanRootInfo: vi.fn(async () => ({
      root: opts.root ?? DEFAULT_ROOT,
      exists: opts.exists ?? true,
    })),
    openDirectoryDialog: vi.fn(async () => opts.picked ?? null),
    setScanRoot: vi.fn(async () => undefined),
    createDomain: vi.fn(async () => null),
  }
  Object.assign(window.workspace, {
    projects: { scan: stubs.scan, scanRootInfo: stubs.scanRootInfo },
    settings: { setScanRoot: stubs.setScanRoot },
    openDirectoryDialog: stubs.openDirectoryDialog,
    createDomain: stubs.createDomain,
  })
  return stubs
}

/** The import view scans on mount (it is its own wizard stage since first-run track 3). */
async function gotoImport(_user: ReturnType<typeof userEvent.setup>) {}

/** Text of the header's scan-root label. */
function shownRoot(): string {
  return screen.getByTestId('onboarding-scan-root').textContent ?? ''
}

describe('ProjectImport scan root', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('labels the root from scanRootInfo, not a hard-coded ~/Work', async () => {
    const user = userEvent.setup()
    stubWorkspace({ root: DEFAULT_ROOT })
    render(<ProjectImport onImported={() => {}} onBack={() => {}} />)

    await gotoImport(user)
    await waitFor(() => {
      expect(shownRoot()).toContain(DEFAULT_ROOT)
    })
    expect(screen.queryByText(/~[/\\]Work/)).toBeNull()
  })

  it('offers a folder picker that re-scans the chosen root and persists it', async () => {
    const user = userEvent.setup()
    const stubs = stubWorkspace({
      root: DEFAULT_ROOT,
      found: [],
      picked: '/picked',
    })
    // Default root is empty; the picked one has a project.
    stubs.scan.mockImplementation(async (params?: { root?: string }) =>
      params?.root === '/picked' ? [PROJECT] : [],
    )
    render(<ProjectImport onImported={() => {}} onBack={() => {}} />)
    await gotoImport(user)
    await screen.findByTestId('onboarding-empty')

    await user.click(screen.getByTestId('onboarding-change-folder'))

    // Scanned the picked root, showed its projects, and remembered the choice
    // so "+ Add project" and the next launch agree.
    await waitFor(() => {
      expect(screen.getByText('alpha')).toBeTruthy()
    })
    expect(stubs.scan).toHaveBeenCalledWith({ root: '/picked' })
    expect(stubs.setScanRoot).toHaveBeenCalledWith('/picked')
    expect(shownRoot()).toContain('/picked')
  })

  it('leaves the scan alone when the picker is cancelled', async () => {
    const user = userEvent.setup()
    const stubs = stubWorkspace({ found: [PROJECT], picked: null })
    render(<ProjectImport onImported={() => {}} onBack={() => {}} />)
    await gotoImport(user)
    await screen.findByText('alpha')

    await user.click(screen.getByTestId('onboarding-change-folder'))

    expect(stubs.setScanRoot).not.toHaveBeenCalled()
    expect(screen.getByText('alpha')).toBeTruthy()
  })

  it('says the folder is missing rather than "no projects found"', async () => {
    const user = userEvent.setup()
    stubWorkspace({ root: '/gone', exists: false, found: [] })
    render(<ProjectImport onImported={() => {}} onBack={() => {}} />)
    await gotoImport(user)

    const empty = await screen.findByTestId('onboarding-empty')
    expect(empty.textContent).toMatch(/doesn't exist/i)
    expect(empty.textContent).not.toMatch(/no folders with a project marker/i)
  })

  it('reports an empty-but-present folder as scanned', async () => {
    const user = userEvent.setup()
    stubWorkspace({ root: '/empty', exists: true, found: [] })
    render(<ProjectImport onImported={() => {}} onBack={() => {}} />)
    await gotoImport(user)

    const empty = await screen.findByTestId('onboarding-empty')
    expect(empty.textContent).toMatch(/no folders with a project marker/i)
    expect(empty.textContent).not.toMatch(/doesn't exist/i)
  })
})
