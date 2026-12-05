import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  requestAgentSpawn,
  consumeAgentSpawn,
  AGENT_SPAWN_EVENT,
} from './spawn-request'

/**
 * The parked-request semantics are what make "open an agent in <folder>"
 * survive the project switch (the target grid mounts after the request is
 * made). Two invariants matter: a request is delivered to exactly ONE grid,
 * and only to the grid that owns its domain.
 */
describe('spawn-request', () => {
  beforeEach(() => {
    // Drain anything a previous test parked.
    consumeAgentSpawn('a')
    consumeAgentSpawn('b')
  })

  it('is consumed once — a second drain gets nothing', () => {
    requestAgentSpawn({ domainId: 'a', paneKind: 'claude' })
    expect(consumeAgentSpawn('a')).toMatchObject({ domainId: 'a', paneKind: 'claude' })
    expect(consumeAgentSpawn('a')).toBeNull()
  })

  it('is not delivered to a different project, and survives for its own', () => {
    requestAgentSpawn({ domainId: 'a', paneKind: 'claude' })
    // The wrong grid drains first (it mounted first) — must not steal it.
    expect(consumeAgentSpawn('b')).toBeNull()
    expect(consumeAgentSpawn('a')).not.toBeNull()
  })

  it('carries an optional subdirectory cwd', () => {
    requestAgentSpawn({ domainId: 'a', paneKind: 'codex', cwd: '/repo/packages/api' })
    expect(consumeAgentSpawn('a')).toMatchObject({
      paneKind: 'codex',
      cwd: '/repo/packages/api',
    })
  })

  it('notifies an already-mounted grid via the event', () => {
    const seen = vi.fn()
    window.addEventListener(AGENT_SPAWN_EVENT, seen)
    requestAgentSpawn({ domainId: 'a', paneKind: 'claude' })
    expect(seen).toHaveBeenCalledTimes(1)
    window.removeEventListener(AGENT_SPAWN_EVENT, seen)
    consumeAgentSpawn('a')
  })

  it('a newer request replaces an unconsumed older one', () => {
    requestAgentSpawn({ domainId: 'a', paneKind: 'claude' })
    requestAgentSpawn({ domainId: 'b', paneKind: 'shell' })
    expect(consumeAgentSpawn('a')).toBeNull()
    expect(consumeAgentSpawn('b')).toMatchObject({ paneKind: 'shell' })
  })
})
