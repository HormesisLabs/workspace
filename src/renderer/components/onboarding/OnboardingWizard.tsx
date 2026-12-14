import { bugReportMailto } from '../../../shared/bug-report'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AGENT_CLIS, type AgentCli } from '../../../shared/agent-cli'
import { FEATURES } from '../../../shared/feature-flags'
import { prettyPath } from '../../../shared/paths'
import { NeedsYouPointer } from './NeedsYouPointer'
import { GlobalConfigConsent } from './GlobalConfigConsent'
import { ProjectImport } from './ProjectImport'
import { useDomainStore } from '../../stores/domainStore'
import type { AgentBrowser } from '../../lib/agent-browser'
import './onboarding.css'

/**
 * First-run wizard (launch track 3). A stranger's first five minutes:
 *
 *   1. Welcome — what this is, and the map in three short hints.
 *   2. Your agents — is Claude Code / Codex on this computer? Links to install
 *      them; Workspace never installs them itself.
 *   3. Connect — the "What Workspace changes" consent screen (F1). Nothing is
 *      written to the user's Claude/Codex settings before this answer.
 *   4. First project — pick a folder, find projects in a folder, or open the
 *      fictional sample project.
 *   5. Start — the first agent, and what "Needs you" will look like.
 *
 * Global shortcuts are suppressed while this is mounted (see App.tsx) — it is
 * a blocking modal, and a keyboard one (QA-21): each step puts focus on its
 * primary action (`data-autofocus`) so Enter goes on, Tab stays inside the
 * dialog, and Esc closes setup like "Skip setup". The consent step focuses the
 * dialog itself: a stray Enter must never grant consent. Sets `localStorage.workspace.onboarded.v2` when finished
 * or skipped so it doesn't re-prompt.
 */

const STORAGE_KEY = 'workspace.onboarded.v2'

export function shouldShowOnboarding(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'true'
  } catch {
    return false
  }
}

export function markOnboarded(): void {
  try {
    localStorage.setItem(STORAGE_KEY, 'true')
  } catch {
    // localStorage unavailable
  }
}

/** What the wizard hands back: the project it created, and the agent to start in it. */
export interface OnboardingResult {
  domainId: string
  start?: AgentCli
  browse?: AgentBrowser
}

interface Props {
  onDone: (result?: OnboardingResult) => void
}

type Stage = 'welcome' | 'agents' | 'connect' | 'project' | 'import' | 'start'
const STEP: Record<Stage, number> = { welcome: 1, agents: 2, connect: 3, project: 4, import: 4, start: 5 }
const TITLE: Record<Stage, string> = {
  welcome: 'Welcome to Hormesis Workspace',
  agents: 'Your agents',
  connect: 'Connect Workspace to your agents',
  project: 'Add your first project',
  import: 'Find projects in a folder',
  start: 'Bring in the agents you already run',
}

interface Availability { name: string; available: boolean; binaryPath: string | null }

export function OnboardingWizard({ onDone }: Props) {
  const [stage, setStage] = useState<Stage>('welcome')
  const [clis, setClis] = useState<Availability[] | null>(null)
  const [project, setProject] = useState<{ id: string; name: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)
  // R2 (357): the consent step's answer buttons live in the fixed footer, never below the file list (WALK-106 §3.1).
  const [connectActions, setConnectActions] = useState<HTMLDivElement | null>(null)

  // Each step moves focus to its primary action, or to the dialog when it has none (the
  // consent step). A primary action that appears later on the same step (the consent
  // panel's Next once it has loaded) takes focus from the dialog, never from a control
  // the user moved to.
  const focusedFor = useRef('')
  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    const target = card.querySelector<HTMLElement>('[data-autofocus]:not([disabled])') ?? card
    const key = `${stage}:${target === card ? '' : target.textContent ?? ''}`
    if (focusedFor.current === key) return
    const active = document.activeElement
    if (focusedFor.current.startsWith(`${stage}:`) && active && active !== card && card.contains(active)) return
    focusedFor.current = key
    target.focus()
  })

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (!busy) finish()
      return
    }
    if (e.key !== 'Tab' || !cardRef.current) return
    // Keep Tab inside the dialog: it is modal, the app behind it is inert.
    const items = [...cardRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
    if (!items.length) return
    const first = items[0], last = items[items.length - 1]
    if (e.shiftKey && (document.activeElement === first || document.activeElement === cardRef.current)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  async function detect(refresh = false) {
    setClis(null)
    try {
      setClis(await window.workspace.listAgentAdapters(refresh ? { refresh: true } : undefined))
    } catch {
      setClis([])
    }
  }
  useEffect(() => { void detect() }, [])

  const has = (cli: AgentCli) => !!clis?.find((c) => c.name === cli)?.available

  function finish(result?: OnboardingResult) {
    markOnboarded()
    onDone(result)
  }

  async function addFolder() {
    setError(null)
    const path = await window.workspace.openDirectoryDialog({ title: 'Choose your project folder' })
    if (!path) return
    await addProject(path, path.split(/[\\/]/).filter(Boolean).pop() ?? path)
  }

  async function addSample() {
    setError(null)
    try {
      const sample = await window.workspace.settings.sampleProject()
      await addProject(sample.path, sample.name)
    } catch (err) {
      setError(`Couldn't create the sample project. ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function addProject(path: string, name: string) {
    setBusy(true)
    try {
      const d = (await window.workspace.createDomain({ name, projectPath: path })) as { id?: string; name?: string } | null
      if (!d?.id) throw new Error('the project was not created')
      setProject({ id: d.id, name: d.name ?? name })
      setStage('start')
    } catch (err) {
      setError(`Couldn't add ${prettyPath(path)}. ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="onb-backdrop" data-stage={stage} data-test="onboarding-wizard" onKeyDown={onKeyDown}>
      {stage === 'start' && <NeedsYouPointer card={cardRef} />}
      <div ref={cardRef} tabIndex={-1} className="onb-card" role="dialog" aria-modal="true" aria-labelledby="onb-title">
        <header className="onb-head">
          <div>
            <h2 id="onb-title" className="onb-title">{TITLE[stage]}</h2>
            {stage === 'welcome' && <p className="onb-sub">Run Claude Code and Codex agents side by side, and see all of them on one map.</p>}
          </div>
          <div className="onb-step">Step {STEP[stage]} of 5</div>
        </header>

        {stage === 'import' ? (
          <ProjectImport
            onBack={() => setStage('project')}
            onImported={(first) => {
              if (first) {
                setProject({ id: first, name: 'your project' })
                void useDomainStore.getState().refresh().then((all) => {
                  const d = all.find((x) => x.id === first)
                  if (d) setProject({ id: d.id, name: d.name })
                }).catch(() => undefined)
                setStage('start')
              }
            }}
          />
        ) : (
          <>
            <div className="onb-body">
              {stage === 'welcome' && <Welcome />}
              {stage === 'agents' && <Agents clis={clis} onRecheck={() => void detect(true)} />}
              {stage === 'connect' && <GlobalConfigConsent onAnswered={() => setStage('project')} actionsTarget={connectActions} />}
              {stage === 'project' && (
                <div className="onb-choice">
                  <p>A project is a folder. Its agents work in it, and it gets its own place on the map.</p>
                  <button type="button" className="onb-choice-btn" disabled={busy} onClick={() => void addFolder()} data-test="onboarding-pick-folder" data-autofocus>
                    <span className="onb-choice-title">Choose a folder…</span>
                    <span className="onb-choice-detail">A folder you already work in.</span>
                  </button>
                  <button type="button" className="onb-choice-btn" disabled={busy} onClick={() => setStage('import')} data-test="onboarding-find-projects">
                    <span className="onb-choice-title">Find projects in a folder…</span>
                    <span className="onb-choice-detail">Scans a folder for git repos and project files, and adds the ones you pick.</span>
                  </button>
                  <button type="button" className="onb-choice-btn" disabled={busy} onClick={() => void addSample()} data-test="onboarding-sample">
                    <span className="onb-choice-title">Open the sample project</span>
                    <span className="onb-choice-detail">A tiny made-up web page to try an agent on before it touches your own code.</span>
                  </button>
                  {error && <p className="onb-error">{error}</p>}
                </div>
              )}
              {stage === 'start' && project && <Start project={project.name} claude={has('claude')} codex={has('codex')} antigravity={FEATURES.antigravity && has('antigravity')} onBrowse={(browse) => finish({ domainId: project.id, browse })} />}
            </div>
            <footer className="onb-foot">
              {stage === 'welcome' && (
                <>
                  <button type="button" className="onb-btn onb-btn-quiet" onClick={() => finish()}>Skip setup</button>
                  <button type="button" className="onb-btn onb-btn-primary" onClick={() => setStage('agents')} data-autofocus>Next</button>
                </>
              )}
              {stage === 'agents' && (
                <>
                  <button type="button" className="onb-btn onb-btn-quiet" onClick={() => setStage('welcome')}>Back</button>
                  <button type="button" className="onb-btn onb-btn-primary" onClick={() => setStage('connect')} data-autofocus>
                    {clis && !has('claude') && !has('codex') && !(FEATURES.antigravity && has('antigravity')) ? 'Continue without an agent' : 'Next'}
                  </button>
                </>
              )}
              {stage === 'connect' && (
                <>
                  <button type="button" className="onb-btn onb-btn-quiet" onClick={() => setStage('agents')}>Back</button>
                  <div ref={setConnectActions} className="onb-foot-slot" data-test="onboarding-connect-actions" />
                </>
              )}
              {stage === 'project' && (
                <>
                  <button type="button" className="onb-btn onb-btn-quiet" onClick={() => setStage('connect')}>Back</button>
                  <button type="button" className="onb-btn onb-btn-quiet" onClick={() => finish()}>Skip — I'll add one later</button>
                </>
              )}
              {stage === 'start' && project && (
                <>
                  <button type="button" className="onb-btn onb-btn-quiet" onClick={() => finish({ domainId: project.id })}>Done</button>
                  {/* 665: with an agent on this computer the step's primary, focused action starts one (Claude first, else
                      Codex, else Antigravity): Enter must never land a newcomer in an empty session browser (walk 664, snag 1). */}
                  {FEATURES.antigravity && has('antigravity') && <button type="button" className={`onb-btn${has('claude') || has('codex') ? '' : ' onb-btn-primary'}`} onClick={() => finish({ domainId: project.id, start: 'antigravity' })} data-test="onboarding-start-antigravity" data-autofocus={has('claude') || has('codex') ? undefined : true}>Start Antigravity</button>}
                  {has('codex') && <button type="button" className={`onb-btn${has('claude') ? '' : ' onb-btn-primary'}`} onClick={() => finish({ domainId: project.id, start: 'codex' })} data-test="onboarding-start-codex" data-autofocus={has('claude') ? undefined : true}>Start Codex</button>}
                  {has('claude') && <button type="button" className="onb-btn onb-btn-primary" onClick={() => finish({ domainId: project.id, start: 'claude' })} data-test="onboarding-start-claude" data-autofocus>Start Claude</button>}
                </>
              )}
            </footer>
          </>
        )}
        <div className="onb-feedback">
          <a className="onb-link" href={bugReportMailto(null)} target="_blank" rel="noreferrer">Tell us what happened</a>
          <span>Opens an email draft. You choose what to send.</span>
        </div>
      </div>
    </div>
  )
}

function Welcome() {
  return (
    <div className="onb-hints">
      <div className="onb-hint">
        <span className="onb-hint-mark">1</span>
        <p><b>Each card on the map is an agent.</b> Its mark shows what it is doing: working, idle, or waiting for you. Projects group their agents.</p>
      </div>
      <div className="onb-hint">
        <span className="onb-hint-mark">2</span>
        <p><b>Needs you</b> lists every agent that is waiting on your call: a question, a decision or an approval. Everything else keeps running on its own.</p>
      </div>
      <div className="onb-hint">
        <span className="onb-hint-mark">3</span>
        <p><b>Open a card</b> to see the agent's terminal. You can type to it there, and everything it did stays there.</p>
      </div>
    </div>
  )
}

function Agents({ clis, onRecheck }: { clis: Availability[] | null; onRecheck: () => void }) {
  return (
    <>
      <p>Workspace runs the Claude Code and Codex you have on this computer, on your own accounts. It doesn't install them for you. You need at least one.</p>
      <div className="onb-rows" data-test="onboarding-clis">
        {(FEATURES.antigravity ? (['claude', 'codex', 'antigravity'] as const) : (['claude', 'codex'] as const)).map((cli) => {
          const found = clis?.find((c) => c.name === cli)
          return (
            <div key={cli} className="onb-row" data-cli={cli} data-found={found?.available ? 'yes' : clis ? 'no' : 'checking'}>
              <span className="onb-dot" data-tone={found?.available ? 'ok' : clis ? 'warn' : undefined} />
              <div className="onb-row-main">
                <div className="onb-row-name">{AGENT_CLIS[cli].name}</div>
                <div className="onb-row-detail" title={found?.available && found.binaryPath ? found.binaryPath : undefined}>
                  {!clis ? 'Checking…' : found?.available ? `Found at ${prettyPath(found.binaryPath ?? '')}` : 'Not found on this computer'}
                </div>
              </div>
              {clis && !found?.available && (
                <button type="button" className="onb-btn" onClick={() => void window.workspace.openExternalUrl(AGENT_CLIS[cli].installUrl)}>
                  Install {AGENT_CLIS[cli].name}
                </button>
              )}
            </div>
          )
        })}
      </div>
      <div className="gcc-actions">
        <button type="button" className="onb-btn onb-btn-quiet" onClick={onRecheck} disabled={!clis}>Check again</button>
      </div>
    </>
  )
}

function Start({ project, claude, codex, antigravity, onBrowse }: { project: string; claude: boolean; codex: boolean; antigravity: boolean; onBrowse: (browser: AgentBrowser) => void }) {
  const anyAgent = claude || codex || antigravity
  return (
    <>
      <p><b className="onb-row-name">{project}</b> is on the map.</p>
      <div className="onb-choice">
        <p>Choose a Claude conversation to resume here, or find agents running outside Workspace.</p>
        {/* 665: a plain button once an agent can be started; with none found it stays the step's focused action. */}
        <button type="button" className={`onb-btn${anyAgent ? '' : ' onb-btn-primary'}`} onClick={() => onBrowse('sessions')} data-test="onboarding-browse-sessions" data-autofocus={anyAgent ? undefined : true}>Browse Claude sessions</button>
        <button type="button" className="onb-btn" onClick={() => onBrowse('agents')}>See running agents</button>
        <p className="onb-choice-detail">For a running Claude agent, Attach resumes its conversation here and stops the original process.</p>
      </div>
      <h3 className="onb-row-name">Start a new one</h3>
      {anyAgent ? (
        <p>Use Start Claude, Start Codex or Start Antigravity below to start an agent in it. It opens in its own pane and appears on the map as a card. Give it a task in the pane, for example "Add a search box".</p>
      ) : (
        <p>Install Claude Code, Codex or Antigravity (step 2), then use Start an agent on the project's card.</p>
      )}
      <p data-onboarding-source="needs-you">When an agent asks you something, <b className="onb-row-name">Needs you</b> appears in Work on the left. Open it to see the question and answer the agent.</p>
    </>
  )
}
