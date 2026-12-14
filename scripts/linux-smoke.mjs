import { createRequire } from 'module'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { execFileSync } from 'child_process'
const REPO = process.argv[2], ROOT = process.argv[3], OUT = process.argv[4]
const require = createRequire(join(REPO, 'package.json'))
const { _electron: electron } = require('@playwright/test')
const home = join(ROOT, 'home'), ud = join(ROOT, 'userData'), proj = join(ROOT, 'proj'), rt = join(ROOT, 'run')
for (const d of [home, ud, proj, rt]) mkdirSync(d, { recursive: true, mode: 0o700 })
writeFileSync(join(proj, 'CLAUDE.md'), '# Baseline project\n')
const env = { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY ?? '', HOME: home,
  XDG_RUNTIME_DIR: rt, SHELL: '/bin/bash', LANG: 'C.UTF-8', TERM: 'xterm-256color', USER: process.env.USER, LOGNAME: process.env.USER,
  HORMESIS_USERDATA_OVERRIDE: ud, HORMESIS_OPEN_DEVTOOLS: '0', ...(process.env.DISABLE_API ? { HORMESIS_DISABLE_API_SERVER: '1' } : {}) }
const app = await electron.launch({ args: ['dist/main/index.js', '--use-mock-keychain'], cwd: REPO, env })
const proc = app.process()
let stderr = ''
proc.stderr.on('data', (c) => { stderr += c }); proc.stdout.on('data', (c) => { stderr += c })
const page = await app.firstWindow()
const errs = []
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message))
page.on('console', (m) => { if (m.type() === 'error') errs.push('console.error: ' + m.text()) })
const result = {}
try {
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(3000)
  await page.screenshot({ path: join(OUT, 'shot-1-first-run.png') })
  await page.evaluate(() => { localStorage.setItem('workspace.onboarded.v2', 'true') })
  await page.reload()
  await page.locator('text=Projects').first().waitFor({ timeout: 15000 })
  result.windowOpened = app.windows().length
  result.windowInfo = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ bounds: w.getBounds(), title: w.getTitle(), visible: w.isVisible() })))
  await page.evaluate(async ({ name, path }) => { await window.workspace.createDomain({ name, projectPath: path }) }, { name: 'Baseline', path: proj })
  await page.getByRole('button', { name: /Baseline/ }).first().click()
  const term = page.locator('.xterm:visible').first()
  result.autoSpawned = await term.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false)
  if (!result.autoSpawned) { await page.screenshot({ path: join(OUT, 'shot-1b-empty-project.png') }); await page.getByRole('button', { name: /New shell/ }).first().click() }
  await term.waitFor({ state: 'visible', timeout: 10000 })
  await page.waitForTimeout(2000)
  await term.click()
  await page.keyboard.type('echo marker-$((40+2)); uname -s; basename $HOME')
  await page.keyboard.press('Enter')
  const t0 = Date.now(); let text = ''
  while (Date.now() - t0 < 12000) { text = await page.locator('.xterm-rows:visible').first().innerText(); if (/marker-42/.test(text)) break; await page.waitForTimeout(300) }
  result.shellEcho = /marker-42/.test(text)
  result.xtermText = text.split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, 12)
  const pid = app.process().pid
  result.descendants = execFileSync('ps', ['--forest', '-o', 'pid,ppid,comm,args', '-g', String(execFileSync('ps', ['-o', 'sid=', '-p', String(pid)]).toString().trim())]).toString().split('\n').filter((l) => !/--type=/.test(l)).map((l) => l.slice(0, 160))
  await page.screenshot({ path: join(OUT, 'shot-2-shell-pane.png') })
  try { execFileSync('import', ['-window', 'root', join(OUT, 'shot-3-x-root.png')]) } catch (e) { result.importErr = String(e).slice(0, 200) }
} catch (e) { result.error = String(e.stack ?? e).slice(0, 1500); try { await page.screenshot({ path: join(OUT, 'shot-error.png') }) } catch {} }
result.rendererErrors = errs.slice(0, 30)
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
if (proc.exitCode === null) { result.forcedKill = true; proc.kill('SIGKILL') }
writeFileSync(join(OUT, 'launch-stdio.log'), stderr)
console.log(JSON.stringify(result, null, 2))
// Fail the run (and so the CI job) when the app did not come up. Output above is still printed in full.
const failures = []
if (!(result.windowOpened >= 1)) failures.push('no window opened')
if (result.shellEcho !== true) failures.push('shell echo failed')
if (result.error) failures.push('recorded an error')
if (failures.length) { console.error('linux-smoke FAILED: ' + failures.join('; ')); process.exitCode = 1 }
