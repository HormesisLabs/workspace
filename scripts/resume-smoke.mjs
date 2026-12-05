// Isolated packaged renderer/PTY regression. No real agent CLI is started.
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const scratch = await mkdtemp(join(tmpdir(), 'hormesis-resume-smoke-'))
let app
try {
  const fixture = join(scratch, 'reprint.py')
  await writeFile(fixture, `import sys, time\nblock = ('\\x1b[32mresume fixture line\\x1b[0m' + 'x'*80 + '\\r\\n') * 150\ntime.sleep(1)\nfor i in range(512):\n sys.stdout.write(block)\n sys.stdout.flush()\n time.sleep(.005)\nprint('╭ RESUME_FIXTURE_READY', flush=True)\nfor line in sys.stdin:\n print('INPUT_ACK:' + line.strip(), flush=True)\n`)
  app = await electron.launch({ executablePath: join(resolve(process.argv[2]), 'Contents/MacOS/Hormesis Workspace'), cwd: scratch,
    env: { ...process.env, HORMESIS_E2E: '1', HORMESIS_USERDATA_OVERRIDE: join(scratch, 'data'), HORMESIS_DISABLE_API_SERVER: '1', HORMESIS_OPEN_DEVTOOLS: '0' }, timeout: 30000 })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.waitForFunction(() => !!window.workspace)
  await page.evaluate(() => localStorage.setItem('workspace.onboarded.v2', 'true'))
  await page.reload()
  await page.getByText('Projects', { exact: true }).first().waitFor()
  const csp = await page.evaluate(async () => {
    await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
    const script = document.createElement('script')
    script.textContent = 'window.inlineScriptRan = true'
    document.body.append(script)
    script.remove()
    return { wasmWorks: true, inlineBlocked: window.inlineScriptRan !== true }
  })
  assert.deepEqual(csp, { wasmWorks: true, inlineBlocked: true })
  // A fresh resume must not request this expensive, irrelevant journal.
  await app.evaluate(({ ipcMain }) => {
    globalThis.resumeJournalReads = 0
    ipcMain.removeHandler('scrollback:read')
    ipcMain.handle('scrollback:read', async () => {
      globalThis.resumeJournalReads++
      await new Promise(r => setTimeout(r, 3000))
      return { data: 'old history\n'.repeat(1400000) }
    })
  })
  const project = await page.evaluate(async root => (await window.workspace.createDomain({ name: 'Resume fixture', projectPath: root })).id, scratch)
  await page.getByRole('button', { name: /Resume fixture/ }).first().click()
  const session = await page.evaluate(async ({ project, root, fixture }) => {
    window.resumeMetrics = { bytes: 0, ready: false, acknowledged: false, longTasks: [] }
    new PerformanceObserver(list => { for (const e of list.getEntries()) window.resumeMetrics.longTasks.push(e.duration) }).observe({ type: 'longtask', buffered: false })
    const sid = await window.workspace.createTerminal({ cwd: root, domainId: project, kind: 'codex', deferAutoCommand: true, autoCommand: `/usr/bin/python3 -u '${fixture}'` })
    window.workspace.onTerminalOutputForSession(sid, data => {
      window.resumeMetrics.bytes += data.length
      if (data.includes('RESUME_FIXTURE_READY')) window.resumeMetrics.ready = true
      if (data.includes('INPUT_ACK:hello')) window.resumeMetrics.acknowledged = true
    })
    const tab = await window.workspace.tabs.add({ sessionId: sid, domainId: project, cwd: root, title: 'Resume fixture', paneKind: 'codex' })
    await window.workspace.tabs.setActiveTab(project, tab.id)
    return sid
  }, { project, root: scratch, fixture })
  await page.locator('.xterm').first().waitFor()
  await page.waitForFunction(() => window.resumeMetrics.ready, { timeout: 60000 })
  await page.getByText('Starting Codex…', { exact: true }).waitFor({ state: 'hidden', timeout: 15000 })
  await page.locator('.xterm-helper-textarea').first().focus()
  await page.keyboard.type('hello')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.resumeMetrics.acknowledged)
  const metrics = await page.evaluate(() => window.resumeMetrics)
  const reads = await app.evaluate(() => globalThis.resumeJournalReads)
  assert.equal(reads, 0, 'fresh resume fetched the old journal')
  assert.ok(metrics.bytes > 8 * 1024 * 1024)
  await page.screenshot({ path: join(tmpdir(), 'hormesis-resume-smoke.png') })
  console.log(JSON.stringify({ csp, journalReads: reads, outputMiB: +(metrics.bytes / 1024 / 1024).toFixed(2), inputAcknowledged: metrics.acknowledged, longTasks: metrics.longTasks.length, maxLongTaskMs: Math.round(Math.max(0, ...metrics.longTasks)), rendererErrors: errors }))
  assert.deepEqual(errors, [])
} finally {
  if (app) await app.close()
  await rm(scratch, { recursive: true, force: true })
}
