/**
 * Tiny zero-dependency delimited-text parser for the Preview table view.
 *
 * Handles RFC-4180-style quoting: a field wrapped in double quotes may contain
 * the delimiter, line breaks, and escaped quotes (`""` → `"`). Lenient on the
 * edges (a bare `"` mid-field just toggles quote mode), which matches what
 * spreadsheets emit in practice. Used to render `.csv` (comma) and `.tsv`
 * (tab) files as an actual table instead of raw monospace text.
 */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0
  const n = text.length
  while (i < n) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        // `""` inside a quoted field is a single literal quote.
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i++
        continue
      }
      field += ch
      i++
      continue
    }
    if (ch === '"') {
      inQuotes = true
      i++
      continue
    }
    if (ch === delimiter) {
      row.push(field)
      field = ''
      i++
      continue
    }
    if (ch === '\r') {
      // Normalize CRLF → LF: swallow the CR, the LF ends the row.
      i++
      continue
    }
    if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i++
      continue
    }
    field += ch
    i++
  }
  // Flush the trailing field/row, unless the input ended cleanly on a newline
  // with nothing buffered (which would otherwise add a spurious empty row).
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

/** Delimiter for a table-kind extension: tab for `.tsv`, comma otherwise. */
export function delimiterForExt(ext: string): string {
  return ext === '.tsv' ? '\t' : ','
}
