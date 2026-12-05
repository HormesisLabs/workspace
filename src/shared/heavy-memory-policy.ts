/** Admission preference shared by persistence, governor and Settings. */
export const HEAVY_MEMORY_FLOOR_DEFAULT = 1
export const HEAVY_MEMORY_FLOOR_MIN = 1
export const HEAVY_MEMORY_FLOOR_MAX = 40

export function normalizeHeavyMemoryFloor(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(HEAVY_MEMORY_FLOOR_MIN, Math.min(HEAVY_MEMORY_FLOOR_MAX, Math.round(value)))
    : HEAVY_MEMORY_FLOOR_DEFAULT
}
