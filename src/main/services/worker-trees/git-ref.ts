/**
 * 435 S3 r10 (the agent; the Windows-path guard): a git REF name ("refs/heads/hw/x", a branch "hw/x") is git's own
 * syntax and always uses "/", on every OS, so it is split on "/" and never on `path.sep`. This is the ONE place that
 * does so; `windows-paths.guard.test.ts` allows exactly this line by name. Anything that is a filesystem path is split
 * with `path.sep` / `path.parse` instead. To turn a ref into a file under a git dir, `join(dir, ...splitRefName(ref))`.
 */
export const splitRefName = (ref: string): string[] => ref.split('/')
