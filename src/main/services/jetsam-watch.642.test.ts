import { describe, expect, it } from 'vitest'
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTempDir } from '../test-support/temp-dirs'
import { createJetsamWatch } from './jetsam-watch'

const at = (iso: string) => Date.parse(iso)
function report(dir: string, name: string, iso: string): void {
  const file = join(dir, name)
  writeFileSync(file, '{}')
  utimesSync(file, new Date(iso), new Date(iso))
}

describe('642 Jetsam watch', () => {
  it('names the newest Jetsam report by its file time, the dot spelling included, and nothing else', async () => {
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-642-jetsam-')))
    const watch = createJetsamWatch(dir)
    expect(await watch.latest()).toBeNull()
    report(dir, 'JetsamEvent-2026-11-14-125512.ips', '2026-11-14T10:55:31Z')
    report(dir, 'Hormesis Workspace_2026-11-14-145228_Morgans-MBP.diag', '2026-11-14T12:52:28Z')
    report(dir, 'panic-full-2026-11-14-144637.0002.panic', '2026-11-14T12:46:37Z')
    expect(await watch.latest()).toBe(at('2026-11-14T10:55:31Z'))
    // A report still being written carries a leading dot; its time moves until it is renamed.
    report(dir, '.JetsamEvent-2026-11-14-131545.ips', '2026-11-14T11:18:00Z')
    expect(await watch.latest()).toBe(at('2026-11-14T11:18:00Z'))
    utimesSync(join(dir, '.JetsamEvent-2026-11-14-131545.ips'), new Date('2026-11-14T11:18:21Z'), new Date('2026-11-14T11:18:21Z'))
    expect(await watch.latest()).toBe(at('2026-11-14T11:18:21Z'))
  })

  it('an unreadable folder throws (the governor records the failed read and keeps the newest time it saw)', async () => {
    await expect(createJetsamWatch(join(tmpdir(), 'hw-642-no-such-folder', 'DiagnosticReports')).latest()).rejects.toThrow()
  })
})
