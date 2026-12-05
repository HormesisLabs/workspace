import type { PulseDigestData } from '../../../shared/pulse'

/**
 * The seam to 338 Reports (agreed with lane 338, tmp/next191/360-project-pulse/SEAM-338.md): Pulse builds the digest, a
 * registered sink publishes it as a report (`publishFromMain`, owner `pulse:<projectId>`, period 'run'). Neither lane
 * imports the other; the registration is one call in reports/host.ts once both ship. With no sink (or a sink that
 * returns false), Pulse falls back to a document on the lead's card plus one release-class notice.
 */
export type PulseDigest = Omit<PulseDigestData, 'markdown'>
export type PulseDigestSink = (d: PulseDigest) => boolean | Promise<boolean>

let sink: PulseDigestSink | null = null
export function registerPulseDigestSink(fn: PulseDigestSink | null): void { sink = fn }
export function digestSink(): PulseDigestSink | null { return sink }
