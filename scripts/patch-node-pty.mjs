#!/usr/bin/env node
/**
 * Fix node-pty 1.1.0's /dev/ptmx fd leak on macOS, then rebuild its addon.
 *
 * `pty_posix_spawn` (src/unix/pty.cc) opens up to three ptys to push the
 * low fds (0-2) out of the way, breaks as soon as one lands at fd >= 2, and
 * then closes `low_fds[count]` down to index 1 — never index 0. In Electron
 * fds 0-2 are always open, so the FIRST open lands high, `count` stays 0 and
 * that pty is leaked on EVERY spawn. The early `return` when the master can't
 * be opened leaks them too. Live HW held 480 /dev/ptmx for 216 PTY children
 * against kern.tty.ptmx_max = 511: the real cause of D27. Upstream fixed the
 * loop in node-pty 1.2.0-beta; this applies the same fix to 1.1.0.
 *
 * Idempotent. The addon is N-API, so one build serves node and Electron.
 * node-pty loads build/Release before its (unpatched) prebuilds, so the build
 * must succeed — this script fails loudly rather than ship the leak.
 *
 *   node scripts/patch-node-pty.mjs [--dir node_modules/node-pty] [--no-rebuild] [--arch arm64|x64] [--ensure]
 *
 * `--ensure` (506, a worker tree's or lane copy's cloned node_modules): skip the rebuild when the stamp a rebuild
 * writes (build/.hw-ptmx-patch.json) proves THIS binary was built from THIS patched source for this platform and
 * arch. A marker in the source proves nothing about the binary node-pty loads. No stamp, or any mismatch: rebuild.
 *
 * `--arch` cross-builds the addon (and spawn-helper) for another CPU: the public
 * build packs x64 on an arm64 Mac, and without it the x64 app would load the
 * UNPATCHED darwin-x64 prebuild (build/Release fails to load: wrong arch).
 *
 * WINDOWS: skipped entirely, and that is not a shortcut. The leak lives inside
 * `#if defined(__APPLE__)`, so the patch is dead code in a Windows build;
 * node-pty ships win32-x64 / win32-arm64 prebuilds, so nothing needs
 * compiling; and the rebuild this script runs is the one electron-builder.yml
 * documents as FAILING on Windows (binding.gyp forces SpectreMitigation, and
 * winpty's gyp shells out to a bare `GetCommitHash.bat`). Because this runs as
 * `postinstall`, a throw here means `npm install` itself fails — nobody could
 * even set the repo up on Windows. Linux is NOT skipped: it has no prebuild,
 * so it still needs the build.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PATCH_MARKER = 'HW-PTMX-LEAK-FIX'

/**
 * Does this platform need the patch + rebuild at all? Pure, so the rule is
 * testable on macOS (see patch-node-pty.test.mjs). Windows: no — see the
 * header. Everything else: yes.
 */
export function shouldPatchNodePty(platform = process.platform) {
  return platform !== 'win32'
}

const LEAKY_CLEANUP = `  for (; count > 0; count--) {
    close(low_fds[count]);
  }`

const FIXED_CLEANUP = `  // ${PATCH_MARKER}: close every low fd opened above, index 0 included.
  close_low_fds(low_fds, count);`

const LEAKY_EARLY_RETURN = `  *master = posix_openpt(O_RDWR);
  if (*master == -1) {
    return;
  }`

const FIXED_EARLY_RETURN = `  *master = posix_openpt(O_RDWR);
  if (*master == -1) {
    close_low_fds(low_fds, count);
    return;
  }`

const SPAWN_SIGNATURE = `#if defined(__APPLE__)
static void
pty_posix_spawn(`

const HELPER = `#if defined(__APPLE__)
// ${PATCH_MARKER}: the loop that fills low_fds stops at the first fd >= 2, so
// indices 0..count were opened (index count only when the loop broke early).
static void
close_low_fds(int* low_fds, size_t count) {
  for (size_t i = 0; i <= count && i < 3; i++) {
    if (low_fds[i] >= 0) close(low_fds[i]);
  }
}

static void
pty_posix_spawn(`

/** Pure: the patched source, or null when it is already patched. Throws when
 *  the source no longer matches (a new node-pty: re-check the fix). */
export function patchPtySource(src) {
  if (src.includes(PATCH_MARKER)) return null
  for (const [label, needle] of [['cleanup loop', LEAKY_CLEANUP], ['early return', LEAKY_EARLY_RETURN], ['spawn signature', SPAWN_SIGNATURE]]) {
    if (src.split(needle).length !== 2) throw new Error(`node-pty source changed: ${label} not found exactly once; re-check the ptmx leak fix`)
  }
  return src.replace(LEAKY_CLEANUP, FIXED_CLEANUP).replace(LEAKY_EARLY_RETURN, FIXED_EARLY_RETURN).replace(SPAWN_SIGNATURE, HELPER)
}

/** node-gyp argv; `arch` (arm64 | x64) cross-builds, omitted = the host's. */
export function nodeGypArgs(arch) {
  if (arch === undefined) return ['node-gyp', 'rebuild']
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`--arch must be arm64 or x64, got ${arch}`)
  return ['node-gyp', 'rebuild', `--arch=${arch}`]
}

function main() {
  const args = process.argv.slice(2)
  if (!shouldPatchNodePty()) {
    console.log(`[patch-node-pty] skipped on ${process.platform}: the ptmx leak is macOS-only and node-pty ships a win32 prebuild`)
    return
  }
  const dirArg = args.indexOf('--dir')
  const dir = resolve(dirArg >= 0 ? args[dirArg + 1] : join(process.cwd(), 'node_modules', 'node-pty'))
  const file = join(dir, 'src', 'unix', 'pty.cc')
  if (!existsSync(file)) throw new Error(`node-pty source not found at ${file}`)
  const version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version
  const next = patchPtySource(readFileSync(file, 'utf8'))
  if (next) {
    writeFileSync(file, next)
    console.log(`[patch-node-pty] patched ${file} (node-pty ${version})`)
  } else {
    console.log(`[patch-node-pty] already patched (node-pty ${version})`)
  }
  if (args.includes('--no-rebuild')) return
  const archArg = args.indexOf('--arch')
  const arch = archArg >= 0 ? args[archArg + 1] : process.arch
  const binary = join(dir, 'build', 'Release', 'pty.node')
  const stamp = join(dir, 'build', '.hw-ptmx-patch.json')
  const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
  const proof = () => JSON.stringify({ platform: process.platform, arch, source: digest(file), binary: digest(binary) })
  if (!next && args.includes('--ensure') && existsSync(binary) && existsSync(stamp) && readFileSync(stamp, 'utf8') === proof()) {
    console.log('[patch-node-pty] patched binary verified by its stamp; no rebuild')
    return
  }
  execFileSync('npx', nodeGypArgs(archArg >= 0 ? args[archArg + 1] : undefined), { cwd: dir, stdio: 'inherit' })
  if (!existsSync(binary)) throw new Error('node-pty rebuild produced no build/Release/pty.node')
  writeFileSync(stamp, proof())
  console.log('[patch-node-pty] rebuilt build/Release/pty.node')
}

// 506: compare real paths. `file://${argv[1]}` missed any path with a space (the URL has %20), and a path reached
// through a link (macOS /var → /private/var, /tmp → /private/tmp) differs from import.meta.url, which node resolves.
// Either way the CLI, and so `postinstall`, did nothing and said nothing.
const invokedAs = () => { try { return realpathSync(process.argv[1]) } catch { return null } }
if (process.argv[1] && fileURLToPath(import.meta.url) === invokedAs()) main()
