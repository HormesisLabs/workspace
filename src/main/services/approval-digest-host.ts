import { helperBrief } from './approval-helper-host'
import { ApprovalDigest, type DigestItem } from './approval-digest'
import { ptyManager } from './pty-manager'
import { getApprovalProxyPrefsSync } from './settings'

let digest: ApprovalDigest | undefined
/** Both providers share the same per-lead window. */
export function queueApprovalDigest(item: DigestItem): boolean {
  digest ??= new ApprovalDigest((lead, text, stillWanted) => ptyManager.queueInput(lead, helperBrief(lead, text), {
    source: 'Workspace approvals', hookOnly: true, stillWanted,
  }).delivery, typeof getApprovalProxyPrefsSync === 'function' ? getApprovalProxyPrefsSync().digestMs : 60_000)
  return digest.add(item)
}
