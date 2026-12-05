import { describe, it, expect, beforeEach } from 'vitest'
import { useToolShelfStore } from './toolShelfStore'

const named = (name: string) => ({ name, root: { type: 'text', text: 'hi' } })

describe('toolShelfStore', () => {
  beforeEach(() => {
    // Fresh store + storage per test (the store hydrates from localStorage on
    // import, so isolate to keep assertions deterministic).
    try {
      localStorage.clear()
    } catch {
      /* jsdom always has localStorage; guard anyway */
    }
    useToolShelfStore.setState({ tools: {} })
  })

  it('remembers a named spec, keyed by name', () => {
    useToolShelfStore.getState().remember(named('Deploy panel'), 'sess-1')
    const tools = useToolShelfStore.getState().tools
    expect(Object.keys(tools)).toEqual(['Deploy panel'])
    expect(tools['Deploy panel'].agentSession).toBe('sess-1')
  })

  it('ignores an unnamed spec (not a reusable tool)', () => {
    useToolShelfStore.getState().remember({ root: { type: 'text', text: 'hi' } })
    expect(Object.keys(useToolShelfStore.getState().tools)).toHaveLength(0)
  })

  it('ignores an invalid spec without throwing', () => {
    useToolShelfStore.getState().remember(null)
    useToolShelfStore.getState().remember({ name: 'X' }) // no root → invalid
    expect(Object.keys(useToolShelfStore.getState().tools)).toHaveLength(0)
  })

  it('upsert by name preserves the prior agent binding when none is supplied', () => {
    const store = useToolShelfStore.getState()
    store.remember(named('Panel'), 'sess-1')
    // Re-author with no session (e.g. reopened from the shelf) — keep sess-1.
    store.remember(named('Panel'))
    expect(useToolShelfStore.getState().tools['Panel'].agentSession).toBe('sess-1')
    // A fresh session overrides.
    store.remember(named('Panel'), 'sess-2')
    expect(useToolShelfStore.getState().tools['Panel'].agentSession).toBe('sess-2')
  })

  it('forget removes a tool and persists the removal', () => {
    const store = useToolShelfStore.getState()
    store.remember(named('A'), 'x')
    store.remember(named('B'), 'y')
    store.forget('A')
    expect(Object.keys(useToolShelfStore.getState().tools)).toEqual(['B'])
    // Persisted to localStorage.
    expect(localStorage.getItem('hw.toolShelf.v1')).toContain('"B"')
    expect(localStorage.getItem('hw.toolShelf.v1')).not.toContain('"A"')
  })
})
