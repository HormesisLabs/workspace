import { FEATURES } from './feature-flags'

/**
 * "Report a bug" (401, founder card 6cba1ff9, 10 Oct): the text Help → Report a bug… puts in the user's own mail draft,
 * the same text for the clipboard, and the diagnostics file. Pure: every value that can appear is a parameter here.
 *
 * PRIVACY RULE: the pre-filled text is an allowlist, not a redaction. Four facts (app version, OS, chip, architecture)
 * and, in the diagnostics file, a few numbers and our own flag names. No log line, error message, path, project or
 * agent name, account or token is an input, so none can be an output. Each fact is also checked against a FIXED LIST
 * (401 r2): a version is digits and dots with at most one of our own build channels, a chip is one of the known model
 * names in full, an architecture is arm64 or x64. A value that is not on its list prints as "unknown" or as a fixed
 * word chosen here; no part of an unrecognised value is ever copied into the report.
 */

export const BUG_REPORT_ADDRESS = 'biro@hormesislabs.com'
export const BUG_REPORT_SUBJECT = 'Hormesis Workspace alpha bug'

export interface BugFacts {
  version: string
  /** process.platform */
  platform: string
  /** The OS's own version number, e.g. "15.5". */
  osVersion: string
  /** CPU model, e.g. "Apple M3 Pro". */
  chip: string
  /** process.arch */
  arch: string
}

export interface Diagnostics extends BugFacts {
  memoryGb: number
  cores: number
  /** An x64 build running translated on Apple Silicon. */
  translated: boolean
  uptimeMinutes: number
  windows: number
  /** Names of the FEATURES flags that are on in this build. */
  flags: readonly string[]
}

const UNKNOWN = 'unknown'
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** "1.0.0", or "1.0.0-founder.288" with one of our own build channels. Any other qualifier is "unknown". */
export function versionFact(v: unknown): string {
  const s = str(v)
  return /^\d{1,4}\.\d{1,4}\.\d{1,5}(-(founder|alpha|beta|rc)\.\d{1,6})?$/.test(s) ? s : UNKNOWN
}

/** "15.5", "10.0.26100": digits and dots, the whole value. A Linux kernel release ("6.8.0-45-generic") is "unknown". */
export function osVersionFact(v: unknown): string {
  const s = str(v)
  return /^\d{1,5}(\.\d{1,6}){0,3}$/.test(s) ? s : UNKNOWN
}

const OS_NAMES: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
const ARCHS = new Set(['arm64', 'x64'])
export const archFact = (v: unknown): string => (ARCHS.has(str(v)) ? str(v) : UNKNOWN)

/** The whole of a known Apple model name: "Apple M1" … "Apple M5", with Pro, Max or Ultra. */
const APPLE_CHIP = /^Apple M[1-5]( (Pro|Max|Ultra))?$/

/**
 * The chip, from a fixed list. Only a value that IS a known Apple model in full is printed as given; any other value
 * contributes nothing of its own text: at most its vendor ("Intel", "AMD") is read off its first word, else the Mac's
 * family follows from the architecture, else "unknown". No word of an unrecognised model string is ever kept.
 */
export function chipFact(v: unknown, platform?: unknown, arch?: unknown): string {
  const s = str(v)
  if (APPLE_CHIP.test(s)) return s
  if (/^Intel(\(R\))?(\s|$)/.test(s)) return 'Intel'
  if (/^AMD(\s|$)/.test(s)) return 'AMD'
  if (str(platform) !== 'darwin') return UNKNOWN
  return archFact(arch) === 'arm64' ? 'Apple silicon' : archFact(arch) === 'x64' ? 'Intel' : UNKNOWN
}

const count = (n: unknown, max: number): number => (typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : 0)

export function factLines(f: BugFacts): string[] {
  return [
    `Hormesis Workspace ${versionFact(f.version)}`,
    `${OS_NAMES[str(f.platform)] ?? 'Unknown system'} ${osVersionFact(f.osVersion)}`,
    `${chipFact(f.chip, f.platform, f.arch)}, ${archFact(f.arch)}`,
  ]
}

/** The mail body: an empty template, one line on the diagnostics file, then the facts. `null` = no facts known. */
export function bugReportBody(f: BugFacts | null): string {
  return [
    'What happened:',
    '',
    '',
    'What I expected:',
    '',
    '',
    'To add more detail: Help → Save diagnostics…, then attach the file.',
    ...(f ? ['', '--', ...factLines(f)] : []),
  ].join('\n')
}

/** mailto: with the address, the subject and the body above. Nothing else is ever put in the link. */
export function bugReportMailto(f: BugFacts | null): string {
  return `mailto:${BUG_REPORT_ADDRESS}?subject=${encodeURIComponent(BUG_REPORT_SUBJECT)}&body=${encodeURIComponent(bugReportBody(f))}`
}

/** For webmail or no mail program: the same report as plain text, with where to send it. */
export function bugReportClipboard(f: BugFacts | null): string {
  return [`To: ${BUG_REPORT_ADDRESS}`, `Subject: ${BUG_REPORT_SUBJECT}`, '', bugReportBody(f)].join('\n')
}

export const DIAGNOSTICS_FILE_NAME = 'hormesis-workspace-diagnostics.txt'

/** The diagnostics file, in full. Facts, numbers and the names of our own flags; see the privacy rule above. */
export function diagnosticsText(d: Diagnostics): string {
  const known = new Set(Object.keys(FEATURES))
  const flags = [...new Set(d.flags.filter((n) => typeof n === 'string' && known.has(n)))].sort()
  return [
    'Hormesis Workspace diagnostics',
    'This file holds only what is listed here. Attach it to your bug report if you wish.',
    '',
    ...factLines(d),
    `Memory: ${count(d.memoryGb, 4096)} GB`,
    `Processor cores: ${count(d.cores, 1024)}`,
    `Running translated (Rosetta): ${d.translated === true ? 'yes' : 'no'}`,
    `Running for: ${count(d.uptimeMinutes, 5_256_000)} min`,
    `Open windows: ${count(d.windows, 999)}`,
    `Features on: ${flags.length ? flags.join(', ') : 'none'}`,
    '',
  ].join('\n')
}
