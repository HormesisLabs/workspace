import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hermeticEnv } from '../../shared/hermetic-env'
import type { Domain } from '../../shared/types'
import type { SplitNode } from '../../shared/splitTree'

/**
 * 288 (286 polish audit #18 #20 #21 #22 #33 #34 #35 #36), measured in Chromium on the REAL components with the app's
 * CSS (every component stylesheet, then index.css through Tailwind — main.tsx's order). happy-dom does no layout, so
 * the markup is rendered here and laid out in headless Chromium, light and dark. The page has a doctype: in quirks mode
 * Chromium drops the line strut, and the radio defect (#36, a 16 px parent line under an 11 px label) disappears.
 *
 * Pinned (286 measured the left value on release259):
 *   sidebar   one text edge: Search / Issues / section labels / depth-0 projects at x 36 (projects were 54, depth 1 70),
 *             first-column glyphs centred at x 22; every row 28 (nav rows were 32); every section band 28;
 *             nav 13/500 and a project never outranks it (project was 15/600 over nav 14/400); ⌘ hints 10 mono (were 9);
 *             no sidebar text off the scale {10…15}.
 *   settings  no text under 10 px (field labels and hints were 9); labels and hints 11; sliders' accent-color is
 *             --accent in both themes (was the browser's blue); the radio dot centred on its label (was 6.5 px above).
 *   palette   section labels 10/600 (were 9), rows 24 high at 11 px (were 32 at 14), secondary 10.
 *   glyph     a project letter is drawn only at ≥ 10 px (the 16 px sidebar tile); smaller tiles (dock 14 / 10 / 9 px
 *             text) show the plain tile, never a 7 / 5 / 4.5 px letter.
 */

vi.mock('../components/terminal/TerminalGrid', () => ({ TerminalGrid: () => <div data-testid="grid" /> }))
vi.mock('../components/terminal/PreviewPanel', () => ({ PreviewPanel: () => null }))
vi.mock('../components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: () => null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))
vi.mock('react-resizable-panels', async () => {
  const React = await import('react')
  const Panel = React.forwardRef((p: { children?: React.ReactNode }, ref) => {
    React.useImperativeHandle(ref, () => ({ isCollapsed: () => false, expand() {}, collapse() {}, resize() {}, getSize: () => 30 }))
    return <div>{p.children}</div>
  })
  return { Panel, PanelGroup: (p: { children?: React.ReactNode }) => <div>{p.children}</div>, PanelResizeHandle: () => <div /> }
})

/** window.workspace: every call resolves (undefined unless `data` answers), `on*` returns an unsubscribe. */
function workspaceApi(data: Record<string, (...args: never[]) => unknown>, path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' || p === 'agentPanesPoll' ? undefined : workspaceApi(data, [...path, p])),
    apply: (_t, _this, args) => {
      const key = path.join('.')
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) return () => {}
      return Promise.resolve(data[key]?.(...(args as never[])))
    },
  })
}

const { WorkspaceLayout } = await import('./WorkspaceLayout')
const { SettingsOverlay } = await import('../components/shared/SettingsOverlay')
const { ProjectGlyph } = await import('../components/shared/ProjectGlyph')
const { SidebarProjectTile } = await import('../components/sidebar/SidebarProjectTile')
const { useHome } = await import('../lib/open-home')
const { useTerminalStore } = await import('../stores/terminalStore')
type TerminalTab = import('../stores/terminalStore').TerminalTab

const FOLDER = { id: 'd-folder', name: 'Hormesis', isActive: true, parentId: null } as unknown as Domain
const CORE = { id: 'd-core', name: 'HomeroomCore', isActive: true, parentId: 'd-folder', projectPath: '/core' } as unknown as Domain
const ROBO = { id: 'd-robo', name: 'Roboshop', isActive: true, parentId: null, projectPath: '/robo' } as unknown as Domain
const LOG = { id: 'd-log', name: 'LogRaven', isActive: true, parentId: null, projectPath: '/log', iconDataUrl: null, colorId: null } as unknown as Domain
const leaf = (id: string, title: string): TerminalTab => ({ id, domainId: 'd-robo', cwd: '/robo', title, activePaneId: `${id}-p`, tree: { kind: 'leaf', id: `${id}-p`, sessionId: `${id}-s`, paneKind: 'claude' } as SplitNode })
const SETTINGS = { ui: {}, notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true }, session: {}, general: { scanRoot: null, agentApprovals: { claude: 'auto', codex: 'auto' } }, railway: { hasToken: false, hasWebhookSecret: false } }

const chromium = (() => {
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

type Text = { text: string; fs: number; fw: number; mono: boolean; x: number }
type Row = { text: string; h: number; labelX: number; iconCx: number | null; fs: number; fw: number; depth: number }
type Side = { chevrons: { text: string; w: number; h: number; rowH: number }[]; nav: Row[]; hints: Text[]; sections: { text: string; band: number; button: number; labelX: number }[]; projects: Row[]; agents: Row[]; text: Text[] }
type Glyph = { at: string; tile: number; letter: boolean; letterPx: number }
type Measured = {
  theme: string
  side: Side
  palette: { sections: { text: string; fs: number; fw: number }[]; rows: { h: number; fs: number }[]; subs: number[] }
  settings: Record<string, { text: Text[]; sliders: { accent: string; token: string }[]; radios: { label: string; dcy: number }[]; labels: Text[]; hints: Text[] }>
  glyphs: Glyph[]
}
let measured: Measured[] = []
afterEach(() => { cleanup() })

describe.skipIf(!chromium)('288 sidebar, settings, palette and project glyph on the type scale and grid (Chromium)', () => {
  beforeAll(async () => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => {}
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    useTerminalStore.getState().hydrate({ tabs: { 'robo-1': leaf('robo-1', 'Robo lead'), 'robo-2': leaf('robo-2', 'Ingest') }, tabsByDomain: { 'd-robo': ['robo-1', 'robo-2'] }, activeTabByDomain: { 'd-robo': 'robo-1' } })
    ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({ 'settings.get': () => SETTINGS, 'instance.info': () => ({ secondary: false, reason: null }), listDomains: () => [FOLDER, CORE, ROBO, LOG] })
    useHome.setState({ open: false, terminal: undefined })

    // Sidebar: the real WorkspaceLayout with a folder (depth-1 child), an active project with agents, a plain project.
    const app = render(<WorkspaceLayout domains={[FOLDER, CORE, ROBO, LOG]} activeDomain={ROBO} onSelectDomain={() => {}} />)
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    const robo = [...document.querySelectorAll('[data-project-row="d-robo"] [role="button"].sb-chev')][0] as HTMLElement | undefined
    if (robo && !document.querySelector('.sb-type-agent')) await act(async () => { fireEvent.click(robo); await new Promise(r => setTimeout(r, 10)) })
    const aside = document.querySelector('aside.sidebar-type')!.outerHTML
    // Palette: opened from the sidebar's Search row, as the founder does.
    fireEvent.click(screen.getAllByTitle(/^Search/)[0])
    await act(async () => { await new Promise(r => setTimeout(r, 10)) })
    const palette = (document.querySelector('button[data-idx]')!.closest('.fixed') as HTMLElement).outerHTML
    app.unmount()

    const settings: Record<string, string> = {}
    for (const tab of ['appearance', 'workspace', 'notifications'] as const) {
      const s = render(<SettingsOverlay onClose={() => {}} initialTab={tab} />)
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      settings[tab] = s.container.innerHTML; s.unmount()
    }
    // The dock's three glyph sizes (286 #18: header 14 px, pane strip 10, floating label 9) and the sidebar tile.
    const g = render(<div>{[14, 10, 9].map(px => <span key={px} data-glyph-at={`text ${px}px`} style={{ fontSize: px }}><ProjectGlyph project={LOG} /></span>)}<span data-glyph-at="sidebar tile"><SidebarProjectTile project={LOG} /></span></div>)
    const glyphs = g.container.innerHTML; g.unmount()

    const all = [aside, palette, glyphs, ...Object.values(settings)].join('')
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const css = cssFiles('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n') + '\n' + (await postcss([tailwind({ content: [{ raw: all }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css
    const script = `import { chromium } from '@playwright/test'
      let input=''; for await (const c of process.stdin) input+=c
      const { exe, css, aside, palette, glyphs, settings }=JSON.parse(input), out=[]
      const browser=await chromium.launch({ executablePath:exe })
      const page=await browser.newPage({ viewport:{width:1512,height:945},deviceScaleFactor:1 })
      const doc=(theme,body)=>'<!doctype html><html data-theme="'+theme+'"><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui">'+body+'</body></html>'
      const lib='window.__t=(root)=>[...root.querySelectorAll("*")].filter(e=>{const r=e.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=="none"&&s.visibility!=="hidden"&&[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())}).map(e=>{const s=getComputedStyle(e);const rg=document.createRange();rg.selectNodeContents([...e.childNodes].find(n=>n.nodeType===3&&n.textContent.trim()));const r=rg.getBoundingClientRect();return {text:e.textContent.trim().slice(0,32),fs:parseFloat(s.fontSize),fw:+s.fontWeight,mono:/mono|Menlo/i.test(s.fontFamily),x:+r.x.toFixed(1),cy:+((r.top+r.bottom)/2).toFixed(1)}})'
      try {
        for (const theme of ['light','dark']) {
          const m={theme}
          await page.setContent(doc(theme,'<div style="display:flex;height:945px">'+aside+'</div>')); await page.addScriptTag({content:lib})
          m.side=await page.evaluate(()=>{
            const a=document.querySelector('aside'), ax=a.getBoundingClientRect().x
            const tx=(e)=>{const t=[...e.childNodes].find(n=>n.nodeType===3&&n.textContent.trim());const rg=document.createRange();rg.selectNodeContents(t||e);return +(rg.getBoundingClientRect().x-ax).toFixed(1)}
            const cx=(e)=>e?+(((e.getBoundingClientRect().left+e.getBoundingClientRect().right)/2)-ax).toFixed(1):null
            const fsw=(e)=>{const s=getComputedStyle(e);return {fs:parseFloat(s.fontSize),fw:+s.fontWeight,mono:/mono|Menlo/i.test(s.fontFamily)}}
            const bx=(e)=>+(e.getBoundingClientRect().x-ax).toFixed(1)
            const row=(r,label,icon,box)=>({text:r.textContent.trim().slice(0,24),h:+r.getBoundingClientRect().height.toFixed(1),labelX:box?bx(label):tx(label),iconCx:cx(icon),depth:Math.round((parseFloat(getComputedStyle(r).getPropertyValue('--sb-indent'))||0)/16),...fsw(label)})
            const nav=[...a.querySelectorAll('.sb-nav-row, button')].filter(b=>!b.closest('nav')&&/^(Search|Issues|Daily|Claude sessions|Settings)$/.test([...b.querySelectorAll('span')].map(s=>s.textContent.trim()).find(t=>/^(Search|Issues|Daily|Claude sessions|Settings)$/.test(t))||''))
            const navRows=nav.map(b=>{const label=[...b.querySelectorAll('span')].find(s=>/^(Search|Issues|Daily|Claude sessions|Settings)$/.test(s.textContent.trim()));return row(b,label,b.querySelector('svg'))})
            const hints=nav.flatMap(b=>[...b.querySelectorAll(':scope > span')].filter(s=>!s.querySelector('svg')&&!/^(Search|Issues|Daily|Claude sessions|Settings)$/.test(s.textContent.trim())&&s.textContent.trim()).map(s=>({text:s.textContent.trim(),...fsw(s),x:0})))
            const sections=[...a.querySelectorAll('.sidebar-section-head')].map(h=>({text:h.textContent.trim().slice(0,12),band:+h.getBoundingClientRect().height.toFixed(1),button:+h.querySelector('button').getBoundingClientRect().height.toFixed(1),labelX:tx(h.querySelector('button span'))}))
            const projects=[...a.querySelectorAll('.sb-row')].filter(r=>r.querySelector('.sb-type-project')).map(r=>row(r,r.querySelector('.sb-label'),r.querySelector('.sb-icon')))
            const chevrons=[...a.querySelectorAll('.sb-row > .sb-chev[role="button"], .sb-split > .sb-chev')].map(c=>{const row=c.closest('.sb-row, .sb-split');const r=c.getBoundingClientRect();return {text:row.textContent.trim().slice(0,24),w:+r.width.toFixed(1),h:+r.height.toFixed(1),rowH:+row.getBoundingClientRect().height.toFixed(1)}})
            const agents=[...a.querySelectorAll('.sb-row')].filter(r=>r.querySelector('.sb-type-agent')||r.classList.contains('sb-type-agent')).map(r=>row(r,r.querySelector('.sb-label'),r.querySelector('.sb-icon'),true))
            return {nav:navRows,hints,sections,projects,agents,chevrons,text:window.__t(a)}
          })
          await page.setContent(doc(theme,palette)); await page.addScriptTag({content:lib})
          m.palette=await page.evaluate(()=>{const rows=[...document.querySelectorAll('button[data-idx]')];return {sections:rows.map(b=>b.previousElementSibling).filter(Boolean).map(e=>({text:e.textContent.trim(),fs:parseFloat(getComputedStyle(e).fontSize),fw:+getComputedStyle(e).fontWeight})),rows:rows.map(b=>({h:+b.getBoundingClientRect().height.toFixed(1),fs:parseFloat(getComputedStyle(b).fontSize)})),subs:rows.map(b=>b.querySelector('span:last-child:not(:first-child)')).filter(Boolean).filter(s=>s.previousElementSibling&&s.previousElementSibling.textContent.trim()).map(s=>parseFloat(getComputedStyle(s).fontSize))}})
          m.settings={}
          for (const [tab,html] of Object.entries(settings)) {
            await page.setContent(doc(theme,html)); await page.addScriptTag({content:lib})
            m.settings[tab]=await page.evaluate(()=>{
              const root=document.body
              const accent='rgb('+getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().split(/\\s+/).join(', ')+')'
              const sliders=[...document.querySelectorAll('input[type=range]')].map(i=>({accent:getComputedStyle(i).accentColor,token:accent}))
              const radios=[...document.querySelectorAll('button > span[aria-hidden].rounded-full')].map(d=>{const b=d.parentElement;const l=[...b.querySelectorAll('span')].find(s=>s!==d&&[...s.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()));const dr=d.getBoundingClientRect();const rg=document.createRange();rg.selectNodeContents(l);const lr=rg.getBoundingClientRect();return {label:l.textContent.trim(),dcy:+(((dr.top+dr.bottom)/2)-((lr.top+lr.bottom)/2)).toFixed(2)}})
              const field=[...document.querySelectorAll('label.block')]
              const labels=field.map(f=>f.firstElementChild).filter(Boolean).map(e=>window.__t(e.parentElement).find(t=>t.text===e.textContent.trim().slice(0,32))).filter(Boolean)
              const hints=field.map(f=>f.querySelector(':scope > p')).filter(Boolean).map(e=>({text:e.textContent.trim().slice(0,32),fs:parseFloat(getComputedStyle(e).fontSize),fw:+getComputedStyle(e).fontWeight,mono:false,x:0}))
              return {text:window.__t(root),sliders,radios,labels,hints}
            })
          }
          await page.setContent(doc(theme,glyphs))
          m.glyphs=await page.evaluate(()=>[...document.querySelectorAll('[data-glyph-at]')].map(h=>{const g=h.querySelector('.project-glyph'),b=g.querySelector('b');return {at:h.dataset.glyphAt,tile:+g.getBoundingClientRect().height.toFixed(1),letter:!!b&&getComputedStyle(b).display!=='none'&&b.getBoundingClientRect().width>0,letterPx:b?parseFloat(getComputedStyle(b).fontSize):0}}))
          out.push(m)
        }
      } finally { await browser.close() }
      console.log(JSON.stringify(out))`
    measured = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ exe: chromium, css, aside, palette, glyphs, settings }), encoding: 'utf8', timeout: 120000, maxBuffer: 64 << 20, env: hermeticEnv(process.env) }))
    if (process.env.HW288_OUTPUT) writeFileSync(process.env.HW288_OUTPUT, JSON.stringify(measured, null, 1))
  }, 150000)

  const SIZES = [10, 11, 12, 13, 14, 15]
  const WEIGHTS = [400, 500, 600, 650, 700]
  const each = (f: (m: Measured) => void) => { expect(measured.map(m => m.theme)).toEqual(['light', 'dark']); for (const m of measured) f(m) }

  // 376 (founder, 8 Oct: the project chevron sat 2 px from the sidebar's edge; PM: two left edges, no third): the tree's
  // chevron is the icon column (x 12–32) and a row's identity starts on the text edge (x 36), so a depth-0 project's tile
  // slot centres at x 42 and its name starts at x 56 (TREE below); the nav and the section labels keep x 22 / 36.
  it('#20 sidebar: nav and section labels at x 36, glyphs centred at x 22; the tree\'s identity on the same text edge (376): tiles from x 36, names at x 56; each depth adds 16', () => each(m => {
    const TREE = 56
    const { nav, sections, projects, agents } = m.side
    expect(nav.map(r => r.text.replace(/(⌘|Ctrl).*$/, ''))).toEqual(expect.arrayContaining(['Search', 'Issues', 'Claude sessions', 'Settings']))
    for (const r of nav) { expect(r.labelX, `${m.theme} nav ${r.text}`).toBe(36); expect(r.iconCx, `${m.theme} nav icon ${r.text}`).toBe(22) }
    expect(sections.length, 'the PROJECTS band is on screen').toBeGreaterThanOrEqual(1)
    for (const s of sections) expect(s.labelX, `${m.theme} section ${s.text}`).toBe(36)
    const top = projects.filter(p => p.depth === 0), deep = projects.filter(p => p.depth === 1)
    for (const name of ['Hormesis', 'Roboshop', 'LogRaven']) expect(top.some(p => p.text.endsWith(name)), `${m.theme} ${name} at depth 0`).toBe(true)
    expect(deep.length, 'a folder child is on screen').toBeGreaterThan(0)
    for (const p of top) { expect(p.labelX, `${m.theme} project ${p.text}`).toBe(TREE); expect(p.iconCx, `${m.theme} tile ${p.text}`).toBe(TREE - 14) }
    for (const p of deep) expect(p.labelX, `${m.theme} depth-1 project ${p.text}`).toBe(TREE + 16)
    expect(agents.length, 'agent rows are on screen').toBeGreaterThan(0)
    for (const a of agents) expect(a.labelX, `${m.theme} agent ${a.text} depth ${a.depth}`).toBe(TREE + 16 * a.depth)
  }))

  it('#21 sidebar: every row is 28 px (nav rows were 32) and every section band is 28, its toggle filling it', () => each(m => {
    const { nav, sections, projects, agents } = m.side
    for (const r of [...nav, ...projects, ...agents]) expect(r.h, `${m.theme} row ${r.text}`).toBe(28)
    for (const s of sections) {
      expect(s.band, `${m.theme} band ${s.text}`).toBe(28)
      // The toggle fills the band (28 less its 1 px bottom border), not a 15 px strip inside a padded band.
      expect(s.button, `${m.theme} band toggle ${s.text}`).toBe(27)
    }
  }))

  it('#20 r2 sidebar: every expand chevron spans its row\'s full height (10×28 target; the narrower column must not shrink the hit area)', () => each(m => {
    const { chevrons } = m.side
    expect(chevrons.length, 'clickable chevrons are on screen').toBeGreaterThan(0)
    for (const c of chevrons) { expect(c.h, `${m.theme} chevron ${c.text}`).toBe(c.rowH); expect(c.w * c.h, `${m.theme} chevron area ${c.text}`).toBeGreaterThanOrEqual(256) }
  }))

  it('#22 sidebar: nav and tree at 13 px, a project never outranks Search/Issues, hints 10 mono, nothing off the scale', () => each(m => {
    const { nav, projects, hints, text } = m.side
    for (const r of nav) expect([r.fs, r.fw], `${m.theme} nav ${r.text}`).toEqual([13, 500])
    for (const p of projects) {
      expect(p.fs, `${m.theme} project ${p.text}`).toBeLessThanOrEqual(nav[0].fs)
      expect(p.fw, `${m.theme} project ${p.text}`).toBeLessThanOrEqual(nav[0].fw)
    }
    expect(hints.length).toBeGreaterThanOrEqual(2)
    for (const h of hints) expect([h.fs, h.mono], `${m.theme} hint ${h.text}`).toEqual([10, true])
    const off = text.filter(t => !SIZES.includes(t.fs) || !WEIGHTS.includes(t.fw)).map(t => `${t.fs}/${t.fw} ${t.text}`)
    expect(off, m.theme).toEqual([])
  }))

  it('#34 settings: no text under 10 px; field labels and hints at 11', () => each(m => {
    for (const [tab, s] of Object.entries(m.settings)) {
      expect(s.text.length, tab).toBeGreaterThan(5)
      expect(s.text.filter(t => t.fs < 10).map(t => `${t.fs} ${t.text}`), `${m.theme} ${tab}`).toEqual([])
      expect(s.labels.length, `${m.theme} ${tab} field labels`).toBeGreaterThan(0)
      for (const l of s.labels) expect(l.fs, `${m.theme} ${tab} label ${l.text}`).toBe(11)
      for (const h of s.hints) expect(h.fs, `${m.theme} ${tab} hint ${h.text}`).toBe(11)
    }
    expect(Object.values(m.settings).some(s => s.hints.length > 0)).toBe(true)
  }))

  it('#35 settings: both sliders take the theme accent, never the browser default', () => each(m => {
    const { sliders } = m.settings.appearance
    expect(sliders).toHaveLength(2)
    for (const s of sliders) expect(s.accent, m.theme).toBe(s.token)
  }))

  it('#36 settings: each radio dot is centred on its label (was 6.5 px above)', () => each(m => {
    const { radios } = m.settings.workspace
    expect(radios.length).toBe(3)
    for (const r of radios) expect(Math.abs(r.dcy), `${m.theme} ${r.label}`).toBeLessThanOrEqual(0.5)
  }))

  it('#33 palette: section labels 10/600, rows 24 high at 11 px, secondary text 10 — the menus\' scale', () => each(m => {
    const { sections, rows, subs } = m.palette
    expect(sections.length).toBeGreaterThan(0)
    expect(rows.length).toBeGreaterThan(2)
    for (const s of sections) expect([s.fs, s.fw], `${m.theme} ${s.text}`).toEqual([10, 600])
    for (const r of rows) expect([r.h, r.fs], m.theme).toEqual([24, 11])
    for (const f of subs) expect(f, m.theme).toBe(10)
  }))

  it('#18 project glyph: a letter only where it is ≥ 10 px; the dock\'s small tiles are plain', () => each(m => {
    const by = Object.fromEntries(m.glyphs.map(g => [g.at, g]))
    expect(by['sidebar tile']).toMatchObject({ tile: 16, letter: true, letterPx: 10 })
    for (const at of ['text 14px', 'text 10px', 'text 9px']) expect(by[at].letter, `${m.theme} ${at} (tile ${by[at].tile}, letter ${by[at].letterPx}px)`).toBe(false)
    for (const g of m.glyphs) if (g.letter) expect(g.letterPx, `${m.theme} ${g.at}`).toBeGreaterThanOrEqual(10)
  }))
})
