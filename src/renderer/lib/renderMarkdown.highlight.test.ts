import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './renderMarkdown'

/** P-V4: a checker's FAIL report quotes the exact line it caught, highlighted — in every markdown viewer. */
describe('renderMarkdown highlight (P-V4)', () => {
  it('==text== and a bare <mark>…</mark> pair render as <mark>', () => {
    expect(renderMarkdown('Owner name ==Jon Smyth== does not match the TMR entry.')).toBe('<p>Owner name <mark>Jon Smyth</mark> does not match the TMR entry.</p>')
    expect(renderMarkdown('- per <mark>D-008</mark>: hold 30 days')).toBe('<ul>\n<li>per <mark>D-008</mark>: hold 30 days</li>\n</ul>')
    expect(renderMarkdown('## Caught: ==**smoke shop** line==')).toBe('<h2>Caught: <mark><strong>smoke shop</strong> line</mark></h2>')
  })

  it('stays safe on untrusted input: a mark with attributes, or a lone tag, is text', () => {
    expect(renderMarkdown('<mark onclick="x()">hi</mark>')).toBe('<p>&lt;mark onclick=&quot;x()&quot;&gt;hi&lt;/mark&gt;</p>')
    expect(renderMarkdown('open <mark> never closed')).toBe('<p>open &lt;mark&gt; never closed</p>')
    expect(renderMarkdown('<mark><script>x</script></mark>')).toBe('<p><mark>&lt;script&gt;x&lt;/script&gt;</mark></p>')
  })

  it('code spans and fences are left alone; a == b is not a highlight', () => {
    expect(renderMarkdown('use `==x==` or `<mark>`')).toBe('<p>use <code>==x==</code> or <code>&lt;mark&gt;</code></p>')
    expect(renderMarkdown('```\n==x==\n```')).toBe('<pre><code>==x==</code></pre>')
    expect(renderMarkdown('if a == b and c == d')).toBe('<p>if a == b and c == d</p>')
  })
})
