import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../styles.css'), 'utf8')
const COLORS = ['yellow', 'green', 'blue', 'pink', 'purple']

describe('highlight callout colours', () => {
  it('Obsidian 1.13+ (body class set by the plugin): --callout-color is a real CSS colour, and the tint uses it directly', () => {
    for (const c of COLORS) {
      const rule = new RegExp(`body\\.octavo-callout-css-color \\.callout\\[data-callout="octavo-${c}"\\] \\{ --callout-color: rgb\\(\\d+ \\d+ \\d+\\); \\}`)
      expect(css, c).toMatch(rule)
    }
    expect(css).toMatch(/body\.octavo-callout-css-color \.callout\[data-callout\^="octavo-"\][^{]* \{[^}]*color-mix\(in srgb, var\(--callout-color\) 12%, transparent\)/)
  })

  it('before 1.13 the comma triplets stay, wrapped in rgb()', () => {
    for (const c of COLORS) expect(css, c).toMatch(new RegExp(`^\\.callout\\[data-callout="octavo-${c}"\\] \\{ --callout-color: \\d+, \\d+, \\d+; \\}`, 'm'))
  })

  it('the think callout is not tinted or clamped like a highlight', () => {
    expect(css).toMatch(/\.callout\[data-callout="octavo-think"\] \{[^}]*--callout-icon: lucide-lightbulb/)
  })
  it('long highlights: three lines in pure CSS (Reading view and Live Preview), not the think block, opened by Show more', () => {
    expect(css).toMatch(/body\.octavo-clamp-long \.callout\[data-callout\^="octavo-"\]:not\(\[data-callout="octavo-think"\]\):not\(\.is-open\) \.callout-content > p:first-of-type \{[^}]*-webkit-line-clamp: 3/)
  })
})
