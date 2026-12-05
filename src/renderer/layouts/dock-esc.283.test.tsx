/**
 * 283 · Esc always reaches the focused terminal agent (founder, 1 Oct: "We're catching Escape from the terminal
 * directly, so I can't give Esc to Claude or Codex, which is wrong").
 *
 * A REAL xterm is opened inside the dock, and its onData is the PTY write (what TerminalPane wires to
 * window.workspace.writeTerminal). The dock's real useReturnToMap listener runs with the pane rows the app polls, in
 * every state 233/237 used to steal Esc in (idle, awaiting, monitoring, gone, the folder-trust question), for a Claude
 * and a Codex pane. Plain Esc must reach the PTY as ESC (\x1b) and the dock must stay; ⌘Esc (Ctrl+Esc off the Mac)
 * returns to the map and the agent never sees it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { Terminal } from '@xterm/xterm'
import { useHome } from '../lib/open-home'
import { useReturnToMap } from './HomeDockHeader'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'

const PANE = 'dock-pane'
type Row = { sessionId: string; tabId: string; paneId: string; projectId: null; projectName: null; title: string; state: string; dialog?: string; provider: string }
let rows: Row[] = []
let root: HTMLElement, term: Terminal, pty: string[]

const settle = () => act(async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); await new Promise<void>((r) => setTimeout(r, 5)) } })

beforeEach(() => {
  __resetAgentPaneStates()
  rows = []
  ;(window as unknown as { workspace: unknown }).workspace = { agentPanes: vi.fn(async () => rows), tabs: { onChange: () => () => {} } }
  useHome.setState({ open: true, bootDefault: false, terminal: { tabId: 't-dock', paneId: PANE, title: 'Mila' }, inspectionRequest: 0 })
  root = document.createElement('div'); root.setAttribute('data-home-dock', 'true')
  const host = document.createElement('div'); root.appendChild(host); document.body.appendChild(root)
  term = new Terminal({ cols: 40, rows: 6 })
  term.open(host)
  pty = []
  term.onData((d) => pty.push(d)) // TerminalPane: term.onData → window.workspace.writeTerminal(sessionId, data)
})
afterEach(() => { cleanup(); term.dispose(); root.remove(); __resetAgentPaneStates(); delete (window as unknown as { workspace?: unknown }).workspace })

function Hook() { useReturnToMap(); return null }
async function mount(row: Partial<Row> & { state: string; provider: string }) {
  rows = [{ sessionId: 's-dock', tabId: 't-dock', paneId: PANE, projectId: null, projectName: null, title: 'Mila', ...row }]
  render(<Hook />)
  await settle() // the 233 listener read the rows on mount: let that read land before the key
}
const key = (mods: Partial<KeyboardEventInit> = {}) => {
  const el = term.textarea!
  el.focus()
  const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true, ...mods } as KeyboardEventInit)
  el.dispatchEvent(ev)
  return ev
}
const docked = () => useHome.getState().terminal?.paneId === PANE
const mac = /Mac/i.test(navigator.platform || navigator.userAgent)

describe('283 · plain Esc in the docked terminal reaches the PTY, whatever the agent looks like', () => {
  const cases: Array<[string, string, string | undefined]> = []
  for (const provider of ['claude', 'codex']) for (const [state, dialog] of [['idle', undefined], ['awaiting', undefined], ['monitoring', undefined], ['gone', undefined], ['working', undefined], ['blocked', 'trust']] as const) cases.push([provider, state, dialog])
  it.each(cases)('%s · %s %s → ESC written to the PTY, the dock stays', async (provider, state, dialog) => {
    await mount({ provider, state, dialog })
    expect(term.textarea).toBeTruthy()
    expect(term.textarea!.closest('[data-home-dock] .xterm')).toBeTruthy()
    const ev = key()
    expect(ev.defaultPrevented && !pty.includes('\x1b') ? 'swallowed by the dock' : 'reached').toBe('reached')
    expect(pty).toEqual(['\x1b'])
    expect(docked()).toBe(true)
  })
})

describe('283 · ⌘Esc (Ctrl+Esc off the Mac) is the explicit way back', () => {
  it.each([['claude'], ['codex']])('%s: returns to the map; the agent never sees it', async (provider) => {
    await mount({ provider, state: 'working' })
    key(mac ? { metaKey: true } : { ctrlKey: true })
    expect(pty).toEqual([])
    expect(docked()).toBe(false)
    expect(useHome.getState().open).toBe(true)
  })
})
