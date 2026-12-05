import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { OutputCoalescer } from './output-coalescer'

/**
 * Batching semantics of the PTY output coalescer. Uses fake timers so the
 * time-based flush is deterministic.
 */

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function makeCoalescer(onFlush: (d: string) => void, flushBytes = 64 * 1024) {
  return new OutputCoalescer({ flushMs: 8, flushBytes, onFlush })
}

describe('OutputCoalescer', () => {
  it('flushes the leading chunk immediately and batches only within the window', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.push('a')
    c.push('b')
    expect(flushed).toEqual(['a'])
    vi.advanceTimersByTime(7)
    expect(flushed).toEqual(['a'])
  })

  it('coalesces the rest of a burst after its leading flush', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.push('foo')
    c.push('bar')
    c.push('baz')
    vi.advanceTimersByTime(8)
    expect(flushed).toEqual(['foo', 'barbaz'])
  })

  it('flushes immediately once flushBytes is reached, without waiting', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d), 10) // tiny cap
    c.push('lead')
    c.push('12345')
    expect(flushed).toEqual(['lead']) // queued tail under cap
    c.push('67890') // now 10 bytes → immediate flush
    expect(flushed).toEqual(['lead', '1234567890'])
  })

  it('starts a fresh window after a flush', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.push('first')
    vi.advanceTimersByTime(8)
    c.push('second')
    vi.advanceTimersByTime(8)
    expect(flushed).toEqual(['first', 'second'])
  })

  it('flush() emits buffered data immediately and is a no-op when empty', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.push('tail')
    c.flush()
    expect(flushed).toEqual(['tail'])
    c.flush() // nothing buffered
    expect(flushed).toEqual(['tail'])
    // The cancelled timer must not re-fire a second flush.
    vi.advanceTimersByTime(8)
    expect(flushed).toEqual(['tail'])
  })

  it('dispose() drops buffered data without emitting', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.push('lead')
    c.push('dropme')
    c.dispose()
    vi.advanceTimersByTime(100)
    expect(flushed).toEqual(['lead'])
  })

  it('ignores empty pushes', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.push('')
    vi.advanceTimersByTime(8)
    expect(flushed).toEqual([])
  })
})

/**
 * Visibility-driven retuning. Hidden panes batch at a much coarser interval so
 * dozens of background sessions can't flood the renderer's event loop (the
 * "typing goes slow soon after opening" symptom); the foreground pane keeps a
 * sub-frame window so echo stays snappy.
 */
describe('OutputCoalescer.setFlushMs', () => {
  it('batches at the slower interval once backgrounded', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.setFlushMs(500)
    c.push('lead')
    c.push('bg')
    // The old 8ms window must no longer fire.
    vi.advanceTimersByTime(8)
    expect(flushed).toEqual(['lead'])
    vi.advanceTimersByTime(492)
    expect(flushed).toEqual(['lead', 'bg'])
  })

  it('coalesces a hidden burst into a leading flush and one tail batch', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.setFlushMs(500)
    // A reprinting background transcript: many small chunks over ~400ms.
    for (let i = 0; i < 50; i++) {
      c.push(`chunk${i}`)
      vi.advanceTimersByTime(8)
    }
    vi.advanceTimersByTime(500)
    // The leading chunk plus one coalesced tail, preserving every byte.
    expect(flushed).toHaveLength(2)
    expect(flushed.join('')).toBe(Array.from({ length: 50 }, (_, i) => `chunk${i}`).join(''))
  })

  it('shortening the interval reschedules a pending timer (reveal is prompt)', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.setFlushMs(500)
    c.push('lead')
    c.push('queued-while-hidden')
    vi.advanceTimersByTime(100) // 400ms still to go on the slow window
    // Pane is revealed: must NOT wait out the remaining slow window.
    c.setFlushMs(8)
    expect(flushed).toEqual(['lead', 'queued-while-hidden'])
  })

  it('lengthening the interval leaves an already-pending flush alone', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.push('lead')
    c.push('inflight')
    // Backgrounded mid-window: the pending 8ms flush still fires on schedule
    // rather than being pushed out to the slow window.
    c.setFlushMs(500)
    vi.advanceTimersByTime(8)
    expect(flushed).toEqual(['lead', 'inflight'])
  })

  it('is a no-op when the interval is unchanged', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d))
    c.push('x')
    c.setFlushMs(8)
    vi.advanceTimersByTime(8)
    expect(flushed).toEqual(['x'])
  })

  it('byte-cap still forces an immediate flush while hidden', () => {
    const flushed: string[] = []
    const c = makeCoalescer((d) => flushed.push(d), 10)
    c.setFlushMs(500)
    c.push('over-the-cap')
    // No timer advance: the size trigger must not be gated by visibility, so a
    // firehose background pane can't balloon main's memory.
    expect(flushed).toEqual(['over-the-cap'])
  })
})

it('isolated echoes never wait; a late chunk uses the remaining window, not another full window', () => {
  const flushed: string[] = []
  const c = makeCoalescer(d => flushed.push(d))
  c.push('one'); expect(flushed).toEqual(['one'])
  vi.advanceTimersByTime(60)
  c.push('two'); expect(flushed).toEqual(['one', 'two'])
  vi.advanceTimersByTime(6); c.push('three')
  vi.advanceTimersByTime(1); expect(flushed).toEqual(['one', 'two'])
  vi.advanceTimersByTime(1); expect(flushed).toEqual(['one', 'two', 'three'])
})
it('reentrant output joins the next batch and preserves ordering across explicit flush and disposal', () => {
  const flushed: string[] = []
  const c = makeCoalescer(d => { flushed.push(d); if (d === 'a') c.push('b') })
  c.push('a'); c.push('c')
  expect(flushed).toEqual(['a'])
  c.flush(); expect(flushed).toEqual(['a', 'bc'])
  c.push('d'); c.dispose(); vi.runAllTimers()
  expect(flushed).toEqual(['a', 'bc'])
})

it('a reveal inside the new window waits only its remainder; a no-op retune does not postpone it', () => {
  const flushed: string[] = []
  const c = makeCoalescer(d => flushed.push(d))
  c.setFlushMs(100); c.push('lead'); c.push('tail')
  vi.advanceTimersByTime(3); c.setFlushMs(8)
  vi.advanceTimersByTime(3); c.setFlushMs(8)
  vi.advanceTimersByTime(1); expect(flushed).toEqual(['lead'])
  vi.advanceTimersByTime(1); expect(flushed).toEqual(['lead', 'tail'])
})
