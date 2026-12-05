import { create } from 'zustand'

/** Only step 5 reveals the real empty Needs-you group, without inventing a waiting item. */
export const useOnboardingGuide = create<{ needsYou: boolean }>(() => ({ needsYou: false }))
