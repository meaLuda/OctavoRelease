import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The community directory's scanner (its no-unsupported-api check) only counts a newer Obsidian API as guarded inside
 * `if (requireApiVersion('x')) { … }`, `requireApiVersion('x') ? … : …` or `requireApiVersion('x') && …`. An early exit
 * such as `if (!requireApiVersion('1.13.0')) return …` passes our own lint but not the scanner, which rated 1.2.0
 * "Risks" for the ConfirmationModal in compat.ts. So version checks are written the positive way.
 */
const root = join(__dirname, '../src')
const files = (dir: string): string[] => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [] })

describe('newer Obsidian APIs are guarded in a form the directory scanner recognises', () => {
  it('no negated requireApiVersion check', () => {
    const negated = files(root).flatMap(f => readFileSync(f, 'utf8').split('\n')
      .map((l, i) => /!\s*requireApiVersion\s*\(/.test(l) ? `${relative(root, f)}:${i + 1}` : '')
      .filter(Boolean))
    expect(negated).toEqual([])
  })
})
