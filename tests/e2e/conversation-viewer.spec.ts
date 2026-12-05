import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * ConversationViewer bridge — the read-only "Watch" overlay's data
 * source. The viewer's parsing + incremental-read + truncation logic is
 * fully unit-tested in src/main/services/conversation-tail.test.ts; here
 * we only verify the renderer↔main bridge wiring through the REAL
 * contextBridge surface (which can't be monkey-patched — it's frozen).
 */

test('resolveConversationPath returns null for an unknown session id', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const r = await page.evaluate(async () => {
      return await window.workspace.conversation.resolvePath({
        sessionId: 'definitely-not-a-real-uuid-0000',
      })
    })
    expect(r).toBeNull()
  } finally {
    await cleanup()
  }
})

test('conversation.read returns null for a non-existent path', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const r = await page.evaluate(async () => {
      return await window.workspace.conversation.read('/no/such/conversation.jsonl', 0)
    })
    expect(r).toBeNull()
  } finally {
    await cleanup()
  }
})
