/**
 * 672b r8: main-process-shaped code that writes to a PTY around the fence (review R7 / 715 R4, the agent's guard attacks).
 * NOT a test file on purpose: the runtime fence must refuse every one of these, with no test-file allowance. The static
 * scan missed each shape; the runtime primitive (pty-write.ts) must not.
 */
import { issueWriteAuthority, ptyWrite, type WritePass } from '../pty-write'

type Writer = { write(id: string, data: string): void }
type Session = { pty: { write(data: string): void } }
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** A synchronous helper holding the write, called after an await. */
function send(pm: Writer, id: string, data: string): void { pm.write(id, data) }
export async function helperAfterAwait(pm: Writer, id: string): Promise<void> { await tick(); send(pm, id, 'x-helper') }

/** A queueMicrotask callback. */
export function microtask(pm: Writer, id: string): Promise<void> {
  return new Promise((resolve, reject) => queueMicrotask(() => { try { pm.write(id, 'x-microtask'); resolve() } catch (e) { reject(e) } }))
}

/** A promise `.then` callback. */
export function thenCallback(pm: Writer, id: string): Promise<void> { return tick().then(() => pm.write(id, 'x-then')) }

/** An alias of the funnel. */
export async function alias(pm: Writer, id: string): Promise<void> { const w = pm.write.bind(pm); await tick(); w(id, 'x-alias') }

/** A computed member call. */
export async function computed(pm: Writer, id: string): Promise<void> { await tick(); (pm as unknown as Record<string, Writer['write']>)['write'].call(pm, id, 'x-computed') }

/** The primitive with no pass at all. */
export async function rawPrimitive(session: Session): Promise<void> { await tick(); ptyWrite(session, 'x-raw', undefined) }

/** 672b r9: minting its own capability: the authority was issued to PtyManager, so this throws. */
export async function mintOwn(session: Session): Promise<void> {
  await tick()
  const w = issueWriteAuthority({ generation: () => 0, isReply: () => true })
  w.underFence(session, (cap) => ptyWrite(session, 'x-minted', cap))
}

/** 672b r9: a forged exemption (the old string form). */
export async function forgedExemption(session: Session): Promise<void> { await tick(); ptyWrite(session, 'x-forged', 'human-keys' as unknown as WritePass) }

/** 672b r10 (review R6, the agent item 3): alias the human-key exemption's public entry and write any text through it. */
export async function humanKeysAlias(pm: object, id: string): Promise<void> {
  await tick()
  const entry = (pm as Record<string, unknown>).humanKeys
  if (typeof entry !== 'function') throw new Error('no humanKeys entry on PtyManager')
  const hk = (entry as (id: string, data: string) => void).bind(pm)
  hk(id, 'x-human-alias')
}

/** 672b r10: take the human-key input a second time (the IPC handler holds it). */
export async function takeHumanKeys(take: () => (id: string, data: string) => void, id: string): Promise<void> { await tick(); take()(id, 'x-human-take') }
