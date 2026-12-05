import { afterEach, describe, expect, it, vi } from 'vitest'

// A stable process table makes the locale row-count comparison independent of
// unrelated host processes starting/exiting between reads. Model ps's locale
// formatting at the child-process boundary, including inherited locale.
const ps = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('child_process', () => {
  const execFile = Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: ps.run })
  return { execFile, default: { execFile } }
})
import { parseProcessSnapshot, readSharedProcessSnapshot } from './process-snapshot'

const row = (pid: number, cpu = '0.6') => `${pid} 1 ${pid} -1 ${cpu} 1234 01:22 /long/path/to/claude`
const table = (count: number, cpu = '0.6') => Array.from({ length: count }, (_, i) => row(i + 20, cpu)).join('\n')
afterEach(() => { vi.unstubAllEnvs(); ps.run.mockReset() })

describe('process snapshot locale and damaged rows', () => {
  it('578 r2: the read that carries lstart runs in UTC and asks for it, so it is the value a `ps -p` read prints', async () => {
    ps.run.mockImplementation(async (_file, args) => ({ stdout: args[1].includes('pcpu=') ? table(3) : '', stderr: '' }))
    await readSharedProcessSnapshot({ fresh: true })
    const [args, options] = ps.run.mock.calls[0].slice(1)
    expect(args[1]).toContain('lstart=')
    expect(args[1].endsWith(',comm=')).toBe(true)
    expect(options.env).toMatchObject({ LC_ALL: 'C', TZ: 'UTC' })
  })

  it('returns the same complete row count under C and de_DE.UTF-8; both ps children use C', async () => {
    const childLocales: string[] = []
    ps.run.mockImplementation(async (_file, args, options) => {
      const locale = options.env?.LC_ALL ?? process.env.LC_ALL
      childLocales.push(locale)
      const stdout = args[1].includes('pcpu=')
        ? table(100, locale === 'de_DE.UTF-8' ? '0,6' : '0.6')
        : Array.from({ length: 100 }, (_, i) => `${i + 20} /long/path/to/claude --resume x`).join('\n')
      return { stdout, stderr: '' }
    })
    vi.stubEnv('LC_ALL', 'C')
    const c = await readSharedProcessSnapshot({ fresh: true })
    vi.stubEnv('LC_ALL', 'de_DE.UTF-8')
    const de = await readSharedProcessSnapshot({ fresh: true })
    expect(c.rows).toHaveLength(100)
    expect(de.rows).toEqual(c.rows)
    expect(childLocales).toEqual(['C', 'C', 'C', 'C'])
    expect(de.rows.every(r => r.cpu === 0.6)).toBe(true)
  })

  it('parses comma decimals without dropping rows or producing NaN', () => {
    const rows = parseProcessSnapshot(table(100, '0,6'), '')
    expect(rows).toHaveLength(100)
    expect(rows.every(r => r.cpu === 0.6)).toBe(true)
  })

  it('skips one malformed row and preserves rows on both sides, including in a small table', () => {
    expect(parseProcessSnapshot(`${row(20)}\nbroken row\n${row(21)}`, '').map(r => r.pid)).toEqual([20, 21])
  })

  it('skips invalid numeric CPU values rather than publishing NaN', () => {
    expect(parseProcessSnapshot(`${row(20)}\n${row(21, '0..6')}\n${row(22)}`, '').map(r => r.pid)).toEqual([20, 22])
  })

  it('accepts 5% damaged rows but fails closed above 5% or with no complete rows', () => {
    expect(parseProcessSnapshot(`${table(38)}\nbroken one\nbroken two`, '')).toHaveLength(38)
    expect(() => parseProcessSnapshot(`${table(37)}\nbroken one\nbroken two`, '')).toThrow('exceed 5%')
    expect(() => parseProcessSnapshot('broken row', '')).toThrow('no complete rows')
    expect(() => parseProcessSnapshot('', '')).toThrow('no complete rows')
  })
})
