import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'

/**
 * The first-run sample project: a small, made-up codebase a new user can point
 * an agent at before trusting it with their own work. Everything in it is
 * fictional. It lives in Workspace's own data folder (never in the user's
 * home or CLI config), and creating it again leaves the user's edits alone.
 */

export const SAMPLE_PROJECT_NAME = 'Sample: Harbour Tides'

const FILES: Record<string, string> = {
  'README.md': `# Harbour Tides (sample project)

Hormesis Workspace made this folder so you can try an agent without pointing it at your own code.
Every name, place and number in it is made up.

A tiny web page that lists tomorrow's tides for three fictional harbours.
Open \`index.html\` in a browser to see it.

## Things to ask an agent
- "Add a search box that filters the harbours by name."
- "Sort the tides by time and mark the next high tide."
- "Write a test for \`nextHighTide\` in app.js."
`,
  'CLAUDE.md': `# Harbour Tides — agent notes

Sample project created by Hormesis Workspace. All data is fictional.
- Plain HTML + JavaScript, no build step. \`index.html\` loads \`tides.js\` (the data) and \`app.js\`.
- Keep it dependency-free. Ask before adding files outside this folder.
`,
  'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Harbour Tides</title>
  <style>
    body { font: 15px/1.5 system-ui, sans-serif; margin: 24px; max-width: 640px; }
    h2 { margin-bottom: 4px; }
    li { font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <h1>Harbour Tides</h1>
  <p>Tomorrow's tides for three made-up harbours.</p>
  <main id="harbours">Loading…</main>
  <script src="tides.js"></script>
  <script src="app.js"></script>
</body>
</html>
`,
  'app.js': `// Renders the tides from tides.js into the page. Sample project: all data is fictional.
// tides.js sets window.TIDES (a script, not fetch, so the page also works opened as a file).
function load() {
  const data = window.TIDES
  const root = document.getElementById('harbours')
  root.replaceChildren()
  for (const harbour of data.harbours) {
    const section = document.createElement('section')
    const title = document.createElement('h2')
    title.textContent = harbour.name
    section.appendChild(title)
    const list = document.createElement('ul')
    for (const tide of harbour.tides) {
      const item = document.createElement('li')
      item.textContent = tide.time + ' · ' + tide.kind + ' · ' + tide.heightM.toFixed(1) + ' m'
      list.appendChild(item)
    }
    section.appendChild(list)
    root.appendChild(section)
  }
}

// TODO: return the first high tide at or after \`now\` ("HH:MM"), or null.
function nextHighTide(tides, now) {
  return null
}

load()
`,
  'tides.js': '// Sample project: every harbour and number here is made up.\nwindow.TIDES = ' + JSON.stringify({
    harbours: [
      { name: 'Gullwick', tides: [
        { time: '04:12', kind: 'high', heightM: 4.1 }, { time: '10:31', kind: 'low', heightM: 0.9 },
        { time: '16:40', kind: 'high', heightM: 4.3 }, { time: '22:58', kind: 'low', heightM: 0.7 },
      ] },
      { name: 'Saltmere', tides: [
        { time: '05:03', kind: 'high', heightM: 3.2 }, { time: '11:20', kind: 'low', heightM: 1.1 },
        { time: '17:29', kind: 'high', heightM: 3.4 }, { time: '23:44', kind: 'low', heightM: 1.0 },
      ] },
      { name: 'Port Ellery', tides: [
        { time: '03:47', kind: 'high', heightM: 5.0 }, { time: '10:02', kind: 'low', heightM: 0.4 },
        { time: '16:11', kind: 'high', heightM: 5.2 }, { time: '22:26', kind: 'low', heightM: 0.3 },
      ] },
    ],
  }, null, 2) + '\n',
}

/** Create (or reuse) the sample folder under `dataDir`; returns its path. Existing files are never overwritten. */
export function ensureSampleProject(dataDir: string): string {
  const root = join(dataDir, 'sample-project', 'harbour-tides')
  mkdirSync(root, { recursive: true })
  for (const [name, body] of Object.entries(FILES)) {
    const path = join(root, name)
    if (!existsSync(path)) writeFileSync(path, body, 'utf8')
  }
  return root
}
