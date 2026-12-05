import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

const licenseFile = /^(?:licen[cs]e|copying|notice|third[-_ ]?party[-_ ]?(?:notices|licenses))(?:[. _-]|$)/i

function packagedTexts(dir, root = dir) {
  const texts = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const path = join(dir, entry.name)
    if (entry.isDirectory() && !['node_modules', '.git', 'build'].includes(entry.name)) {
      texts.push(...packagedTexts(path, root))
    } else if (entry.isFile() && licenseFile.test(entry.name) && !/\.(?:[cm]?js|ts|json|map)$/i.test(entry.name)) {
      const body = readFileSync(path, 'utf8').trim()
      if (!body || body.includes('\0')) throw new Error(`Invalid notice in ${path}`)
      texts.push([relative(root, path), body])
    }
  }
  return texts
}

function packageMetadata(dir, name, version) {
  const metadata = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  if (metadata.name !== name || metadata.version !== version) throw new Error(`Install the locked ${name}@${version} before generating notices`)
  return metadata
}

function textsFor(repo, key, name, pkg, inputs) {
  // All native Koffi platform packages come from its monorepo at the same version
  // with the same MIT licence. Only the host variant is installed by npm ci.
  if (name.startsWith('@koromix/koffi-') && pkg.optional && pkg.license === 'MIT') {
    const parent = join(repo, 'node_modules/koffi')
    packageMetadata(parent, 'koffi', pkg.version)
    return [['Koffi LICENSE.txt', readFileSync(join(parent, 'LICENSE.txt'), 'utf8').trim()]]
  }
  const root = realpathSync(join(repo, 'node_modules'))
  const dir = realpathSync(join(repo, key))
  const rel = relative(root, dir)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error(`Package escapes node_modules: ${key}`)
  const metadata = packageMetadata(dir, name, pkg.version)
  const texts = packagedTexts(dir)
  if (texts.length) return texts

  if (name === 'cookie-signature' && pkg.license === 'MIT') {
    const readme = readFileSync(join(dir, 'Readme.md'), 'utf8')
    const heading = /^## License[^\S\n]*$/im.exec(readme)
    if (heading) {
      const license = readme.slice(heading.index + heading[0].length).split(/\n## /)[0].trim()
      if (/Permission is hereby granted/.test(license)) return [['Readme.md · License', license]]
    }
  }
  // These releases declare their licence in their npm manifests but provide no
  // separate licence file. Use the complete declared terms and retain authorship.
  if (name === 'drizzle-orm' && pkg.version === '0.45.4' && metadata.license === 'Apache-2.0') {
    // The project's copy fills in the example attribution in the appendix. The
    // dependency gets the standard Apache terms, without a Hormesis copyright.
    const license = inputs('LICENSE').replace(/^   Copyright 2026 Hormesis Labs$/m, '   Copyright [yyyy] [name of copyright owner]')
    return [['package manifest · Drizzle Team · Apache License, Version 2.0', license.trim()]]
  }
  if (name === 'lazy-val' && pkg.version === '1.0.5' && metadata.license === 'MIT') {
    const mit = inputs('scripts/notice-inputs/Feather-MIT.txt')
    const start = mit.indexOf('Permission is hereby granted')
    if (start >= 0) return [['package manifest · Vladimir Krivosheev · MIT', mit.slice(start).trim()]]
  }
  throw new Error(`Missing full licence terms for ${name}@${pkg.version}`)
}

export function productionNotices(repo, lockText, inputs = path => readFileSync(join(repo, path), 'utf8')) {
  const byText = new Map()
  function record(label, body) {
    const normalized = body.replace(/\r\n/g, '\n')
    const labels = byText.get(normalized) ?? new Set()
    labels.add(label)
    byText.set(normalized, labels)
  }
  for (const [key, pkg] of Object.entries(JSON.parse(lockText).packages)) {
    if (!key || pkg.dev || pkg.devOptional) continue
    if (!/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+)(?:\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+)*$/.test(key) ||
        key.split('/').some(part => part === '.' || part === '..')) throw new Error(`Invalid npm package path: ${key}`)
    const name = pkg.name ?? key.split('node_modules/').at(-1)
    for (const [file, body] of textsFor(repo, key, name, pkg, inputs)) record(`${name}@${pkg.version} · ${file}`, body)
  }
  for (const [label, file] of [['Lucide icon geometry', 'Lucide-ISC.txt'], ['Feather icon geometry', 'Feather-MIT.txt']]) {
    record(label, inputs('scripts/notice-inputs/' + file).trim())
  }
  return [...byText].map(([body, names]) => [...names].sort().join('\n') + '\n\n' + body).join('\n\n' + '='.repeat(72) + '\n\n') + '\n'
}

/** Production packages from package-lock.json → THIRD_PARTY_LICENSES.txt text, plus the licences that are not Apache-compatible. */
export function thirdPartyLicenses(lockText) {
  const lock = JSON.parse(lockText)
  const rows = new Map()
  for (const [key, p] of Object.entries(lock.packages ?? {})) {
    if (!key || p.dev || p.devOptional) continue
    const name = p.name ?? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)
    rows.set(`${name}@${p.version}`, p.license ?? 'UNKNOWN')
  }
  const COMPATIBLE = /^(?:MIT|ISC|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|0BSD|BlueOak-1\.0\.0|Python-2\.0|Unlicense|CC0-1\.0|\(MIT OR WTFPL\)|\(BSD-2-Clause OR MIT OR Apache-2\.0\)|MIT OR Apache-2\.0|\(MIT OR Apache-2\.0\))$/
  const incompatible = [...rows].filter(([, l]) => !COMPATIBLE.test(l)).map(([p, l]) => `${p}  ${l}`)
  const counts = {}
  for (const l of rows.values()) counts[l] = (counts[l] ?? 0) + 1
  const text = 'Third-party software in Hormesis Workspace (production npm packages, from package-lock.json).\n' +
    'Electron (MIT) also ships Chromium and Node.js notices as LICENSES.chromium.html inside the app.\n' +
    'Full licence texts and attribution notices follow the package index.\n\n' +
    `Summary: ${Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} (${n})`).join(', ')}\n\n` +
    [...rows].sort(([a], [b]) => a.localeCompare(b)).map(([p, l]) => `${p}  ${l}`).join('\n') + '\n'
  return { text, incompatible, count: rows.size }
}


export function fullThirdPartyLicenses(repo, lockText, inputs) {
  const index = thirdPartyLicenses(lockText)
  return { ...index, text: index.text + '\n' + productionNotices(repo, lockText, inputs) }
}
