export interface ProcessRow { pid: number; ppid: number; comm: string; command: string }

/**
 * Parse `ps -axo pid=,ppid=,comm=,command=` (no header).
 *
 * `comm` is a fixed-width, space-padded column (macOS truncates it to 16
 * bytes) and may itself contain spaces — `/Applications/Ho…` is harmless, but
 * `Google Chrome He` is not splittable on whitespace. ps aligns the command
 * column across every row, so we locate that column once for the whole table
 * and slice by position. When the table has no consistent column (hand-written
 * input, a platform that doesn't pad) each row falls back to "comm is the
 * first word".
 */
export function parsePsRows(stdout: string): ProcessRow[] {
  const lines = stdout.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '')
  const heads = lines.map((l) => /^\s*(\d+)\s+(\d+) /.exec(l))
  const parsed = lines.map((line, i) => ({ line, head: heads[i] })).filter((x): x is { line: string; head: RegExpExecArray } => x.head !== null)
  const col = commandColumn(parsed)
  const rows: ProcessRow[] = []
  for (const { line, head } of parsed) {
    const pid = Number(head[1])
    const ppid = Number(head[2])
    if (col !== null) {
      rows.push({ pid, ppid, comm: line.slice(head[0].length, col).trim(), command: line.slice(col).trim() })
      continue
    }
    const m = /^(\S+)\s*(.*)$/.exec(line.slice(head[0].length).trim())
    if (!m) continue
    rows.push({ pid, ppid, comm: m[1], command: m[2] })
  }
  return rows
}

/** The shared start index of the command column, or null when rows disagree. */
function commandColumn(parsed: Array<{ line: string; head: RegExpExecArray }>): number | null {
  if (parsed.length === 0) return null
  const commStart = parsed[0].head[0].length
  if (parsed.some((p) => p.head[0].length !== commStart)) return null
  const first = parsed[0].line
  for (let c = commStart + 1; c < first.length; c++) {
    if (first[c - 1] !== ' ' || first[c] === ' ') continue
    // Every row must have a word boundary here (or end before it). A row whose
    // comm fills the column rules out every position inside a spaced comm.
    const ok = parsed.every(({ line }) => line.length <= c || (line[c - 1] === ' ' && line[c] !== ' ' && line.slice(commStart, c).trim() !== ''))
    if (ok) return c
  }
  return null
}

