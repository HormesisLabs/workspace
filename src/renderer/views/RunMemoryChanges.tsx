import { useEffect, useState } from 'react'
import type { MemoryProposal } from '../../shared/memory'

export function RunMemoryChanges({ runId, visible }: { runId?: string; visible: boolean }) {
  const [items, setItems] = useState<MemoryProposal[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    setItems([]); setError('')
    if (!runId || !visible) return
    let disposed = false, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const result = await window.workspace.memory.request({ action: 'list', params: { runId } })
        if (!disposed) { setItems(result.proposals); setError('') }
      } catch (e) { if (!disposed) setError(String(e)) }
      if (!disposed) timer = setTimeout(poll, 5000)
    }
    void poll()
    return () => { disposed = true; clearTimeout(timer) }
  }, [runId, visible])
  if (!items.length && !error) return null
  return <section aria-label="Run memory changes" className="space-y-2 border-t border-[rgb(var(--border))] pt-2">
    <h4 className="font-medium">Memory changes · {items.length}</h4>
    {error && <p role="alert">{error}</p>}
    {items.map(item => <details key={item.id} className="rounded border border-[rgb(var(--border))] p-2">
      <summary className="cursor-pointer">{item.change.title} · {item.status}{item.change.archived ? ' · Archive' : ''}</summary>
      <p className="whitespace-pre-wrap break-words mt-2">{item.change.content}</p>
      <p className="text-[rgb(var(--fg-muted))]">{item.origin?.nodeId} · {item.origin?.attemptId}</p>
      {item.change.sources.map(source => <p key={source} className="break-words">{source}</p>)}
      {item.reviewNote && <p className="whitespace-pre-wrap break-words">{item.reviewNote}</p>}
    </details>)}
  </section>
}
