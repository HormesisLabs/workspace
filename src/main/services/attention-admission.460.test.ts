import { expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
import { completedCodexCommands } from './codex-command-completion'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AttentionMetrics, openAttentionMetrics } from './attention-metrics'
import { ATTENTION_DEFAULTS, decideAttention } from '../../shared/attention-policy'
import { laneNoticeAudience } from '../../shared/lanes'
it('460: a preference cannot turn routine status into human authority', () => {
  const result = decideAttention({ class: 'routine', source: {} }, { ...ATTENTION_DEFAULTS, rules: [{ id: 'old', channel: 'now', match: { class: 'routine' }, createdAt: 1, hits: 0 }] }, 100)
  expect(result.channel).toBe('board')
})
it('460: automatic lanes belong to leads and docs targets have no notices', () => {
  expect(laneNoticeAudience({ auto: true })).toBe('lead')
  expect(laneNoticeAudience({ target: 'refs/heads/docs/plan' })).toBe('none')
  expect(laneNoticeAudience({ target: 'main' })).toBe('human')
})
it('460: native completion requires session, exact call and turn; prose and other invocations cannot settle it', () => {
  const row = (type: string, payload: unknown) => JSON.stringify({ type, payload, timestamp: '2026-10-22T12:00:00Z' })
  const prefix = [row('session_meta', { id: 's' }), row('turn_context', { turn_id: 't' }), row('event_msg', { type: 'exec_command_begin', call_id: 'a', command: 'rg test', cwd: '/tmp' })]
  const good = [...prefix, row('event_msg', { type: 'exec_command_end', call_id: 'a' })].join('\n')
  expect(completedCodexCommands(good, 's')).toMatchObject([{ id: 'a', turn: 't' }])
  expect(completedCodexCommands(good, 'other')).toEqual([])
  expect(completedCodexCommands([...prefix, row('event_msg', { type: 'exec_command_end', call_id: 'b' })].join('\n'), 's')).toEqual([])
  expect(completedCodexCommands([...prefix, row('turn_context', { turn_id: 'next' }), row('event_msg', { type: 'exec_command_end', call_id: 'a' })].join('\n'), 's')).toEqual([])
})
it('460: shown counts deduplicate across restart, quiet routing stays separate, events expire', () => {
  let now = 100000000
  const journal: Parameters<AttentionMetrics['record']>[0][] = []
  const m = new AttentionMetrics(() => now, [], e => journal.push(e))
  const event = { kind: 'shown' as const, key: 'exact-action', source: 'native', rule: 'human:native', channel: 'now' as const }
  m.record(event); m.record(event)
  m.record({ ...event, kind: 'routed', channel: 'board' })
  expect(m.stats()).toMatchObject({ interrupts: 1, channels: { board: 1 }, bySource: { native: 1 } })
  const restarted = new AttentionMetrics(() => now, journal as never)
  restarted.record(event)
  expect(restarted.stats().interrupts).toBe(1)
  now += 86400001
  expect(restarted.stats().interrupts).toBe(0)
})
it('460: class alone cannot admit even a permission or judge item', () => {
  for (const cls of ['permission', 'judge', 'escalation'] as const) {
    expect(decideAttention({ class: cls, source: {} }, ATTENTION_DEFAULTS, 100).channel).toBe('board')
  }
})
it('460: a new action can reuse a pane key after the previous action closed', () => {
  const m = new AttentionMetrics(() => 100000000)
  const event = { kind: 'shown' as const, key: 'pane:p', source: 'native', rule: 'human:native', channel: 'now' as const }
  m.record(event)
  m.record({ ...event, kind: 'closed' })
  m.record(event)
  expect(m.stats().interrupts).toBe(2)
})
it('460: failed durable audit is visible and leaves an in-memory trace', () => {
  const m = new AttentionMetrics(() => 100000000, [], () => { throw new Error('disk full') })
  m.record({ kind: 'shown', key: 'k', source: 'native', rule: 'human:native' })
  expect(m.stats()).toMatchObject({ interrupts: 1, auditError: true })
})

it('460: daily audit survives a process restart and cleans only its expired partitions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attention-460-'))
  try {
    const now = () => Date.parse('2026-10-22T12:00:00Z')
    writeFileSync(join(dir, 'interrupts-2026-10-01.jsonl'), '')
    writeFileSync(join(dir, 'keep-me.txt'), 'unrelated')
    const first = openAttentionMetrics(dir, now)
    first.record({ kind: 'shown', key: 'exact-call', source: 'native', rule: 'permission', admission: 'human:native-permission', channel: 'now' })
    const second = openAttentionMetrics(dir, now)
    expect(second.stats().interrupts).toBe(1)
    expect(JSON.parse(readFileSync(join(dir, 'interrupts-2026-10-22.jsonl'), 'utf8'))).toMatchObject({ admission: 'human:native-permission', key: 'exact-call' })
    expect(readdirSync(dir).sort()).toEqual(['interrupts-2026-10-22.jsonl', 'keep-me.txt'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
