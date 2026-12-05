import { describe, it, expect } from 'vitest'
import { formatTranscript } from './transcript-format'

/**
 * Shapes here are taken from a real 560-message session .jsonl, not invented:
 * user content arrives as a bare string OR as blocks, assistant content is
 * always blocks, and the file is dominated by entries that are not
 * conversation at all.
 */

const line = (o: unknown): string => JSON.stringify(o)

describe('formatTranscript', () => {
  it('renders a user turn and an assistant turn in order', () => {
    const out = formatTranscript([
      line({ type: 'user', message: { role: 'user', content: 'land the work' } }),
      line({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: "I'll start by reading." }] },
      }),
    ])
    expect(out).toBe('› You\nland the work\n\n• Claude\nI\'ll start by reading.')
  })

  it('drops the bookkeeping entries that dominate the file', () => {
    // 299 mode + 299 permission-mode + 305 bridge-session + ... in the real
    // session against 560 actual messages. Rendering them would bury the
    // conversation the overlay exists to show.
    const out = formatTranscript([
      line({ type: 'mode', message: { content: 'x' } }),
      line({ type: 'permission-mode' }),
      line({ type: 'bridge-session' }),
      line({ type: 'ai-title', message: { content: 'a title' } }),
      line({ type: 'file-history-snapshot' }),
      line({ type: 'user', message: { content: 'real' } }),
    ])
    expect(out).toBe('› You\nreal')
  })

  it('keeps a one-line trace of each tool call, not its result', () => {
    const out = formatTranscript([
      line({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', text: 'internal reasoning' },
            { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } },
          ],
        },
      }),
      line({
        type: 'user',
        message: { content: [{ type: 'tool_result', content: 'x'.repeat(5000) }] },
      }),
    ])
    expect(out).toBe('• Claude\n  ⚙ Bash(npm test)')
    expect(out).not.toContain('internal reasoning')
    expect(out).not.toContain('xxxx')
  })

  it('picks the identifying argument for a tool call and truncates it', () => {
    const out = formatTranscript([
      line({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/a/b.ts' } }] },
      }),
    ])
    expect(out).toContain('⚙ Read(/a/b.ts)')

    const long = formatTranscript([
      line({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'y'.repeat(400) } }] },
      }),
    ])
    expect(long).toContain('…')
    expect(long.length).toBeLessThan(200)
  })

  it('excludes sub-agent turns', () => {
    // Sidechains are a separate thread; interleaved they read as the main
    // conversation answering questions nobody in it asked.
    const out = formatTranscript([
      line({ type: 'user', isSidechain: true, message: { content: 'sub-agent brief' } }),
      line({ type: 'user', message: { content: 'main thread' } }),
    ])
    expect(out).toBe('› You\nmain thread')
  })

  it('survives a partial trailing line while the agent is mid-write', () => {
    // The file is appended live; a read can land mid-line.
    const out = formatTranscript([
      line({ type: 'user', message: { content: 'complete' } }),
      '{"type":"assistant","message":{"content":[{"type":"te',
    ])
    expect(out).toBe('› You\ncomplete')
  })

  it('returns empty string for a file with no conversation in it', () => {
    expect(formatTranscript([])).toBe('')
    expect(formatTranscript([line({ type: 'system' }), ''])).toBe('')
  })
})

describe('turn coalescing', () => {
  const line = (o: unknown): string => JSON.stringify(o)

  it('merges consecutive entries from the same speaker into one turn', () => {
    // Real assistant turns span many entries: prose, tool call, more prose.
    // Measured on a real session, per-entry headers produced 1,837 "• Claude"
    // banners against 80 user turns.
    const out = formatTranscript([
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'first' }] } }),
      line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }),
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'second' }] } }),
    ])
    expect((out.match(/• Claude/g) || []).length).toBe(1)
    expect(out).toBe('• Claude\nfirst\n\n  ⚙ Bash(ls)\n\nsecond')
  })

  it('opens a new turn when the speaker changes back', () => {
    const out = formatTranscript([
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'a' }] } }),
      line({ type: 'user', message: { content: 'b' } }),
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'c' }] } }),
    ])
    expect((out.match(/• Claude/g) || []).length).toBe(2)
    expect((out.match(/› You/g) || []).length).toBe(1)
  })

  it('skipped entries do not break a turn in half', () => {
    // A tool_result (dropped) between two assistant entries must not cause a
    // second header — the speaker never actually changed.
    const out = formatTranscript([
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'a' }] } }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'bulk' }] } }),
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'b' }] } }),
    ])
    expect((out.match(/• Claude/g) || []).length).toBe(1)
  })
})
