import { describe, it, expect } from 'vitest'
import { classifyPreview, extOf } from './preview-classify'

describe('classifyPreview', () => {
  // The renderer routes to a different element per kind — image → <img>,
  // PDF → <iframe>, etc. Locking the mapping here so a typo in the Set
  // literals doesn't silently route a video to the text path (which would
  // try to fetch a 4GB MP4 via the SHELL_READ_TEXT_FILE 4MB-capped IPC).

  it('returns "unknown" for empty / undefined path', () => {
    expect(classifyPreview(undefined)).toBe('unknown')
    expect(classifyPreview('')).toBe('unknown')
  })

  it('classifies images', () => {
    for (const p of ['/x.png', '/x.JPG', '/x.svg', '/x.webp', '/x.gif', '/x.heic']) {
      expect(classifyPreview(p)).toBe('image')
    }
  })

  it('classifies PDFs (+ epub via same viewer)', () => {
    expect(classifyPreview('/x.pdf')).toBe('pdf')
    expect(classifyPreview('/x.PDF')).toBe('pdf')
    expect(classifyPreview('/x.epub')).toBe('pdf')
  })

  it('classifies video / audio', () => {
    for (const p of ['/x.mp4', '/x.mov', '/x.webm']) expect(classifyPreview(p)).toBe('video')
    for (const p of ['/x.mp3', '/x.wav', '/x.flac', '/x.m4a']) {
      expect(classifyPreview(p)).toBe('audio')
    }
  })

  it('falls back to text for other allowlisted extensions', () => {
    for (const p of ['/x.txt', '/x.json', '/x.yaml', '/x.log']) {
      expect(classifyPreview(p)).toBe('text')
    }
  })

  it('classifies markdown for rendering (with a raw toggle in the UI)', () => {
    // .md / .markdown stay readable text on disk but route to the markdown
    // renderer. Only allowlisted variants are routed here — an extension not in
    // VIEWER_OPEN_EXTS (e.g. .mdx) must NOT classify as markdown, or the
    // read-text IPC would reject it after the classifier promised a render.
    for (const p of ['/x.md', '/x.MD', '/notes/readme.markdown']) {
      expect(classifyPreview(p)).toBe('markdown')
    }
    expect(classifyPreview('/x.mdx')).toBe('unknown')
  })

  it('classifies delimited data as a table', () => {
    // .csv / .tsv stay in the VIEWER_OPEN_EXTS allowlist (still plain text on
    // disk) but route to the grid renderer instead of raw <pre>.
    for (const p of ['/x.csv', '/x.CSV', '/data/report.tsv']) {
      expect(classifyPreview(p)).toBe('table')
    }
  })

  it('classifies source-code files as text (read-only preview)', () => {
    // Left-click on a source path opens the right-side preview panel as
    // read-only text (the bytes are never executed); "Open in editor" is the
    // right-click escape hatch. .ts was the reported case (opened in Notepad).
    for (const p of ['/x.ts', '/x.tsx', '/x.js', '/x.py', '/x.rs', '/x.go', '/x.css', 'D:\\proj\\database.ts']) {
      expect(classifyPreview(p)).toBe('text')
    }
  })

  it('classifies source-code files as text (read-only preview)', () => {
    // Left-click on a source path opens the right-side preview panel as
    // read-only text (the bytes are never executed); "Open in editor" is the
    // right-click escape hatch. .ts was the reported case (opened in Notepad).
    for (const p of ['/x.ts', '/x.tsx', '/x.js', '/x.py', '/x.rs', '/x.go', '/x.css', 'D:\\proj\\database.ts']) {
      expect(classifyPreview(p)).toBe('text')
    }
  })

  it('returns "unknown" for non-allowlisted extensions', () => {
    // .sh / .command / .app etc are deliberately excluded from
    // VIEWER_OPEN_EXTS — defense in depth, even though upstream
    // SHOULD already have filtered them.
    for (const p of ['/x.sh', '/x.command', '/x.app/info.plist', '/x.something-weird']) {
      expect(classifyPreview(p)).toBe('unknown')
    }
  })

  it('is case-insensitive on the extension', () => {
    expect(classifyPreview('/Screen Shot.PNG')).toBe('image')
    expect(classifyPreview('/x.Mp3')).toBe('audio')
  })

  it('handles paths without extensions', () => {
    expect(classifyPreview('/x/no-extension')).toBe('unknown')
    expect(classifyPreview('/dotfile')).toBe('unknown')
  })
})

describe('extOf', () => {
  it('returns the dotted suffix lowercased', () => {
    expect(extOf('/x.PNG')).toBe('.png')
    expect(extOf('/Users/foo/bar.Baz')).toBe('.baz')
  })
  it('returns "" when no dot in basename', () => {
    expect(extOf('/no-ext')).toBe('')
    // Multiple dots — take only the last one.
    expect(extOf('/x.tar.gz')).toBe('.gz')
  })
})
