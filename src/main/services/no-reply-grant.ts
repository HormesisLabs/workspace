import { randomUUID } from 'crypto'

/**
 * 547 N1: `noReply` opens no owed reply, so it is Workspace's to set, never a caller's. The context-update route reaches
 * queue-input over HTTP, as the publisher; this per-run secret is what says the flag came from main.
 */
const grant = randomUUID()
export const NO_REPLY_HEADER = 'x-hormesis-no-reply'
export const noReplyGrant = (): string => grant
export const noReplyGranted = (header: string | undefined): boolean => header === grant
