import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, appendFile, mkdir, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { codexPromptsFromRolloutLine, transcriptTargetForPane, watchCodexRollout } from './agent-receipt'

// Exercise the real resolver with a test-owned provider root, never ~/.codex.
const providerRoot = vi.hoisted(() => ({ path: '' }))
vi.mock('./codex-discovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./codex-discovery')>()
  return { ...actual, resolveCodexRolloutPath: (path: string | undefined, id: string) => {
    if (!providerRoot.path) throw new Error('Test provider root was not initialized')
    return actual.resolveCodexRolloutPath(path, id, providerRoot.path)
  } }
})

/** A rollout record as codex-cli 0.155.1 writes it. */
const itemCompleted = (text: string, at = new Date().toISOString()): string =>
  JSON.stringify({
    timestamp: at,
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item: { type: 'UserMessage', id: 'x', content: [{ type: 'text', text, text_elements: [] }] },
    },
  })

const responseItem = (text: string, at = new Date().toISOString()): string =>
  JSON.stringify({
    timestamp: at,
    type: 'response_item',
    payload: { type: 'message', id: 'm', role: 'user', content: [{ type: 'input_text', text }] },
  })

/** The same record as a build that writes no `timestamp` field emits it. */
const undated = (text: string): string =>
  JSON.stringify({
    type: 'response_item',
    payload: { type: 'message', id: 'm', role: 'user', content: [{ type: 'input_text', text }] },
  })

/** …and as one that writes an epoch number instead of an ISO string. */
const epochDated = (text: string, atMs: number, unit: 'ms' | 's' = 'ms'): string =>
  JSON.stringify({
    timestamp: unit === 'ms' ? atMs : Math.floor(atMs / 1000),
    type: 'response_item',
    payload: { type: 'message', id: 'm', role: 'user', content: [{ type: 'input_text', text }] },
  })

const SESSION = '00000000-0000-4000-8000-000000000186'

const scratchDirs: string[] = []
beforeEach(async () => { providerRoot.path = await mkdtemp(join(tmpdir(), 'receipt-provider-')); scratchDirs.push(providerRoot.path) })
afterEach(async () => { await Promise.all(scratchDirs.splice(0).map(p => rm(p, {recursive:true,force:true}))) })

async function rolloutDir(session: string = SESSION): Promise<{ base: string; file: string }> {
  const base = await mkdtemp(join(tmpdir(), 'codex-rollout-'))
  scratchDirs.push(base)
  const day = join(base, '2026', '09', '20')
  await mkdir(day, { recursive: true })
  return { base, file: join(day, `rollout-2026-09-20T09-37-18-${session}.jsonl`) }
}

/** Every disk fixture is an actual root rollout; replacement/replay tests
 * retain identity so their negative results exercise the receipt guard. */
const rootMeta = (id: string) => JSON.stringify({type:'session_meta',payload:{id,source:'cli',cwd:'/fixture'}}) + '\n'
async function writeRollout(file: string, records: string): Promise<void> {
  const id = file.match(/([0-9a-f-]{36})\.jsonl$/)?.[1]
  if (!id) throw new Error('Fixture rollout filename needs a synthetic UUID')
  await writeFile(file, rootMeta(id) + records)
}

/** Synthetic IDs and an explicit provider root keep missing-file resolution
 * independent of every developer's real session store. */
const unresolvableSession = (): string =>
  `00000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`

describe('codexPromptsFromRolloutLine', () => {
  it('reads a submitted prompt from the item_completed UserMessage record', () => {
    expect(codexPromptsFromRolloutLine(itemCompleted('reply with exactly: pong'))).toEqual([
      { text: 'reply with exactly: pong', at: expect.any(Number) },
    ])
  })

  it('reads the response_item form too, so an older CLI still has a receipt', () => {
    expect(codexPromptsFromRolloutLine(responseItem('Review the diff'))[0].text).toBe('Review the diff')
  })

  it("ignores Codex's synthetic user records, which must never confirm a brief", () => {
    // Real records from a 0.155.1 rollout: the CLI injects these as role=user
    // before the human's first word.
    expect(codexPromptsFromRolloutLine(responseItem('<recommended_plugins>\nHere is a list…\n</recommended_plugins>'))).toEqual([])
    expect(codexPromptsFromRolloutLine(responseItem('<skills_instructions>\n## Skills\n</skills_instructions>'))).toEqual([])
    expect(codexPromptsFromRolloutLine(responseItem('<environment_context>cwd=/tmp</environment_context>'))).toEqual([])
  })

  it('dates a record whose timestamp is an epoch NUMBER, not only an ISO string', () => {
    // The response_item branch exists for builds other than this machine's, and
    // those are the ones likely to spell the time as a number. A record the
    // parser reads but cannot date falls out of the replay guard entirely.
    const ms = Date.UTC(2026, 8, 20, 12, 0, 0)
    expect(codexPromptsFromRolloutLine(epochDated('hello', ms))[0].at).toBe(ms)
    expect(codexPromptsFromRolloutLine(epochDated('hello', ms, 's'))[0].at).toBe(ms)
    expect(codexPromptsFromRolloutLine(JSON.stringify({ timestamp: String(ms), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] } }))[0].at).toBe(ms)
  })

  it('reports at: null only when there is genuinely no time to read', () => {
    expect(codexPromptsFromRolloutLine(undated('hello'))[0].at).toBeNull()
    expect(codexPromptsFromRolloutLine(JSON.stringify({ timestamp: 'not a date', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] } }))[0].at).toBeNull()
  })

  it('ignores assistant messages, lifecycle events and malformed lines', () => {
    const assistant = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'pong' }] } })
    expect(codexPromptsFromRolloutLine(assistant)).toEqual([])
    expect(codexPromptsFromRolloutLine(JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'pong' } }))).toEqual([])
    expect(codexPromptsFromRolloutLine('{not json')).toEqual([])
    expect(codexPromptsFromRolloutLine('')).toEqual([])
  })
})

describe('watchCodexRollout', () => {
  it('confirms a brief that reaches the Codex agent', async () => {
    const { base, file } = await rolloutDir()
    await writeRollout(file, '')
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    const brief = 'Read tmp/next177/BRIEF.md and review the patch.'
    const pending = watch.confirm(brief, { timeoutMs: 2_000, pollMs: 20 })
    await appendFile(file, `${itemCompleted(brief)}\n`)
    await expect(pending).resolves.toMatchObject({ status: 'confirmed', receivedChars: brief.length })
    expect(base).toBeTruthy()
  })

  it('reports FAILURE when the brief never lands — the 15:22 case that reported success', async () => {
    const { file } = await rolloutDir()
    await writeRollout(file, '')
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    // The pane keeps living — another prompt even lands — but not ours.
    await appendFile(file, `${itemCompleted('something else entirely from the human')}\n`)
    await expect(watch.confirm('Review 177 and reply with a VERDICT line.', { timeoutMs: 200, pollMs: 20 })).resolves.toMatchObject({
      status: 'unconfirmed',
    })
  })

  it('reports a TRUNCATED brief as a mismatch, so it is resent rather than silently lost', async () => {
    const { file } = await rolloutDir()
    await writeRollout(file, '')
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    const brief = 'Read tmp/next177/BRIEF-codex-delivery.md and review the patch end to end, then reply.'
    await appendFile(file, `${itemCompleted(brief.slice(-40))}\n`)
    await expect(watch.confirm(brief, { timeoutMs: 300, pollMs: 20 })).resolves.toMatchObject({
      status: 'mismatch', receivedChars: 40, sentChars: brief.length,
    })
  })

  it('never confirms from a REPLAYED prompt written before the watch opened', async () => {
    const { file } = await rolloutDir()
    const brief = 'Round 2: re-review the patch against the round-1 findings.'
    const old = itemCompleted(brief, new Date(Date.now() - 60 * 60_000).toISOString())
    // Open the watch on a LONGER file, then shrink it: the reader sees
    // size < offset and re-reads from byte 0, exactly as it does when `codex
    // resume` moves the rollout under it. The old prompt is then read as new
    // bytes, and only its own timestamp keeps it from confirming.
    await writeRollout(file, `${old}\n${old}\n${old}\n`)
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    await writeRollout(file, `${old}\n`)
    await expect(watch.confirm(brief, { timeoutMs: 200, pollMs: 20 })).resolves.toMatchObject({ status: 'unconfirmed', reason: 'the brief did not appear in the Codex rollout in time' })
  })

  it('never confirms an UNDATED prompt read from bytes that were already on disk', async () => {
    // the agent's probe, round 1. A watch opened on a rollout that does not exist
    // yet reads the file whole when it appears; a record with no timestamp gets
    // past the replay guard because that guard only fires on `at !== null`. One
    // re-sent identical brief — and our harness re-sends verbatim lines — then
    // confirms a delivery the agent never saw. That is the whole fault this lane
    // exists to remove, so it must not be reachable by a second route.
    const session = unresolvableSession()
    const { file } = await rolloutDir(session)
    const brief = 'Round 2: re-review the patch against the round-1 findings.'
    const watch = await watchCodexRollout({ codexSessionId: session, rolloutPath: file })
    await writeRollout(file, `${undated(brief)}\n`)
    await expect(watch.confirm(brief, { timeoutMs: 300, pollMs: 20 })).resolves.toMatchObject({ status: 'unconfirmed', reason: 'the brief did not appear in the Codex rollout in time' })
  })

  it('never confirms an UNDATED prompt after the rollout is replaced under it', async () => {
    // The same hole by the other byte-0 route: `codex resume` re-resolving onto
    // a file we then read from the start.
    const { file } = await rolloutDir()
    const brief = 'Read the brief and reply with a VERDICT line.'
    await writeRollout(file, `${undated(brief)}\n${undated(brief)}\n${undated(brief)}\n`)
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    await writeRollout(file, `${undated(brief)}\n`)
    await expect(watch.confirm(brief, { timeoutMs: 300, pollMs: 20 })).resolves.toMatchObject({ status: 'unconfirmed', reason: 'the brief did not appear in the Codex rollout in time' })
  })

  it('still confirms an UNDATED prompt APPENDED to a rollout that existed when the watch opened', async () => {
    // The guard closes the replay route without closing delivery: these bytes
    // cannot predate us, because we anchored past everything that was there.
    const { file } = await rolloutDir()
    await writeRollout(file, '')
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    const brief = 'Read tmp/next177/BRIEF.md and review the patch.'
    const pending = watch.confirm(brief, { timeoutMs: 2_000, pollMs: 20 })
    await appendFile(file, `${undated(brief)}\n`)
    await expect(pending).resolves.toMatchObject({ status: 'confirmed', receivedChars: brief.length })
  })

  it('confirms an UNDATED prompt written AFTER a late rollout has been read to its end', async () => {
    // Otherwise a build that writes no timestamps could never confirm a first
    // delivery to a freshly spawned pane — the rollout always appears late
    // there. Untrusted is the pre-existing content, not the file forever.
    const session = unresolvableSession()
    const { file } = await rolloutDir(session)
    const brief = 'Second brief, after the pane came up.'
    const watch = await watchCodexRollout({ codexSessionId: session, rolloutPath: file })
    await writeRollout(file, `${undated('an older prompt from the human')}\n`)
    const pending = watch.confirm(brief, { timeoutMs: 3_000, pollMs: 20 })
    await new Promise((r) => setTimeout(r, 120)) // let the whole-file read land
    await appendFile(file, `${undated(brief)}\n`)
    await expect(pending).resolves.toMatchObject({ status: 'confirmed', receivedChars: brief.length })
  })

  it('rejects a REPLAYED prompt dated with an epoch number, the same as an ISO one', async () => {
    const { file } = await rolloutDir()
    const brief = 'Round 2: re-review the patch against the round-1 findings.'
    const old = epochDated(brief, Date.now() - 60 * 60_000)
    await writeRollout(file, `${old}\n${old}\n${old}\n`)
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    await writeRollout(file, `${old}\n`)
    await expect(watch.confirm(brief, { timeoutMs: 200, pollMs: 20 })).resolves.toMatchObject({ status: 'unconfirmed', reason: 'the brief did not appear in the Codex rollout in time' })
  })

  it.each(['missing-meta', 'guardian', 'wrong-session'])('never confirms from a %s rollout', async kind => {
    const {file} = await rolloutDir()
    const meta = kind === 'missing-meta' ? '' : JSON.stringify({type:'session_meta',payload:{
      id:kind === 'wrong-session' ? '00000000-0000-4000-8000-000000000187' : SESSION,
      source:kind === 'guardian' ? {subagent:{other:'guardian'}} : 'cli',
    }}) + '\n'
    await writeFile(file, meta)
    const watch = await watchCodexRollout({codexSessionId:SESSION,rolloutPath:file})
    const brief = 'Synthetic brief that must not be confirmed.'
    await appendFile(file, itemCompleted(brief) + '\n')
    await expect(watch.confirm(brief,{timeoutMs:100,pollMs:10})).resolves.toMatchObject({
      status:'unconfirmed',reason:'the Codex rollout for this pane was not found',
    })
  })

  // 517: pty-manager races confirm() against the hook timer and moved on when the timer won, while that confirm kept
  // polling. Its last read took the receipt of the retry Enter off the shared offset, so the retry's own confirm never saw
  // it: typed:true submitted:false on a brief Codex had taken (258 'first', ~1 in 25 at load 46).
  it('517: a receipt read by an abandoned confirm still confirms the next confirm on the same watch', async () => {
    const { file } = await rolloutDir()
    await writeRollout(file, '')
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    const brief = 'Read tmp/next191/517/BRIEF.md and fix the submit.'
    const abandoned = watch.confirm(brief, { timeoutMs: 2_000, pollMs: 20 })
    await appendFile(file, `${undated(brief)}\n`)
    await expect(abandoned).resolves.toMatchObject({ status: 'confirmed' })
    await expect(watch.confirm(brief, { timeoutMs: 100, pollMs: 20 })).resolves.toMatchObject({ status: 'confirmed', receivedChars: brief.length })
  })

  it('517: overlapping confirms on one watch both see a receipt, and a mismatch stays a mismatch', async () => {
    const { file } = await rolloutDir()
    await writeRollout(file, '')
    const watch = await watchCodexRollout({ codexSessionId: SESSION, rolloutPath: file })
    const brief = 'Read tmp/next191/517/BRIEF.md and fix the submit, then prove it.'
    const both = [watch.confirm(brief, { timeoutMs: 1_000, pollMs: 5 }), watch.confirm(brief, { timeoutMs: 1_000, pollMs: 5 })]
    await appendFile(file, `${itemCompleted(brief)}\n`)
    for (const one of await Promise.all(both)) expect(one).toMatchObject({ status: 'confirmed' })
    const cut = 'A second brief, long enough to be cut short by a paste.'
    await appendFile(file, `${itemCompleted(cut.slice(0, 40))}\n`)
    await expect(watch.confirm(cut, { timeoutMs: 200, pollMs: 20 })).resolves.toMatchObject({ status: 'mismatch' })
  })

  it('is unconfirmed, never confirmed, when no rollout can be found', async () => {
    const watch = await watchCodexRollout({ codexSessionId: '00000000-0000-4000-8000-000000000000' })
    await expect(watch.confirm('anything', { timeoutMs: 100, pollMs: 20 })).resolves.toMatchObject({
      status: 'unconfirmed',
      reason: 'the Codex rollout for this pane was not found',
    })
  })
})

describe('transcriptTargetForPane', () => {
  it('gives a Codex pane its rollout — the gate that used to return null for every provider but Claude', () => {
    expect(transcriptTargetForPane({ kind: 'codex', codexSessionId: SESSION, codexRolloutPath: '/r.jsonl', cwd: '/w' })).toEqual({
      codexSessionId: SESSION, rolloutPath: '/r.jsonl', cwd: '/w',
    })
  })

  it('gives a Claude pane its transcript, falling back to the assigned id', () => {
    expect(transcriptTargetForPane({ kind: 'claude', claudeSessionId: null, cwd: '/w' }, 'assigned-id')).toEqual({
      claudeSessionId: 'assigned-id', cwd: '/w',
    })
  })

  it('has no receipt for a pane whose session id is not known yet, or for a shell', () => {
    expect(transcriptTargetForPane({ kind: 'codex', codexSessionId: null })).toBeNull()
    expect(transcriptTargetForPane({ kind: 'shell', claudeSessionId: 'x' })).toBeNull()
    expect(transcriptTargetForPane(null)).toBeNull()
  })

  it('an unresolved pane still gets the transcript pty-manager assigned it', () => {
    // The graph runner briefs by sessionId; tab-store does not always have the
    // pane. Dropping the receipt there would silently un-verify those briefs.
    expect(transcriptTargetForPane(null, 'conv-seen')).toEqual({ claudeSessionId: 'conv-seen', cwd: undefined })
  })
})
