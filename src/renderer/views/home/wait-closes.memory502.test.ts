import { expect, it } from 'vitest'
import { ASSIGNMENT_MEMO_MAX, isAssignment } from './wait-closes'

it('4000 distinct 20k-character briefs retain under 1 MiB of memo key payload', () => {
  const original = Map.prototype.set
  let memo: Map<string, boolean> | undefined
  // Observe the actual cache, without a mock call history retaining the inputs.
  Map.prototype.set = function (this: Map<string, boolean>, key, value) {
    if (typeof key === 'string' && key.startsWith('delegation\u0001') && typeof value === 'boolean') memo = this
    return original.call(this, key, value)
  }
  try {
    for (let i = 0; i < 4000; i++) {
      const text = `${i}:` + 'x'.repeat(20_000 - String(i).length - 1)
      expect(isAssignment('delegation', text)).toBe(false)
    }
    expect(memo).toBeDefined()
    expect(memo!.size).toBe(4000)
    const keyBytes = [...memo!.keys()].reduce((sum, key) => sum + key.length * 2, 0)
    process.stdout.write(JSON.stringify({ briefs: 4000, charactersPerBrief: 20_000, retainedKeyUtf16Bytes: keyBytes }) + '\n')
    expect(keyBytes, 'conservative UTF-16 key bytes; excludes Map/engine overhead').toBeLessThan(1024 * 1024)
    for (let i = 0; i < 100; i++) isAssignment('delegation', `overflow-${i}`)
    expect(memo!.size).toBeLessThanOrEqual(ASSIGNMENT_MEMO_MAX)
  } finally { Map.prototype.set = original }
})

it('distinguishes equal-length briefs that share a long prefix, and preserves the kind', () => {
  const prefix = 'x'.repeat(20_000) + '\n'
  const artifact = prefix + 'Review src/renderer/file.ts'
  const standby = prefix + 'Please standby'.padEnd('Review src/renderer/file.ts'.length, ' ')
  expect(artifact.length).toBe(standby.length)
  for (let repeat = 0; repeat < 2; repeat++) {
    expect(isAssignment('review', artifact)).toBe(false)
    expect(isAssignment('review', standby)).toBe(true)
    expect(isAssignment('delegation', prefix)).toBe(false)
    expect(isAssignment('review', prefix)).toBe(true)
  }
})
