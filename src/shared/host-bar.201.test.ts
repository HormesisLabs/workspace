import { describe, expect, it } from 'vitest'
import { hostChipView, parseMemSysctl, type HostBar } from './host-bar'

/**
 * 201 (founder: "host health should also be in the bottom"): the Host chip reads the machine — load against cores,
 * memory pressure and swap, disk free — from the governor's REAL sample, coloured by the worst of them.
 */
const GB = 1024 ** 3
const bar = (over: Partial<HostBar> = {}): HostBar => ({
  level: 'green', load1: 7.3, cores: 12, freeDisk: 29.4 * GB, availableMem: 6 * GB,
  reclaimableBytes: 0, deletableBytes: 0, preview: [], lastRun: null, incomplete: false,
  totalMem: 64 * GB, swapUsed: 9.3 * GB, swapTotal: 10 * GB, memPressure: 'normal',
  top: [{ name: 'vitest', cpu: 180, rss: 2 * GB, where: 'pane “Zoe D.”' }, { name: 'Hormesis Workspace', cpu: 60, rss: 1.2 * GB, where: 'Workspace itself' }],
  ...over,
})

describe('parseMemSysctl (sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level)', () => {
  it('reads swap and the kernel pressure level as macOS prints them', () => {
    const out = parseMemSysctl('total = 10240.00M  used = 9521.44M  free = 718.56M  (encrypted)\n2\n')
    expect(out.swapTotal).toBe(10240 * 1024 ** 2)
    expect(out.swapUsed).toBe(Math.round(9521.44 * 1024 ** 2))
    expect(out.memPressure).toBe('warn')
    expect(parseMemSysctl('total = 0.00M  used = 0.00M  free = 0.00M\n1').memPressure).toBe('normal')
    expect(parseMemSysctl('total = 2.00G  used = 1.50G  free = 0.50G\n4')).toEqual({ swapTotal: 2 * GB, swapUsed: 1.5 * GB, memPressure: 'critical' })
  })
  it('unknown, not zero, when a line is missing', () => {
    expect(parseMemSysctl('')).toEqual({ swapTotal: null, swapUsed: null, memPressure: null })
  })
})

describe('hostChipView', () => {
  it('shows load against cores, swap and disk free as numbers', () => {
    const v = hostChipView(bar())
    expect(v.load).toEqual({ text: '7.3/12', level: 'green' })
    expect(v.mem).toEqual({ text: '9.3 GB', level: 'green' })
    expect(v.disk).toEqual({ text: '29 GB', level: 'amber' })
    expect(v.tone).toBe('amber')
  })

  it('colours by the worst reading: memory pressure raises it even when the governor is green', () => {
    expect(hostChipView(bar({ freeDisk: 80 * GB, memPressure: 'warn' })).tone).toBe('amber')
    expect(hostChipView(bar({ freeDisk: 80 * GB, memPressure: 'critical' })).mem.level).toBe('red')
    expect(hostChipView(bar({ freeDisk: 80 * GB, memPressure: 'critical' })).tone).toBe('red')
    // Swap alone is not an alarm: macOS grows swap by itself (PM, 25 Sep).
    expect(hostChipView(bar({ freeDisk: 80 * GB, swapUsed: 22 * GB, swapTotal: 23 * GB })).tone).toBe('green')
    expect(hostChipView(bar({ freeDisk: 80 * GB, load1: 30 })).load.level).toBe('red')
    // The governor's sticky red outlives one calm sample; the chip does not contradict it.
    expect(hostChipView(bar({ freeDisk: 80 * GB, level: 'red' })).tone).toBe('red')
  })

  it('hover: every number in words, where disk free comes from, and the top consumers', () => {
    const t = hostChipView(bar()).title
    expect(t).toMatch(/^Host · load 7\.3 on 12 cores/)
    expect(t).toMatch(/memory pressure normal/)
    expect(t).toMatch(/swap 9\.3 of 10 GB/)
    expect(t).toMatch(/29 GB free on disk \(df Avail\)/)
    expect(t).toMatch(/top: vitest 180% CPU 2 GB \(pane “Zoe D\.”\), Hormesis Workspace 60% CPU 1\.2 GB/)
  })

  it('an unreadable value says so instead of a zero', () => {
    const v = hostChipView(bar({ freeDisk: null, swapUsed: null, swapTotal: null, memPressure: null }))
    expect(v.disk.text).toBe('—'); expect(v.mem.text).toBe('—')
    expect(v.title).toMatch(/disk free unreadable/)
  })
})
