import { afterEach, beforeEach } from 'vitest'

/**
 * Run every test in the calling file as `platform`, whatever machine runs it. Call it once at the top level of a test
 * file: it registers a beforeEach that sets `process.platform` and an afterEach that puts the real descriptor back.
 *
 * Why this exists: the updater is macOS-only by design (UPDATE_FEED_PLATFORMS = ['darwin'], and update-signature.ts
 * returns early off darwin). Code that reads `process.platform` at call time, rather than taking it as a parameter,
 * can only be steered from the test. A test that asserts macOS updater behaviour must therefore run as darwin on Linux
 * and Windows runners too, and must not branch on the real platform.
 */
export function usePlatform(platform: NodeJS.Platform): void {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(() => { Object.defineProperty(process, 'platform', { ...real, value: platform, configurable: true }) })
  afterEach(() => { Object.defineProperty(process, 'platform', real) })
}
