import { app } from 'electron'
import { join } from 'path'
import { AccountHistory } from './history'

let history: AccountHistory | null = null
/** The app's account history (userData/account-history-v1.json). */
export function accountHistory(): AccountHistory {
  return (history ??= new AccountHistory({ file: () => join(app.getPath('userData'), 'account-history-v1.json') }))
}
