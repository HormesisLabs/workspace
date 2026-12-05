import { homedir } from 'os'
import { redactSecrets } from '../secrets/redactor'

/**
 * The export redactor (529, plan §5 "Frames"): what leaves this machine over a link (a message's text, a pane title,
 * a last-message tail) has every stored secret value replaced by `[redacted]`, never by `[secret:NAME]` (a name is
 * itself information the other machine has no business with), URL credentials dropped, and this machine's userData
 * and home paths replaced. Redaction is a mitigation, not a guarantee: a secret Workspace does not hold is not known.
 */
export function exportRedact(text: string, userData: string, home: string = homedir()): string {
  let out = redactSecrets(text).replace(/\[secret:[^\]\s]{0,128}\]/g, '[redacted]')
  out = out.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, '$1[redacted]@')
  for (const [p, as] of [[userData, '<workspace data>'], [home, '~']] as const) {
    if (p && p.length > 3) out = out.split(p).join(as)
  }
  return out
}
