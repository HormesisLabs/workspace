import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { routeTraces, __resetTraceMemo } from './trace-routing'
import { TraceStub } from './TraceStub'

afterEach(() => { cleanup(); __resetTraceMemo() })
it('a blocked route names both ends and opens the connection by pointer or keyboard', async () => {
  const from={left:0,top:0,right:100,bottom:100}, to={left:300,top:0,right:400,bottom:100}
  const obstacles=[from,to,{left:-40,top:-40,right:140,bottom:-20},{left:-40,top:120,right:140,bottom:140},{left:-40,top:-40,right:-20,bottom:140},{left:120,top:-40,right:140,bottom:140}]
  let trace=routeTraces([{key:'stub-ui',from,to,obstacles}],1).get('stub-ui')!
  await vi.waitFor(() => { trace=routeTraces([{key:'stub-ui',from,to,obstacles}],1).get('stub-ui')!; expect(trace.blocked).toBe(true) })
  const open=vi.fn()
  render(<svg><TraceStub trace={trace} zoom={1} label="Lead → Reviewer" onOpen={open}/></svg>)
  const badge=screen.getByRole('button',{name:'Lead → Reviewer · Cards block this path. Open connection.'})
  fireEvent.click(badge); fireEvent.keyDown(badge,{key:'Enter'}); fireEvent.keyDown(badge,{key:' '})
  expect(open).toHaveBeenCalledTimes(3)
  expect(badge.querySelector('path.home-map-link')?.getAttribute('d')).toBe(trace.d)
  expect(badge.querySelector('circle')).not.toBeNull()
})
