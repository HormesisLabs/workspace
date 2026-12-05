import { app } from 'electron'
import { createFirstBriefLedger, handbookDir, loadHandbook } from './agent-handbook'
import type { HandbookFiles } from '../../shared/agent-handbook'

/** The handbook this running app shipped with. */
export function appHandbook(): HandbookFiles {
  return loadHandbook(handbookDir(app.getAppPath()))
}

/** One ledger for the process: POST /api/panes arms it, queue-input and graph briefs take from it. */
export const firstBriefs = createFirstBriefLedger(appHandbook)
