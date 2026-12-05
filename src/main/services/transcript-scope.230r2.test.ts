import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * 230-r2 F2 (Verifier G, live): fresh-c's brief WAS received — its transcript
 * 3dd9cc84….jsonl holds it (18:41:44.7Z) — yet queue-input answered "the agent
 * transcript was not found" and, 3 min later, raised a false "did not receive".
 * Root cause: the pane runs in /private/tmp/hw-vg230-rig/fresh-c, but its project
 * ("Fresh 230") is /private/tmp/hw-vg230-rig/fresh-folder-230. On a SECONDARY
 * instance resolveConversationPath hides a conversation whose cwd is outside the
 * registered folders (the history scope), so the pane's own transcript never
 * resolved. the agent's pane, in the project folder itself, confirmed. The liveness
 * sweep's "owns no conversation" at 21:51 is the same miss.
 * These are the transcript's real first records, up to the brief (the verifier's rig, read-only copy).
 */
const RECORDS = "{\"type\":\"mode\",\"mode\":\"normal\",\"sessionId\":\"3dd9cc84-e8d3-4ee2-9342-a464276896f6\"}\n{\"type\":\"permission-mode\",\"permissionMode\":\"auto\",\"sessionId\":\"3dd9cc84-e8d3-4ee2-9342-a464276896f6\"}\n{\"type\":\"atis-latch\",\"atis\":\"\",\"sessionId\":\"3dd9cc84-e8d3-4ee2-9342-a464276896f6\"}\n{\"type\":\"file-history-snapshot\",\"messageId\":\"707a87ab-47b1-4c55-acb3-9b9e90d0b452\",\"snapshot\":{\"messageId\":\"707a87ab-47b1-4c55-acb3-9b9e90d0b452\",\"trackedFileBackups\":{},\"timestamp\":\"2026-09-26T18:41:45.123Z\"},\"isSnapshotUpdate\":false}\n{\"parentUuid\":null,\"isSidechain\":false,\"promptId\":\"2d8448c8-661a-41ff-88f2-315aaf173159\",\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"VG230 brief c: reply with exactly TOKEN-VG230-c and nothing else.\"},\"uuid\":\"707a87ab-47b1-4c55-acb3-9b9e90d0b452\",\"timestamp\":\"2026-09-26T18:41:44.729Z\",\"permissionMode\":\"auto\",\"origin\":{\"kind\":\"human\"},\"promptSource\":\"typed\",\"turnOrigin\":\"human\",\"userType\":\"external\",\"entrypoint\":\"cli\",\"cwd\":\"/private/tmp/hw-vg230-rig/fresh-c\",\"sessionId\":\"3dd9cc84-e8d3-4ee2-9342-a464276896f6\",\"version\":\"2.1.283\",\"gitBranch\":\"HEAD\"}\n"
const CWD = '/private/tmp/hw-vg230-rig/fresh-c'
const ID = '3dd9cc84-e8d3-4ee2-9342-a464276896f6'
const BRIEF = 'VG230 brief c: reply with exactly TOKEN-VG230-c and nothing else.'

let root: string
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ claudeProjectsRoots: () => [root] }) }))

describe("230-r2 F2 · a pane's own receipt on a secondary, cwd outside its project folder", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hw230-roots-'))
    process.env.HORMESIS_SECONDARY_INSTANCE = '1'
  })
  afterEach(() => {
    delete process.env.HORMESIS_SECONDARY_INSTANCE
    rmSync(root, { recursive: true, force: true })
  })
  it('the watch opened before the transcript existed confirms once Claude writes the brief', async () => {
    const { setHistoryScopeRoots } = await import('./history-scope')
    setHistoryScopeRoots(() => ['/private/tmp/hw-vg230-rig/fresh-folder-230'])
    const { watchClaudeTranscript } = await import('./queue-input-confirm')
    const watch = await watchClaudeTranscript({ claudeSessionId: ID, cwd: CWD }) // direct gate path: no file yet
    const dir = join(root, CWD.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${ID}.jsonl`), RECORDS)
    await expect(watch.confirm(BRIEF, { timeoutMs: 1_500, pollMs: 50 })).resolves.toMatchObject({ status: 'confirmed' })
    setHistoryScopeRoots(null)
  })
  it('the history views stay scoped: without ownPane the same conversation is still hidden on a secondary', async () => {
    const { setHistoryScopeRoots } = await import('./history-scope')
    setHistoryScopeRoots(() => ['/private/tmp/hw-vg230-rig/fresh-folder-230'])
    const dir = join(root, CWD.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${ID}.jsonl`), RECORDS)
    const { resolveConversationPath } = await import('./conversation-tail')
    await expect(resolveConversationPath({ sessionId: ID, cwd: CWD })).resolves.toBeNull()
    await expect(resolveConversationPath({ sessionId: ID, cwd: CWD, ownPane: true })).resolves.toBe(join(dir, `${ID}.jsonl`))
    setHistoryScopeRoots(null)
  })
})
