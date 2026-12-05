import { redactSecrets } from './secrets/redactor'

/** Diagnostic text only: no inference about which answer a startup screen wants. */
export function codexStartScreen(lines: readonly string[]): string {
  // Redact before clipping, including credentials split across terminal rows.
  const text = redactSecrets(lines.join('\n'))
    .replace(/\b(?:token|api[_ -]?key|password|secret)\s*[:=]\s*\S+(?:\n[A-Za-z0-9_+/.=-]{8,}(?=\n|$))*/gi, '[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|Bearer[ \t]+)[A-Za-z0-9_+/.=-]{8,}(?:\n[A-Za-z0-9_+/.=-]{8,}(?=\n|$))*/gi, '[redacted]')
    .replace(/\b[A-Za-z0-9_+/=-]{24,}\b/g, '[redacted]')
  return text.split('\n').map(line => line.trim()).filter(Boolean).slice(-8).join('\n').slice(0, 1200) || 'Startup screen has not cleared'
}
