import { beforeEach, expect, it, vi } from 'vitest'

// 193: a finished sign-in closes its sign-in pane instead of leaving a shell
// running `claude` that the detection sweep could later promote to an agent.
const h = vi.hoisted(() => ({ onSignedIn: null as null | (() => void), closeSignInPanes: vi.fn(() => 1), clearSignInFor: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('../toast', () => ({ pushToast: () => {} }))
vi.mock('../tab-store', () => ({ tabStore: { closeSignInPanes: h.closeSignInPanes, clearSignInFor: h.clearSignInFor } }))
vi.mock('./signin-watch', () => ({ watchForSignIn: (o: { onSignedIn: () => void }) => { h.onSignedIn = o.onSignedIn; return () => {} } }))
vi.mock('./identity-host', () => ({ identityOf: () => ({ state: 'signed-in' }), signInProblem: () => null, effectiveDefaultId: () => 'acct_default_claude' }))

const { defaultWatchSignIn } = await import('./accounts-ipc')

beforeEach(() => { h.closeSignInPanes.mockClear(); h.clearSignInFor.mockClear() })

it('closes the account\'s sign-in panes when its sign-in completes', () => {
  defaultWatchSignIn({ id: 'acct_bbbbbbbb', label: 'Claude MAX2', provider: 'claude', configDir: '/cfg/b', createdAt: 1 })
  expect(h.onSignedIn).toBeTypeOf('function')
  h.onSignedIn!()
  expect(h.closeSignInPanes).toHaveBeenCalledWith('acct_bbbbbbbb')
})
