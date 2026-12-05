/** Human actions for delivery holds, shared by the chip and Health. Match the blocker before hook diagnostics. */
export function inboxGuidance(reason: string): { text: string; short: string } | undefined {
  if (/new turns are paused/i.test(reason)) return {
    text: 'New turns are paused. Wait for turns to resume before trying Deliver now again.', short: 'wait for turns to resume',
  }
  if (/previous brief is still in the composer/i.test(reason)) return {
    text: 'An earlier message is still in the input. Check it in the agent, then press Enter to send it.', short: 'check input, press Enter',
  }
  if (/draft|someone is writing|human started typing/i.test(reason)) return {
    text: 'The input contains a draft. Send or clear it in the agent before trying again.', short: 'send or clear draft',
  }
  if (/showing.*screen|dialog is open/i.test(reason)) return {
    text: 'The agent is showing a question or dialog. Answer it in the agent first.', short: 'answer its screen',
  }
  if (/prompt is showing|showing a prompt|prompt.*on screen/i.test(reason)) return {
    text: 'The agent is showing a question. Answer it in the agent first.', short: 'answer its screen',
  }
  if (/agent is working|turn is still running|previous Codex brief to finish|sends it itself when the current turn ends/i.test(reason)) return {
    text: 'The agent is working. Wait for this turn to finish; the waiting messages follow.', short: 'wait for this turn',
  }
  if (/composer is not on screen/i.test(reason)) return {
    text: 'The agent’s input is not visible. Open its input, then try Deliver now again.', short: 'open agent input',
  }
  if (/no wake hook|no hook.*restart|only ever goes through.*hooks/i.test(reason)) return {
    text: 'The agent is not listening for waiting messages. Send a message in the agent to start it again.', short: 'send a message in agent',
  }
  return undefined
}
