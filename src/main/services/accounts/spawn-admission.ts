import type { ExhaustedPlacement } from './routing'

// Installed at startup without importing live stores into spawn/restore code.
let admission: ((id: string) => ExhaustedPlacement | null) | null = null
export function setSpawnAdmission(check: typeof admission): void { admission = check }
export function checkSpawnAdmission(id: string): ExhaustedPlacement | null { return admission?.(id) ?? null }
