import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  saveComponent,
  listComponents,
  getComponent,
  deleteComponent,
  __setComponentStorePathForTest,
} from './component-store'

describe('component-store (Tools shelf)', () => {
  // The shelf is what turns one-shot generation into an accumulating,
  // per-user library — the moat. These tests lock its persistence +
  // keying (so "my SEO tracker" reliably round-trips and updates in place).

  let dir: string
  const ud = () => dir // unused (path is overridden) but matches the signature

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-comp-'))
    __setComponentStorePathForTest(join(dir, 'components.json'))
  })
  afterEach(() => {
    __setComponentStorePathForTest(null)
    rmSync(dir, { recursive: true, force: true })
  })

  it('saves + retrieves a named component', () => {
    saveComponent(ud, { domainId: 'd1', name: 'SEO Tracker', spec: { root: { type: 'text', text: 'x' } }, now: '2026-01-01T00:00:00Z' })
    const got = getComponent(ud, 'd1', 'SEO Tracker')
    expect(got).not.toBeNull()
    expect(got!.name).toBe('SEO Tracker')
    expect(got!.spec).toEqual({ root: { type: 'text', text: 'x' } })
  })

  it('keys case-insensitively (so "seo tracker" updates "SEO Tracker")', () => {
    saveComponent(ud, { domainId: 'd1', name: 'SEO Tracker', spec: { v: 1 }, now: 't1' })
    saveComponent(ud, { domainId: 'd1', name: 'seo tracker', spec: { v: 2 }, now: 't2' })
    expect(listComponents(ud, 'd1').length).toBe(1) // updated, not duplicated
    expect(getComponent(ud, 'd1', 'SEO TRACKER')!.spec).toEqual({ v: 2 })
  })

  it('preserves savedAt but bumps updatedAt on re-save', () => {
    saveComponent(ud, { domainId: null, name: 'a', spec: {}, now: '2026-01-01T00:00:00Z' })
    const updated = saveComponent(ud, { domainId: null, name: 'a', spec: {}, now: '2026-02-02T00:00:00Z' })
    expect(updated.savedAt).toBe('2026-01-01T00:00:00Z')
    expect(updated.updatedAt).toBe('2026-02-02T00:00:00Z')
  })

  it('scopes by project (d1 ≠ d2 ≠ global)', () => {
    saveComponent(ud, { domainId: 'd1', name: 'x', spec: {}, now: 't' })
    saveComponent(ud, { domainId: 'd2', name: 'x', spec: {}, now: 't' })
    saveComponent(ud, { domainId: null, name: 'x', spec: {}, now: 't' })
    expect(listComponents(ud, 'd1').length).toBe(1)
    expect(listComponents(ud, 'd2').length).toBe(1)
    expect(listComponents(ud, null).length).toBe(1)
    expect(listComponents(ud).length).toBe(3) // all
  })

  it('lists newest-updated first', () => {
    saveComponent(ud, { domainId: 'd1', name: 'old', spec: {}, now: '2026-01-01T00:00:00Z' })
    saveComponent(ud, { domainId: 'd1', name: 'new', spec: {}, now: '2026-03-01T00:00:00Z' })
    expect(listComponents(ud, 'd1').map((r) => r.name)).toEqual(['new', 'old'])
  })

  it('delete removes + reports existence', () => {
    saveComponent(ud, { domainId: 'd1', name: 'gone', spec: {}, now: 't' })
    expect(deleteComponent(ud, 'd1', 'gone')).toBe(true)
    expect(deleteComponent(ud, 'd1', 'gone')).toBe(false)
    expect(getComponent(ud, 'd1', 'gone')).toBeNull()
  })

  it('survives a corrupt store file (starts fresh, never throws)', () => {
    // Write garbage then save — should not throw, just reset.
    const p = join(dir, 'components.json')
    require('fs').writeFileSync(p, 'not json{{{')
    expect(() => saveComponent(ud, { domainId: 'd1', name: 'x', spec: {}, now: 't' })).not.toThrow()
    expect(getComponent(ud, 'd1', 'x')).not.toBeNull()
  })

  it('round-trips across separate load calls (real persistence)', () => {
    saveComponent(ud, { domainId: 'd1', name: 'persist', spec: { n: 42 }, now: 't' })
    // A fresh getComponent reads from disk, not memory — proves it persisted.
    expect(getComponent(ud, 'd1', 'persist')!.spec).toEqual({ n: 42 })
  })
})
