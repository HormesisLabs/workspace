import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'

/**
 * 446 (3a): Claude fires StopFailure INSTEAD of Stop when a turn ends on an API error ("Login expired", a sleep). The
 * REAL /api/accounts/stop-failure callback (evaluated from api-server.ts) told only account auto-switch, so a graph
 * node's turn read `running` until the reaper. It now also tells the graph runner, for the pane's own session only.
 */
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))

async function mount(graphAgentFailed: (paneId: string, error: string) => Promise<boolean>) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/accounts/stop-failure'")
  const end = source.indexOf('  // Agents may READ the automatic-move setting', start)
  // The route's lazy imports become a binding, so the real acceptStopFailure runs with stubbed auto-switch.
  const body = source.slice(start, end).replace(/await import\('([^']+)'\)/g, "await __import('$1')")
  const script = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const autoswitch = await import('./accounts/autoswitch')
  const onStopFailure = vi.fn(async () => {})
  let handle: (req: unknown, res: unknown) => Promise<void> = async () => {}
  const bindings = {
    app: { post: (_p: string, _auth: unknown, handler: typeof handle) => { handle = handler } }, requireAuth: () => {},
    __import: async (p: string) => p === './accounts/autoswitch' ? { acceptStopFailure: autoswitch.acceptStopFailure } : { autoSwitch: () => ({ onStopFailure }), scheduleAutoSwitchEvaluation: vi.fn() },
    tabStore: { findPaneBySessionId: (id: string) => (id === 'node-pane' || id === 'plain-pane' ? { leaf: { claudeSessionId: 'own-claude' } } : null) },
    ptyManager: { setAgentHookState: vi.fn() },
    logger: { warn: vi.fn() },
    graphAgentFailed,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  return {
    onStopFailure,
    post: async (b: Record<string, unknown>) => {
      const json = vi.fn().mockReturnThis()
      await handle({ body: b }, { json, status: vi.fn().mockReturnThis() })
      return json.mock.calls.at(-1)?.[0] as Record<string, unknown>
    },
  }
}

describe('446 3a: StopFailure reaches the graph runner', () => {
  it('a graph node\'s pane: the runner is told and the reply says so; auto-switch still hears it', async () => {
    const graphAgentFailed = vi.fn(async (paneId: string) => paneId === 'node-pane')
    const m = await mount(graphAgentFailed)
    expect(await m.post({ paneId: 'node-pane', sessionId: 'own-claude', error: 'authentication_failed' })).toEqual({ ok: true, accepted: true, graphNode: true })
    expect(graphAgentFailed).toHaveBeenCalledWith('node-pane', 'authentication_failed')
    expect(m.onStopFailure).toHaveBeenCalledWith('node-pane', 'authentication_failed')
  })

  it('a pane no run owns: auto-switch only, as before', async () => {
    const graphAgentFailed = vi.fn(async () => false)
    const m = await mount(graphAgentFailed)
    expect(await m.post({ paneId: 'plain-pane', sessionId: 'own-claude', error: 'rate_limit' })).toEqual({ ok: true, accepted: true })
    expect(m.onStopFailure).toHaveBeenCalled()
  })

  it('a failure from another Claude session in the pane (a nested claude) tells nobody', async () => {
    const graphAgentFailed = vi.fn(async () => true)
    const m = await mount(graphAgentFailed)
    expect(await m.post({ paneId: 'node-pane', sessionId: 'nested-claude', error: 'authentication_failed' })).toEqual({ ok: true, accepted: false })
    expect(graphAgentFailed).not.toHaveBeenCalled()
  })
})
