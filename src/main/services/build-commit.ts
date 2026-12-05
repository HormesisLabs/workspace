/** 717: the commit this build was made from, defined at build time (`electron.vite.config.ts`, set by the founder
 *  build from a clean tree only). Null in development, tests and builds that record none. */
declare const __HW_BUILD_COMMIT__: string | undefined

export function buildCommit(): string | null {
  const v = typeof __HW_BUILD_COMMIT__ === 'string' ? __HW_BUILD_COMMIT__ : ''
  return /^[0-9a-f]{40}$/.test(v) ? v : null
}
