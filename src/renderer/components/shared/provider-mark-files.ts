/**
 * The providers' official logo files, by file name, if this tree has them (359, founder 5 Dec 2026: "let's tak'em out",
 * "but leave them in my founder version"). They live in src/renderer/assets/provider-marks/ on the founder line only; the
 * public source leaves the folder out (scripts/public-snapshot-allowlist.txt, MUST_BE_ABSENT in
 * scripts/make-public-snapshot.mjs). Hence a glob, never a static import: with no folder this is {}, the tree still
 * typechecks and builds, and every provider keeps its own glyph.
 *
 * Called only behind FEATURES.officialProviderMarks (ProviderMark.tsx `officialMarks`), so with the switch off the bundler
 * drops the call and the `?raw` imports the glob expands to (assertNoProviderMarks, scripts/public-release.mjs, checks
 * the built renderer). Its own module so a test can stand in for the folder.
 */
export function providerMarkFiles(): Record<string, string> {
  const files = import.meta.glob<string>('../../assets/provider-marks/*.svg', { eager: true, query: '?raw', import: 'default' })
  return Object.fromEntries(Object.entries(files).map(([path, raw]) => [path.slice(path.lastIndexOf('/') + 1), raw]))
}
