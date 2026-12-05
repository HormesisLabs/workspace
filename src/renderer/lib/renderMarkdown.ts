/**
 * Lightweight markdown-to-HTML renderer for issue bodies and similar content.
 * Handles: headings, bold, italic, strikethrough, highlight (`==text==` and
 * a bare `<mark>…</mark>` pair), inline code, fenced code blocks,
 * unordered/ordered lists, links, and paragraphs. No external deps.
 *
 * SECURITY: the input is UNTRUSTED — GitHub issue bodies are authored by anyone
 * who can open an issue on a repo you've opened in HW, and the output is injected
 * via dangerouslySetInnerHTML. escapeHtml() neutralises tag/attribute injection,
 * and safeUrl() rejects dangerous link schemes (javascript:, data:, vbscript:,
 * file:, …) so a crafted `[text](javascript:…)` can't become a clickable code-
 * execution sink in the renderer (which holds the window.workspace bridge).
 */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Validate a link URL's scheme. Receives the ALREADY-html-escaped URL (escapeHtml
 * ran on the whole line first). Returns the escaped URL when its scheme is in the
 * allowlist (http/https/mailto), else null — caller then renders link text only.
 * Parsing with `new URL` (no base) rejects relative/scheme-less URLs too, so the
 * anchor can never navigate the app's own origin.
 */
function safeUrl(escapedUrl: string): string | null {
  const decoded = escapedUrl
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()
  try {
    const u = new URL(decoded)
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') {
      return escapedUrl
    }
  } catch {
    /* relative / unparseable → not a safe absolute link */
  }
  return null
}

function inlineMarkdown(line: string): string {
  let s = escapeHtml(line)
  // inline code (before other inline so backtick content is protected)
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>')
  // bold
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
  // italic
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
  s = s.replace(/(?<![A-Za-z0-9])_([^_\n]+)_(?![A-Za-z0-9])/g, '<em>$1</em>')
  // strikethrough
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
  s = highlight(s)
  // links [text](url) — reject any non-http(s)/mailto scheme (javascript:, data:,
  // file:, …); on rejection render the (already-escaped) link text with no anchor.
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text: string, url: string) => {
    const href = safeUrl(url)
    return href
      ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`
      : text
  })
  return s
}

/**
 * Highlight: `==text==` and a literal `<mark>…</mark>` pair on one line (P-V4: a checker quotes the exact line it
 * caught). Runs on the ESCAPED line, so only the exact attribute-less tag pair — `&lt;mark&gt;` — is turned back
 * into markup; `<mark onclick=…>` stays text. `==` needs no space inside it, so `a == b` is not a highlight. Code
 * spans are left alone.
 */
function highlight(escaped: string): string {
  return escaped.split(/(<code>[^<]*<\/code>)/).map((part) => part.startsWith('<code>') ? part : part
    .replace(/&lt;mark&gt;(.+?)&lt;\/mark&gt;/g, '<mark>$1</mark>')
    .replace(/==([^=\s](?:[^\n]*?[^=\s])?)==/g, '<mark>$1</mark>')).join('')
}

export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let i = 0
  let inList: 'ul' | 'ol' | null = null

  function closeList() {
    if (inList) {
      out.push(inList === 'ul' ? '</ul>' : '</ol>')
      inList = null
    }
  }

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    if (line.startsWith('```')) {
      closeList()
      i++
      const codeLines: string[] = []
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(escapeHtml(lines[i]))
        i++
      }
      if (i < lines.length) i++ // skip closing ```
      out.push(`<pre><code>${codeLines.join('\n')}</code></pre>`)
      continue
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      closeList()
      const level = headingMatch[1].length
      out.push(`<h${level}>${inlineMarkdown(headingMatch[2])}</h${level}>`)
      i++
      continue
    }

    // Unordered list item
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.+)$/)
    if (ulMatch) {
      if (inList !== 'ul') {
        closeList()
        out.push('<ul>')
        inList = 'ul'
      }
      out.push(`<li>${inlineMarkdown(ulMatch[2])}</li>`)
      i++
      continue
    }

    // Ordered list item
    const olMatch = line.match(/^(\s*)\d+[.)]\s+(.+)$/)
    if (olMatch) {
      if (inList !== 'ol') {
        closeList()
        out.push('<ol>')
        inList = 'ol'
      }
      out.push(`<li>${inlineMarkdown(olMatch[2])}</li>`)
      i++
      continue
    }

    // Empty line
    if (line.trim() === '') {
      closeList()
      i++
      continue
    }

    // Paragraph
    closeList()
    out.push(`<p>${inlineMarkdown(line)}</p>`)
    i++
  }

  closeList()
  return out.join('\n')
}
