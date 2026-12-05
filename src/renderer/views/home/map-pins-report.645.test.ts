/** 645 r2 (review): Home's pins live in the renderer's localStorage, the Archived tier in main. The renderer reports every
 *  pinned pane ("Keep visible" and the Inspector's pin or lock on an agent card) at start and on each change. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishHomeConstraints } from './constraints-store'
import { KEEP_VISIBLE_KEY, mapPinnedPaneIds, reportMapPins, startMapPinsReport } from './map-pins-report'

describe('645 r2 · Home pins reach the Archived tier', () => {
  const sent: string[][] = []
  beforeEach(() => {
    sent.length = 0
    localStorage.clear()
    publishHomeConstraints({ pinned: [], locked: [] })
    ;(window as unknown as { workspace: unknown }).workspace = { tabs: { reportMapPins: vi.fn(async (ids: string[]) => { sent.push(ids); return { ok: true, pinned: ids.length } }) } }
  })
  afterEach(() => { delete (window as unknown as { workspace?: unknown }).workspace })

  it('the pinned panes are the Keep-visible list plus every pane:<id> pin or lock; containers and junk are not panes', () => {
    expect(mapPinnedPaneIds(['p-1', 7, '', 'p-2'], ['pane:p-3', 'project:birdbite', 'group:birdbite::Lead', 'pane:', 'pane:p-1']).sort()).toEqual(['p-1', 'p-2', 'p-3'])
    expect(mapPinnedPaneIds('not a list', [])).toEqual([])
  })

  it('reports at start (an empty list too: main then knows), on a Keep-visible change, and on an Inspector pin; not again when nothing changed', () => {
    const stop = startMapPinsReport()
    expect(sent.at(-1)).toEqual([])
    localStorage.setItem(KEEP_VISIBLE_KEY, JSON.stringify(['will-lead']))
    reportMapPins()
    expect(sent.at(-1)).toEqual(['will-lead'])
    const n = sent.length
    reportMapPins()
    expect(sent.length).toBe(n)
    publishHomeConstraints({ pinned: ['pane:norah', 'project:hw'] })
    expect(sent.at(-1)).toEqual(['norah', 'will-lead'])
    publishHomeConstraints({ locked: ['pane:quill'] })
    expect(sent.at(-1)).toEqual(['norah', 'quill', 'will-lead'])
    stop()
  })
})
