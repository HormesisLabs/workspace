import { describe, it, expect, beforeEach } from 'vitest'
import { registerView, getView, listViews, type ViewPaneProps } from './registry'

const Dummy = (_props: ViewPaneProps) => null

describe('view registry', () => {
  // The registry is the dispatch table for paneKind='view'. ViewPaneSlot
  // looks up `getView(leaf.viewKind)` and either mounts the component or
  // shows an "unknown view" placeholder. A missing registration silently
  // becomes a broken pane.

  beforeEach(() => {
    // Vitest doesn't reset module state between tests — the registry is
    // a module-level Map. We can't `unregister`, but we CAN overwrite
    // entries with a fresh registration (the registry's hot-reload-
    // friendly semantic) and check listView results work correctly.
    // Tests below use unique kind names to avoid cross-contamination.
  })

  it('register / get round-trip', () => {
    registerView({
      kind: 'test-registry-a',
      displayName: 'Test A',
      component: Dummy,
      initialState: () => ({ x: 1 }),
    })
    const got = getView('test-registry-a')
    expect(got).toBeDefined()
    expect(got?.kind).toBe('test-registry-a')
    expect(got?.displayName).toBe('Test A')
    expect(got?.initialState()).toEqual({ x: 1 })
  })

  it('getView returns undefined for unknown kinds', () => {
    expect(getView('absolutely-not-registered')).toBeUndefined()
  })

  it('listViews includes every registered kind', () => {
    registerView({
      kind: 'test-registry-b',
      displayName: 'Test B',
      component: Dummy,
      initialState: () => ({}),
    })
    const kinds = listViews().map((r) => r.kind)
    expect(kinds).toContain('test-registry-b')
  })

  it('last registration wins (hot-reload-friendly)', () => {
    // HMR re-imports a view file and re-runs `registerView` with the
    // same kind. The registry must accept the second registration so
    // dev-mode edits land without restarting Electron.
    registerView({
      kind: 'test-registry-c',
      displayName: 'old',
      component: Dummy,
      initialState: () => ({ v: 1 }),
    })
    registerView({
      kind: 'test-registry-c',
      displayName: 'new',
      component: Dummy,
      initialState: () => ({ v: 2 }),
    })
    const r = getView('test-registry-c')
    expect(r?.displayName).toBe('new')
    expect(r?.initialState()).toEqual({ v: 2 })
  })

  it('initialState is a factory (returns fresh objects per call)', () => {
    registerView({
      kind: 'test-registry-d',
      displayName: 'd',
      component: Dummy,
      initialState: () => ({ items: [] }),
    })
    const r = getView('test-registry-d')!
    const a = r.initialState()
    const b = r.initialState()
    expect(a).not.toBe(b)
    // Mutating one must not affect the other — proves the factory
    // didn't bake in a shared default object.
    ;(a.items as unknown[]).push('x')
    expect((b.items as unknown[]).length).toBe(0)
  })
})
