import { readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'

const style = document.createElement('style')
afterEach(() => { style.remove(); document.body.innerHTML = '' })
it('keeps onboarding body and fine print readable at the default zoom', () => {
  style.textContent = readFileSync('src/renderer/components/onboarding/onboarding.css', 'utf8')
  document.head.append(style)
  document.body.innerHTML = '<div class="onb-card"><h2 class="onb-title">Welcome</h2><div class="onb-body">Body</div><div class="gcc-note">Consent detail</div><button class="onb-btn">Next</button></div>'
  const size = (selector: string) => {
    const value = getComputedStyle(document.querySelector(selector)!).fontSize
    return parseFloat(value) * (value.endsWith('rem') ? 16 : 1)
  }
  expect(size('.onb-body')).toBeGreaterThanOrEqual(15)
  expect(size('.gcc-note')).toBeGreaterThanOrEqual(14)
  expect(size('.onb-btn')).toBeGreaterThanOrEqual(15)
  expect(size('.onb-title')).toBeGreaterThanOrEqual(18)
})

it('keeps the real app sharp on step 5', () => {
  style.textContent = readFileSync('src/renderer/components/onboarding/onboarding.css', 'utf8')
  document.head.append(style)
  document.body.innerHTML = '<div class="onb-backdrop" data-stage="start"></div>'
  expect(getComputedStyle(document.querySelector('.onb-backdrop')!).backdropFilter).toBe('none')
})
