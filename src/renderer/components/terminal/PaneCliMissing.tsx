import { AGENT_CLIS } from '../../../shared/agent-cli'
import { useAgentPaneRows } from '../../stores/agentPaneStates'
import './pane-cli-missing.css'

/**
 * First run D1 / N1: the agent CLI this pane tried to start isn't installed.
 * The pane's own text says so, but a URL in terminal output is not a button,
 * and the toast is (rightly) suppressed while the user is looking at this
 * pane — so the pane carries the action itself. Workspace never installs it.
 */
export function PaneCliMissing({ sessionId }: { sessionId: string }) {
  const row = useAgentPaneRows().find((r) => r.sessionId === sessionId)
  const cli = row?.availability === 'antigravity-missing' ? 'antigravity' : row?.availability === 'claude-missing' ? 'claude' : row?.availability === 'codex-missing' ? 'codex' : null
  if (!cli) return null
  const { name, installUrl } = AGENT_CLIS[cli]
  return (
    <div className="pane-cli-missing" role="status" data-test="pane-cli-missing">
      <span className="pane-cli-missing-text">{name} isn't installed on this computer. Install it, then start the agent again.</span>
      <button type="button" className="pane-cli-missing-action" onClick={() => void window.workspace.openExternalUrl(installUrl)}>
        Install {name}
      </button>
    </div>
  )
}
