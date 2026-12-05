/**
 * Strip common markdown inline formatting from a piece of text so it can
 * render as a plain string in places that don't render markdown — task
 * titles, timeline labels, search results, etc. Removes bold/italic/code
 * marks but keeps the content. Links collapse to their label.
 *
 * Conservative: only matches well-formed pairs on a single line so a
 * stray `*` or backtick in a title doesn't accidentally swallow content.
 * Italic underscores are constrained to word boundaries so we don't
 * mangle identifiers like `snake_case_var` that may appear in titles.
 */
export function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')          // **bold**
    .replace(/__([^_\n]+)__/g, '$1')              // __bold__
    .replace(/\*([^*\n]+)\*/g, '$1')              // *italic*
    .replace(/(?<![A-Za-z0-9])_([^_\n]+)_(?![A-Za-z0-9])/g, '$1') // _italic_ (word-bounded)
    .replace(/`([^`\n]+)`/g, '$1')                // `inline code`
    .replace(/~~([^~\n]+)~~/g, '$1')              // ~~strike~~
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')      // [text](url)
    .replace(/\s{2,}/g, ' ')                       // collapse runs from removed syntax
    .trim()
}
