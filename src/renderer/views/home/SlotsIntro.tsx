/** 331 r2 (founder 5 Oct, "things must not change that much"): the one-time card that offers the fixed map. Until the founder
 *  clicks Arrange, the map stays exactly as it was (no group has a slot, nothing moves on install). The card says what one
 *  Arrange does and that Undo takes it back; "Not now" hides it for good (per viewer). It leaves by itself once slots exist. */
import { SLOT_COPY } from './home-copy'

export const SLOTS_INTRO_KEY = 'hw.home.slots-intro.v1'
export function slotsIntroDismissed(): boolean { try { return localStorage.getItem(SLOTS_INTRO_KEY) === 'dismissed' } catch { return false } }
export function dismissSlotsIntro(): void { try { localStorage.setItem(SLOTS_INTRO_KEY, 'dismissed') } catch { /* then it shows again next time */ } }

export function SlotsIntro({ onArrange, onDismiss }: { onArrange: () => void; onDismiss: () => void }) {
  return <div className="home-slots-intro" role="region" aria-label={SLOT_COPY.introTitle} data-home-control>
    <strong>{SLOT_COPY.introTitle}</strong>
    <span>{SLOT_COPY.introBody}</span>
    <div className="home-slots-intro-actions">
      <button type="button" className="home-slots-intro-go" onClick={onArrange}>{SLOT_COPY.introGo}</button>
      <button type="button" className="home-slots-intro-later" onClick={onDismiss}>{SLOT_COPY.introLater}</button>
    </div>
  </div>
}
