/** Identify only a macOS mount named by an explicit path; never discover /Volumes children. */
export function externalVolumeOf(path: string | null | undefined): string | null {
  const mount = path?.match(/^\/Volumes\/(?!\.\.?(?:\/|$))[^/]+/)
  return mount?.[0] ?? null
}
