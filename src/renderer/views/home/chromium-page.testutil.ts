/** 275: real-browser measurement for chrome tests. jsdom has no layout, so a test renders the real components in jsdom,
 *  takes their markup, and measures it here in headless Chromium with the app's real CSS — in the app's ORDER: every
 *  component stylesheet first, then index.css (Tailwind + Home's rules). main.tsx imports App before './index.css', so
 *  the bundle emits index.css last and its rules win same-specificity ties; a test that loads them the other way round
 *  measures a different app (it hid the 160.png focus ring). Pattern from TerminalSplitTree.menu-layout.249.test.tsx. */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hermeticEnv } from '../../../shared/hermetic-env'

export const RENDERER = join(__dirname, '../..')

export const chromiumBinary = (() => {
  for (const root of [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    if (!root || !existsSync(root)) continue
    for (const dir of readdirSync(root).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse())
      for (const p of readdirSync(join(root, dir)).filter(d => d.startsWith('chrome-headless-shell'))) {
        const bin = join(root, dir, p, 'chrome-headless-shell'); if (existsSync(bin)) return bin
      }
  }
  return null
})()

const cssFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith('.css') && e.name !== 'index.css' ? [join(dir, e.name)] : [])

/** The app's CSS for `markup`: component stylesheets, then index.css through Tailwind (content = the markup). */
export async function appCss(markup: string): Promise<string> {
  const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
  const index = (await postcss([tailwind({ content: [{ raw: markup }] } as never)]).process(readFileSync(join(RENDERER, 'index.css'), 'utf8'), { from: undefined })).css
  return cssFiles(RENDERER).map(f => readFileSync(f, 'utf8')).join('\n') + '\n' + index
}

/** Runs `body` (an async function body with `page`, `input` in scope; it must `return` JSON-able data) once per input in
 *  Chromium and returns the results. `input` is passed through JSON. 440: the child decodes its stdin as one UTF-8 stream
 *  (`setEncoding`), so a multi-byte character split across a chunk boundary arrives whole. */
export function inChromium<T>(inputs: unknown[], body: string): T[] {
  const script = `import { chromium } from '@playwright/test'
    let raw=''; process.stdin.setEncoding('utf8'); for await (const c of process.stdin) raw+=c
    const { exe, inputs }=JSON.parse(raw), out=[]
    const browser=await chromium.launch({ executablePath:exe })
    try { for (const input of inputs) { const page=await browser.newPage({ viewport:{ width: input.width ?? 1200, height: input.height ?? 400 }, deviceScaleFactor:2 }); out.push(await (async (page, input) => { ${body} })(page, input)); await page.close() } }
    finally { await browser.close() }
    console.log(JSON.stringify(out))`
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ exe: chromiumBinary, inputs }), encoding: 'utf8', timeout: 120000, env: hermeticEnv(process.env), maxBuffer: 64 << 20 }))
}
