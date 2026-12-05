#!/usr/bin/env node
/** Local-only unsigned fixture: real packaged Electron + production notifier
 * and electron-updater. Exercises the production Team requirement assertion
 * against read-only installed-app codesign output; native candidate staging
 * is replaced at compile time because these fixtures have no Developer ID.
 * Never dist:public.
 * Usage: node scripts/update-feed-proof.mjs /absolute/evidence/folder
 * Requires the lane's heavy slot, load/disk checks and a GUI login session. */
import { build } from 'esbuild'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync, createReadStream, statfsSync, renameSync } from 'node:fs'
import { dirname, join, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (!process.argv[2]) throw new Error('Pass a dedicated absolute evidence folder')
const evidence = resolve(process.argv[2])
const work = join(root, 'dist-pack', 'update-proof')
const lock = process.env.HORMESIS_UPDATE_PROOF_LOCK
if (!lock || !readFileSync(join(lock, 'owner'), 'utf8').includes('Leo lane255')) throw new Error('Run through the lane gate with an owned HEAVY slot')
const diskChecks = []
function diskCheck(step) {
  const stats = statfsSync(root)
  const freeGiB = stats.bavail * stats.bsize / 1024 ** 3
  const check = { step, freeGiB, at: new Date().toISOString() }
  diskChecks.push(check)
  if (existsSync(evidence)) writeFileSync(join(evidence, 'disk-checks.json'), JSON.stringify(diskChecks, null, 2))
  console.log('DISK', JSON.stringify(check))
  if (freeGiB < 9) throw new Error(`HARD STOP: ${freeGiB.toFixed(2)} GiB free, below the PM proof-only 9 GiB floor`)
}
async function packageStep(label, cmd, args) {
  diskCheck(`before ${label}`)
  await new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit', detached: true })
    let stopped
    const monitor = setInterval(() => {
      try {
        const stats = statfsSync(root)
        if (stats.bavail * stats.bsize / 1024 ** 3 < 9) diskCheck(`during ${label}`)
      } catch (error) {
        stopped = error
        try { process.kill(-child.pid, 'SIGKILL') } catch {}
      }
    }, 250)
    child.once('error', error => { clearInterval(monitor); reject(error) })
    child.once('exit', code => { clearInterval(monitor); stopped ? reject(stopped) : code === 0 ? resolve() : reject(new Error(`${label} exited ${code}`)) })
  })
  diskCheck(`after ${label}`)
}
diskCheck('start')
if (existsSync(work)) throw new Error(`Proof output already exists: ${work}; use a fresh owned copy or remove that exact output yourself`)
mkdirSync(work, { recursive: true })
mkdirSync(evidence, { recursive: true })
const feed = join(work, 'feed')
mkdirSync(feed)
const requests = []
const server = createServer((req, res) => {
  const name = basename(new URL(req.url, 'http://localhost').pathname)
  requests.push({ at: new Date().toISOString(), path: req.url })
  const file = join(feed, name)
  if (!existsSync(file)) { res.writeHead(404); res.end(); return }
  res.setHeader('Cache-Control', 'no-cache')
  createReadStream(file).pipe(res)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/`
let child
try {
  const entry = join(work, 'main.ts')
  writeFileSync(entry, `
import { app, BrowserWindow, ipcMain } from 'electron'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startUpdateNotifier } from ${JSON.stringify(join(root, 'src/main/services/update-notifier.ts'))}
import { autoUpdater } from 'electron-updater'
const evidence = ${JSON.stringify(evidence)}
app.setPath('userData', ${JSON.stringify(join(work, 'user-data'))})
app.setPath('logs', ${JSON.stringify(join(work, 'logs'))})
app.commandLine.appendSwitch('disable-gpu')
// Keep the real updater's downloaded ZIP/cache inside this disposable fixture.
Object.defineProperty(autoUpdater.app, 'baseCachePath', { get: () => ${JSON.stringify(join(work, 'updater-cache'))} })
let win: BrowserWindow
const events: unknown[] = []
function record(event: unknown) { events.push(event); writeFileSync(join(evidence, 'app-events.json'), JSON.stringify(events, null, 2)); console.log('PROOF', JSON.stringify(event)) }
;(globalThis as any).proofToast = async (toast: any) => {
  record({ event: 'toast', version: app.getVersion(), toast })
  await win.webContents.executeJavaScript('window.showToast(' + JSON.stringify(toast) + ')')
  if (toast.title === 'Update ready — v1.0.1') {
    await new Promise(resolve => setTimeout(resolve, 350))
    writeFileSync(join(evidence, 'update-ready.png'), (await win.webContents.capturePage()).toPNG())
    await win.webContents.executeJavaScript("document.querySelector('[data-action=dismiss]').click()")
    await new Promise(resolve => setTimeout(resolve, 500))
    record({ event: 'later-kept-running', version: app.getVersion(), packaged: app.isPackaged })
    writeFileSync(join(evidence, 'later-kept-running.png'), (await win.webContents.capturePage()).toPNG())
    app.exit(0)
  }
}
app.on('before-quit', () => record({ event: 'UNEXPECTED-QUIT' }))
await app.whenReady()
win = new BrowserWindow({ width: 900, height: 560, webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true } })
await win.loadFile(join(__dirname, 'index.html'))
record({ event: 'launch', version: app.getVersion(), packaged: app.isPackaged, unsignedFixture: true })
if (!app.isPackaged) throw new Error('Fixture must be a genuinely packaged app')
await startUpdateNotifier()
`)
  const stubs = {
    './update-signature': `
      import { assertTeamRequirement } from ${JSON.stringify(join(root, 'src/main/services/update-signature.ts'))}
      import { spawnSync } from 'node:child_process'
      import { writeFileSync } from 'node:fs'
      export async function verifyMacUpdate() {
        const result = spawnSync('/usr/bin/codesign', ['-d', '-r-', '/Applications/Hormesis Workspace.app'], { encoding: 'utf8' })
        if (result.status !== 0) throw new Error('Read-only installed-app codesign probe failed: ' + result.stderr)
        const output = result.stdout + result.stderr
        writeFileSync(${JSON.stringify(join(evidence, 'real-dr.txt'))}, output)
        const team = 'TEAMID0000'
        const results = {}
        const check = (name, text, shouldAccept) => {
          let accepted = false
          try { assertTeamRequirement(text, team); accepted = true } catch {}
          results[name] = accepted ? 'accepted' : 'refused'
          if (accepted !== shouldAccept) throw new Error('Production Team assertion failed: ' + name)
        }
        check('founder installed app (real codesign -d -r-)', output, true)
        check('same requirement, quoted OU', output.replace('= TEAMID0000', '= "TEAMID0000"'), true)
        check('other team, unquoted', output.replace('= TEAMID0000', '= XXXXXXXXXX'), false)
        check('partial team', output.replace('= TEAMID0000', '= TEAMID0000EXTRA'), false)
        writeFileSync(${JSON.stringify(join(evidence, 'probe-out.json'))}, JSON.stringify(results, null, 2))
        console.log('REAL PRODUCTION Team assertion: ' + JSON.stringify(results))
        console.log('UNSIGNED LOCAL PROOF: native candidate signature staging omitted; production Team assertion above was exercised, not bypassed')
      }
    `,
    './toast': 'export function pushToast(t) { globalThis.proofToast(t).catch(e => { console.error(e); process.exitCode=1 }) }',
    './logger': 'export const getLogger = () => console',
    './tab-store': 'export const tabStore = { restartAgentPanes: () => 0 }',
    './toast-actions': 'export const dispatchToastAction = () => false',
    './accounts/autoswitch-host': 'export const autoSwitch = () => ({ undo: async () => 0 })',
  }
  // Wrap top-level await for CJS; the actual notifier and updater are bundled.
  const contents = readFileSync(entry, 'utf8').replace('await app.whenReady()', ';(async () => { await app.whenReady()') + '\n})().catch(e => { console.error(e); app.exit(1) })\n'
  diskCheck('before proof bundle')
  await build({ stdin: { contents, resolveDir: root, sourcefile: entry, loader: 'ts' }, outfile: join(work, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], plugins: [{ name: 'unsigned-local-fixture', setup(b) {
    b.onResolve({ filter: /^\.\// }, args => args.importer.endsWith('update-notifier.ts') && stubs[args.path] ? { path: args.path, namespace: 'fixture' } : undefined)
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: root }))
  }}] })
  diskCheck('after proof bundle')
  const html = `<!doctype html><meta charset="utf-8"><style>body{background:#151922;color:#e9edf5;font:18px system-ui;padding:50px}small{color:#c9a66b}h1{font-size:28px}.card{background:#252c3a;padding:28px;border-radius:16px;margin-top:30px}button{font:inherit;padding:10px 22px;border:0;border-radius:8px;margin-right:12px;margin-top:15px}</style><small>UNSIGNED LOCAL UPDATE PROOF · isolated fixture</small><h1>Hormesis Workspace 1.0.0</h1><p>Production update notifier + electron-updater, served from localhost.</p><div id="toast" class="card">Checking for updates…</div><script>window.showToast=t=>{const box=document.getElementById('toast');box.replaceChildren();const title=document.createElement('h2');title.textContent=t.title;box.append(title);const detail=document.createElement('p');detail.textContent=t.detail;box.append(detail);for(const a of t.actions||[]){const b=document.createElement('button');b.textContent=a.label;b.dataset.action=a.action;b.onclick=()=>{window.proof.action(a.action);if(a.action==='dismiss')box.textContent='Later selected — app is still running. No restart.'};box.append(b)}};</script>`
  const apps = []
  for (const version of ['1.0.0', '1.0.1']) {
    const app = join(work, `Hormesis Update Proof ${version}.app`)
    await packageStep(`clone ${version}`, 'cp', ['-c', '-R', join(root, 'node_modules/electron/dist/Electron.app'), app])
    const plist = join(app, 'Contents/Info.plist')
    for (const [key, value] of Object.entries({ CFBundleIdentifier: 'com.hormesislabs.workspace.updateproof', CFBundleName: 'Hormesis Update Proof', CFBundleExecutable: 'Hormesis Update Proof', CFBundleShortVersionString: version, CFBundleVersion: version })) {
      diskCheck(`before ${version} plist ${key}`)
      execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist])
    }
    renameSync(join(app, 'Contents/MacOS/Electron'), join(app, 'Contents/MacOS/Hormesis Update Proof'))
    const resources = join(app, 'Contents/Resources')
    const appDir = join(resources, 'app')
    diskCheck(`before ${version} resources`)
    mkdirSync(appDir)
    writeFileSync(join(appDir, 'package.json'), JSON.stringify({ name: 'hormesis-update-proof', version, main: 'main.cjs' }))
    writeFileSync(join(appDir, 'main.cjs'), readFileSync(join(work, 'main.cjs')))
    writeFileSync(join(appDir, 'preload.cjs'), "const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('proof',{action:action=>ipcRenderer.invoke('toast:action',{toastId:'proof',action})})")
    writeFileSync(join(appDir, 'index.html'), html)
    writeFileSync(join(resources, 'app-update.yml'), `provider: generic\nurl: ${url}\nupdaterCacheDirName: hormesis-update-proof-${process.pid}\n`)
    // Local ad-hoc sealing permits launch after changing the Electron bundle.
    // This is NOT Developer ID signing or notarization, and proves no upgrade
    // signature acceptance (the fixture checks the real installed-app Team
    // requirement above, but omits native candidate signature staging).
    await packageStep(`ad-hoc seal ${version}`, '/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app])
    apps.push(app)
  }
  const zipName = `Hormesis-Workspace-1.0.1-${process.arch}-mac.zip`
  const zip = join(feed, zipName)
  await packageStep('ZIP 1.0.1', '/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', apps[1], zip])
  const bytes = readFileSync(zip)
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  writeFileSync(join(feed, 'latest-mac.yml'), `version: 1.0.1\nfiles:\n  - url: ${zipName}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${zipName}\nsha512: ${sha512}\nreleaseDate: '${new Date().toISOString()}'\n`)
  writeFileSync(join(evidence, 'proof-build.json'), JSON.stringify({ from: '1.0.0', to: '1.0.1', url, apps, zip, sha512, size: bytes.length, unsigned: true, signatureVerification: 'actual production Team assertion on installed-app codesign output; native candidate staging omitted, not proof of signed installation' }, null, 2))
  const env = { ...process.env, HORMESIS_E2E: '0' }
  delete env.ELECTRON_RUN_AS_NODE
  diskCheck('before app download proof')
  child = spawn(join(apps[0], 'Contents/MacOS/Hormesis Update Proof'), [], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let diskFailure
  const diskMonitor = setInterval(() => {
    try { const stats = statfsSync(root); if (stats.bavail * stats.bsize / 1024 ** 3 < 9) diskCheck('during app download') }
    catch (error) { diskFailure = error; child.kill('SIGKILL') }
  }, 250)
  let output = ''
  child.stdout.on('data', b => { output += b; process.stdout.write(b) })
  child.stderr.on('data', b => { output += b; process.stderr.write(b) })
  const timeout = setTimeout(() => child.kill('SIGTERM'), 120_000)
  const code = await new Promise(resolve => child.once('exit', resolve))
  clearTimeout(timeout)
  clearInterval(diskMonitor)
  diskCheck('after app download proof')
  writeFileSync(join(evidence, 'app.log'), output)
  if (diskFailure) throw diskFailure
  if (code !== 0 || !existsSync(join(evidence, 'update-ready.png')) || !existsSync(join(evidence, 'later-kept-running.png'))) throw new Error(`Proof failed: exit ${code}`)
  if (!requests.some(r => r.path.includes('latest-mac.yml')) || !requests.some(r => r.path.includes(zipName))) throw new Error('Expected real metadata and ZIP requests')
  console.log('PASS: packaged 1.0.0 fetched metadata + ZIP for 1.0.1, offered restart, Later kept running; unsigned fixture only.')
} finally {
  child?.kill()
  writeFileSync(join(evidence, 'server-requests.json'), JSON.stringify(requests, null, 2))
  server.closeAllConnections()
  server.close()
}
