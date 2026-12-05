import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * subagent-tree reader tests. We stand up a real on-disk fixture matching
 * Claude Code's layout (<slug>/<sessionId>/subagents/agent-*.{jsonl,meta.json})
 * and stub `conversation-tail` so `resolveConversationPath` points at our
 * fixture parent and `readConversation` returns a parent transcript with a
 * tool_result for exactly one subagent (the "done" one).
 */

const { fixture } = vi.hoisted(() => ({
  fixture: { parentPath: '' as string, lines: [] as string[] },
}))

vi.mock('./conversation-tail', () => ({
  resolveConversationPath: async () => fixture.parentPath || null,
  readConversation: async () =>
    fixture.parentPath
      ? { lines: fixture.lines, mtimeMs: 0, sizeBytes: 0, truncated: false }
      : null,
}))

vi.mock('./logger', () => ({
  getLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}))

import { readSubagentTree } from './subagent-tree'

const SESSION = 'sess-1234'
let root = ''

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'subagent-test-'))
  const slug = join(root, 'C--slug')
  const subDir = join(slug, SESSION, 'subagents')
  await mkdir(subDir, { recursive: true })

  fixture.parentPath = join(slug, `${SESSION}.jsonl`)
  // Parent transcript: one line whose tool_result marks toolu_DONE finished.
  await writeFile(fixture.parentPath, '')
  fixture.lines = [
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_DONE' }] },
    }),
  ]

  // Done subagent — its trajectory ends on an assistant end_turn (2 lines).
  await writeFile(
    join(subDir, 'agent-aaa.meta.json'),
    JSON.stringify({ agentType: 'Explore', description: 'find code', toolUseId: 'toolu_DONE', spawnDepth: 1 }),
  )
  await writeFile(
    join(subDir, 'agent-aaa.jsonl'),
    [
      JSON.stringify({ type: 'user', message: { content: 'go' } }),
      JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }),
    ].join('\n') + '\n',
  )

  // Running subagent — last entry is mid-loop (a tool_use it just emitted +
  // the tool_result it's about to consume), so NOT done (3 lines).
  await writeFile(
    join(subDir, 'agent-bbb.meta.json'),
    JSON.stringify({ agentType: 'Plan', description: 'design it', toolUseId: 'toolu_RUN', spawnDepth: 1 }),
  )
  await writeFile(
    join(subDir, 'agent-bbb.jsonl'),
    [
      JSON.stringify({ type: 'user', message: { content: 'go' } }),
      JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Read' }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x' }] } }),
    ].join('\n') + '\n',
  )
})

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

describe('readSubagentTree', () => {
  it('reads meta sidecars, derives status from the parent tool_result, counts lines', async () => {
    const tree = await readSubagentTree({ sessionId: SESSION })
    expect(tree.subagents).toHaveLength(2)

    const explore = tree.subagents.find((n) => n.label === 'Explore')!
    expect(explore.status).toBe('done')
    expect(explore.messageCount).toBe(2)
    expect(explore.description).toBe('find code')
    expect(explore.agentId).toBe('aaa')

    const plan = tree.subagents.find((n) => n.label === 'Plan')!
    expect(plan.status).toBe('running')
    expect(plan.messageCount).toBe(3)
  })

  it('sorts running subagents ahead of done ones', async () => {
    const tree = await readSubagentTree({ sessionId: SESSION })
    expect(tree.subagents[0].label).toBe('Plan') // running floats to the top
  })

  it('returns an empty tree when the session has no subagents dir', async () => {
    fixture.parentPath = join(root, 'C--slug', 'other-session.jsonl')
    const tree = await readSubagentTree({ sessionId: 'other-session' })
    expect(tree.subagents).toEqual([])
    // restore for any later test ordering
    fixture.parentPath = join(root, 'C--slug', `${SESSION}.jsonl`)
  })

  it('returns an empty tree for an empty sessionId', async () => {
    const tree = await readSubagentTree({ sessionId: '' })
    expect(tree.subagents).toEqual([])
  })
})
