import type { NextFunction, Request, Response } from 'express'
import { hasSecretsToRedact, redactSecrets } from './redactor'

/**
 * 306: every HTTP API response body passes the redactor. This is the path tool output takes to an agent (MCP
 * server → this API), so a stored value an agent's command printed, a pane's screen text or a log excerpt
 * reaches the agent as `[secret:NAME]`. `res.json` serializes and calls `res.send` with a string, so wrapping
 * `send` covers both. Binary bodies (files) pass untouched. Free while nothing is stored.
 */
export function redactResponses(_req: Request, res: Response, next: NextFunction): void {
  const send = res.send.bind(res)
  res.send = ((body?: unknown) => {
    if (hasSecretsToRedact()) {
      if (typeof body === 'string') body = redactSecrets(body)
      else if (Buffer.isBuffer(body) && /json|text|javascript|xml/i.test(String(res.getHeader('content-type') ?? ''))) {
        const text = body.toString('utf8')
        const out = redactSecrets(text)
        if (out !== text) body = Buffer.from(out, 'utf8')
      }
    }
    return send(body)
  }) as Response['send']
  next()
}

