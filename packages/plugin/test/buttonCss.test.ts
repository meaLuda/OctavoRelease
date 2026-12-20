import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Obsidian styles every button with `button:not(.clickable-icon) { background-color: var(--interactive-normal) … }`
 * (specificity 0,1,1) and `button { justify-content: center }`. A rule for one of our buttons written as a bare class
 * (`.octavo-x`, 0,1,0) loses that fight, so the button comes out grey and centred however it was designed (1.2.0:
 * the Think with method rows, the Rate stars and the settings tabs). Such rules must name the element too.
 */
const css = readFileSync(join(__dirname, '../styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const files = (dir: string): string[] => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [] })
const src = files(join(__dirname, '../src')).map(f => readFileSync(f, 'utf8')).join('\n')

const buttonClasses = new Set<string>()
for (const m of src.matchAll(/createEl\(\s*'button',\s*\{[^}]*?cls:\s*[`'"]([^`'"]+)/g)) {
  for (const c of m[1]!.replace(/\$\{.*/, '').split(/\s+/)) if (c.startsWith('octavo-')) buttonClasses.add(c)
}
for (const m of src.matchAll(/\bel\(\s*'button',\s*[`'"]([^`'"]+)/g)) {
  for (const c of m[1]!.replace(/\$\{.*/, '').split(/\s+/)) if (c.startsWith('octavo-')) buttonClasses.add(c)
}
// a background, or an alignment other than Obsidian's own centre, declared without !important (with it, the bare
// class wins anyway)
const LOSES = /(^|;)\s*(background(-color)?\s*:|justify-content\s*:(?!\s*center))(?![^;]*!important)/

describe('button styles beat Obsidian’s own button rule', () => {
  it('finds the buttons it checks', () => {
    for (const c of ['octavo-lens', 'octavo-rate-star', 'octavo-stab', 'octavo-hl-group', 'octavo-back-chip']) expect(buttonClasses.has(c), c).toBe(true)
  })

  it('no bare single-class rule sets a background or alignment on one of our buttons', () => {
    const weak: string[] = []
    for (const rule of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!LOSES.test(rule[2]!)) continue
      for (const sel of rule[1]!.split(',').map(s => s.trim())) {
        const bare = /^\.(octavo-[a-z0-9-]+)(:hover|:focus-visible)?$/.exec(sel)
        if (bare && buttonClasses.has(bare[1]!) && !bare[2]) weak.push(sel)
      }
    }
    expect(weak).toEqual([])
  })

  it('Think with method rows sit left-aligned, like the design', () => {
    expect(css).toMatch(/button\.octavo-lens \{[^}]*justify-content: flex-start/)
  })

  it('chapter group headers in the Highlights panel (PDF and EPUB) sit left-aligned, not centred by Obsidian', () => {
    expect(css).toMatch(/button\.octavo-hl-group \{[^}]*justify-content: flex-start/)
  })

  it('an icon after a button label (Ask me, Suggest questions, Make cards from misses) has a gap before it', () => {
    expect(css).toMatch(/\.octavo-think-btn-icon \{[^}]*margin-inline-start: 6px/)
  })
})
