import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, writeFile, appendFile, rename, rm, open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ActivityParser } from './parser'
import { ActivityTail, READ_BUDGET, RECORD_LIMIT } from './tail'
import { AgentActivityService } from './index'

const claude = (type: string, content: unknown[], sessionId = 's') => JSON.stringify({ type, sessionId, message: { content } }) + '\n'
const start = (id = 'a', input: unknown = { file_path: '/tmp/é.ts' }) => claude('assistant', [{ type: 'tool_use', id, name: 'Read', input }])
const end = (id = 'a', is_error = false) => claude('user', [{ type: 'tool_result', tool_use_id: id, is_error }])
const codex = (payload: unknown) => JSON.stringify({ type: 'response_item', payload })
const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(p => rm(p, { recursive: true, force: true }))) })
async function fixture(data: string | Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'activity-')); dirs.push(dir)
  const path = join(dir, 's.jsonl'); await writeFile(path, data)
  const parser = new ActivityParser('claude', 's'); const tail = new ActivityTail(parser)
  return { path, parser, tail }
}
describe('native tool correlation', () => {
  it('keeps parallel calls and same-name tools distinct, deduplicates, requires matching results', () => {
    const p = new ActivityParser('claude', 's')
    p.ingest(start('a')); p.ingest(start('b')); p.ingest(start('a'))
    expect(p.active.map(x => x.toolId)).toEqual(['a', 'b'])
    p.ingest(end('missing')); expect(p.latest?.toolId).toBe('b')
    p.ingest(end('a', true)); expect(p.latest?.status).toBe('error')
    p.ingest(end('a')); expect(p.latest?.status).toBe('error')
    expect(p.active.map(x => x.toolId)).toEqual(['b'])
    p.ingest(end('b')); expect(p.latest).toMatchObject({ status: 'completed', sessionId: 's', evidenceSource: 'claude-jsonl' })
  })
  it.each(['function', 'custom_tool'])('reads Codex %s calls, ignoring call status until an actual output', (kind) => {
    const p = new ActivityParser('codex', 's')
    p.ingest(codex({ type: `${kind}_call`, call_id: 'c', name: 'exec', status: 'completed', arguments: '{"command":"pwd"}', input: 'pwd' }))
    expect(p.latest).toMatchObject({ status: 'started', toolId: 'c', summary: 'pwd' })
    p.ingest(codex({ type: `${kind}_call_output`, call_id: 'c', output: '{"metadata":{"exit_code":1}}' }))
    expect(p.latest).toMatchObject({ status: 'error', evidenceSource: 'codex-rollout' })
  })
  it('does not infer failure from opaque prose or completion from a message', () => {
    const p = new ActivityParser('codex', 's')
    p.ingest(codex({ type: 'function_call', call_id: 'c', name: 'exec', arguments: '{}' }))
    p.ingest(codex({ type: 'message', role: 'assistant', content: 'done' }))
    expect(p.latest?.status).toBe('started')
    p.ingest(codex({ type: 'function_call_output', call_id: 'c', output: 'example: error' }))
    expect(p.latest?.status).toBe('completed')
  })
  it('rejects malformed, foreign, sidechain and oversized IDs; bounds display and retained state', () => {
    const p = new ActivityParser('claude', 's')
    for (const line of ['nope', 'null', '{}', start('x'.repeat(513)), start().replace('"s"', '"foreign"'), start().replace('"type":', '"isSidechain":true,"type":')]) p.ingest(line)
    expect(p.latest).toBeNull()
    p.ingest(start('a', { command: '\u001b' + 'x'.repeat(2000) }))
    expect(p.latest?.summary).toHaveLength(240); expect(p.latest?.summary).not.toContain('\u001b')
    for (let i = 0; i < 1100; i++) p.ingest(start(String(i)))
    expect(p.active).toHaveLength(128)
    p.ingest(end('a')); expect(p.latest?.status).toBe('started')
  })
})
describe('bounded incremental JSONL', () => {
  it('retains partial UTF-8 and JSON records across polls without replay', async () => {
    const bytes = Buffer.from(start()); const split = bytes.indexOf(Buffer.from('é')) + 1
    const { path, parser, tail } = await fixture(bytes.subarray(0, split))
    await tail.poll(path); expect(parser.latest).toBeNull()
    await appendFile(path, bytes.subarray(split)); await tail.poll(path)
    expect(parser.latest?.summary).toBe('/tmp/é.ts')
    const latest = parser.latest; await tail.poll(path); expect(parser.latest).toBe(latest)
    await appendFile(path, end()); await tail.poll(path); expect(parser.latest?.status).toBe('completed')
  })
  it('initially tails large sparse files and skips giant records through their newline', async () => {
    const { path, parser, tail } = await fixture('')
    const file = await open(path, 'w'); await file.truncate(32 * 1024 * 1024); await file.close()
    await appendFile(path, '\n' + start()); await tail.poll(path)
    expect(tail.historyLimited).toBe(true); expect(parser.latest?.toolId).toBe('a')
    await appendFile(path, 'x'.repeat(RECORD_LIMIT * 2) + '\n' + start('b'))
    await tail.poll(path); await tail.poll(path); await tail.poll(path)
    expect(parser.latest?.toolId).toBe('b')
  })
  it('catches inode rotation, truncation, same-size rewrite and larger prefix rewrite', async () => {
    const { path, parser, tail } = await fixture(start('a'))
    await tail.poll(path)
    await writeFile(path + '.new', start('b')); await rename(path + '.new', path); await tail.poll(path)
    expect(parser.latest?.toolId).toBe('b'); expect(parser.active).toHaveLength(1)
    await writeFile(path, start('c')); await tail.poll(path); expect(parser.latest?.toolId).toBe('c')
    await writeFile(path, start('d') + end('d')); await tail.poll(path); expect(parser.latest?.status).toBe('completed')
    await writeFile(path, '\n'); await tail.poll(path); expect(parser.latest).toBeNull()
  })
  it('caps each delta and tolerates malformed records between valid events', async () => {
    const { path, parser, tail } = await fixture(start())
    await tail.poll(path)
    await appendFile(path, '\n'.repeat(READ_BUDGET) + 'bad json\n' + end())
    await tail.poll(path); expect(parser.latest?.status).toBe('started')
    await tail.poll(path); expect(parser.latest?.status).toBe('completed')
  })
})
it('batches duplicate panes, caches path/read work and never guesses unresolved session identity', async () => {
  const { path } = await fixture(start())
  let resolved = 0
  const service = new AgentActivityService(async () => { resolved++; return path })
  const pane = { sessionId: 'pty', kind: 'claude' as const, claudeSessionId: 's', codexSessionId: null, cwd: '/tmp' }
  const panes = [pane, { ...pane, sessionId: 'pty2' }, { ...pane, sessionId: 'unknown', claudeSessionId: null }]
  const [a, b] = await Promise.all([service.poll(panes), service.poll(panes)])
  expect(resolved).toBe(1)
  expect(a.get('pty')?.latest?.sessionId).toBe('s')
  expect(a.get('pty2')).toEqual(a.get('pty')); expect(b.get('pty')).toEqual(a.get('pty'))
  expect(a.get('unknown')?.availability).toBe('unresolved-session')
  await service.poll([]); await service.poll([pane]); expect(resolved).toBe(2)
})
