import { Duplex, PassThrough } from 'stream'

/** Two connected in-memory streams: what one writes, the other reads (tests; the rig uses real sockets). */
export function duplexPair(): [Duplex, Duplex] {
  const aToB = new PassThrough()
  const bToA = new PassThrough()
  // As in dial.ts: destroying a Duplex.from wrapper errors its inner streams.
  for (const p of [aToB, bToA]) p.on('error', () => {})
  // Each wrapper too: when one end is destroyed, the other end's wrapper errors as well (a test may give it no Wire).
  const make = (readable: PassThrough, writable: PassThrough) => {
    const d = Duplex.from({ readable, writable } as unknown as Parameters<typeof Duplex.from>[0])
    d.on('error', () => {})
    return d
  }
  return [make(bToA, aToB), make(aToB, bToA)]
}
