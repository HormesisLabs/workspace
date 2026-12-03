import { MAP_TOOLS, type MapTool } from './map-tools'
import { kbd } from '../../lib/platform'
import './map-tools.css'

/** 200: the tools, drawn after Figma / tldraw's (judge f03b5720). */
const TOOL_PATHS: Record<MapTool | 'minus' | 'plus' | 'fit', string[]> = {
  select: ['M5 3.5 18.5 10l-5.8 1.9-2.3 5.9z'],
  hand: ['M8 13V5.5a1.5 1.5 0 0 1 3 0V12', 'M11 11.5V4a1.5 1.5 0 0 1 3 0v7.5', 'M14 11.5V5.5a1.5 1.5 0 0 1 3 0V13', 'M17 9.5a1.5 1.5 0 0 1 3 0V15a6.5 6.5 0 0 1-6.5 6.5h-1.3a6 6 0 0 1-4.6-2.2L4.3 15.4a1.5 1.5 0 0 1 2.3-1.9L8 15'],
  'add-agent': ['M5 6h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z', 'M6.5 10h6', 'M6.5 12.8h3.5', 'M19.5 3.5v5', 'M17 6h5'],
  minus: ['M6 12h12'],
  plus: ['M6 12h12', 'M12 6v12'],
  fit: ['M3 7V5a2 2 0 0 1 2-2h2', 'M17 3h2a2 2 0 0 1 2 2v2', 'M21 17v2a2 2 0 0 1-2 2h-2', 'M7 21H5a2 2 0 0 1-2-2v-2'],
}
const Glyph = ({ id }: { id: keyof typeof TOOL_PATHS }) => <svg className="map-tool-glyph" viewBox="0 0 24 24" aria-hidden>{TOOL_PATHS[id].map(d => <path key={d} d={d} />)}</svg>

/**
 * The map's tool palette, bottom-centre of the map surface (founder's pick, judge 0e514751). `tool` is the tool in
 * force — the Hand while Space is held — so the pressed button and the cursor always agree (§32: every mode is visible).
 * Zoom and Fit live here rather than in the top bar: one control each, no duplicates.
 */
export function MapToolPalette({ tool, spaceHeld, zoom, onTool, onZoomOut, onZoomIn, onZoom100, onFit }: {
  tool: MapTool; spaceHeld: boolean; zoom: number
  onTool: (tool: MapTool) => void; onZoomOut: () => void; onZoomIn: () => void; onZoom100: () => void; onFit: () => void
}) {
  const percent = Math.round(zoom * 100)
  return <div className="map-tool-palette" role="toolbar" aria-label="Map tools" data-map-tool={tool} data-space-held={spaceHeld || undefined}
    onPointerDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
    {MAP_TOOLS.map(t => <button key={t.id} type="button" className="map-tool" data-tool={t.id} aria-label={t.label} aria-pressed={tool === t.id} aria-keyshortcuts={t.key}
      title={`${t.label} · ${t.key}${t.id === 'hand' ? ' · hold Space' : ''}\n${t.hint}`} onClick={() => onTool(t.id)}>
      <Glyph id={t.id} /><kbd aria-hidden>{t.key}</kbd>
    </button>)}
    <span className="map-tool-sep" aria-hidden />
    <button type="button" className="map-tool" aria-label="Zoom out" title={`Zoom out · ${kbd('⌘−')}`} onClick={onZoomOut}><Glyph id="minus" /></button>
    <button type="button" className="map-tool map-tool-zoom" aria-label={`Zoom ${percent}%, set to 100%`} title={`Zoom to 100% · ${kbd('⌘0')}`} onClick={onZoom100}>{percent}%</button>
    <button type="button" className="map-tool" aria-label="Zoom in" title={`Zoom in · ${kbd('⌘+')}`} onClick={onZoomIn}><Glyph id="plus" /></button>
    <button type="button" className="map-tool" aria-label="Fit" title={`Fit the whole map on screen · ${kbd('⇧1')}`} onClick={onFit}><Glyph id="fit" /></button>
  </div>
}
