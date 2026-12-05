import { app } from 'electron'
import { join } from 'node:path'
import { getLogger } from '../logger'
import { SecretExecRuns } from './exec-runs'

let runs: SecretExecRuns | undefined
let stopping = false
export function secretExecRuns(): SecretExecRuns {
  if (!runs) {
    runs = new SecretExecRuns(join(app.getPath('userData'), 'secrets', 'exec-runs.json'), line => getLogger('secrets').info(line))
    if (stopping) runs.stop()
  }
  return runs
}
export function stopSecretExecRuns(): void { stopping = true; runs?.stop() }
/** Health reads must not initialize or rewrite the recovery journal. */
export function secretExecHealthSnapshot(): ReturnType<SecretExecRuns['list']> { return runs?.list() ?? [] }
