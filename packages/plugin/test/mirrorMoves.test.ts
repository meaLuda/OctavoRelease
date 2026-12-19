import { describe, expect, it } from 'vitest'
import { MirrorMoves } from '../src/library/mirrorMoves'

/** A clock and timer queue the test drives by hand. */
function setup(plan: { from: string; to: string } | null = { from: 'Notes/01 Faith', to: 'Notes/01 Faith (renamed)' }) {
  let t = 0
  const timers: Array<{ at: number; fn: () => void }> = []
  const calls: string[] = []
  const m = new MirrorMoves({
    delay: (fn, ms) => { timers.push({ at: t + ms, fn }) },
    now: () => t,
    plan: () => plan,
    moveFolder: async (from, to) => { calls.push(`folder ${from} → ${to}`) },
    moveNote: async (from, to) => { calls.push(`note ${from} → ${to}`) },
    log: () => {},
  })
  const advance = (ms: number) => { t += ms; for (const x of timers.filter(x => x.at <= t)) { timers.splice(timers.indexOf(x), 1); x.fn() } }
  return { m, calls, advance }
}

describe('QA fix: mirror mode never moves anything inside Obsidian’s rename (renaming a book folder failed with "Destination file already exists!")', () => {
  it('a renamed book folder moves its notes folder a moment later, not during the rename', () => {
    const { m, calls, advance } = setup()
    m.folderRenamed('Books/01 Faith', 'Books/01 Faith (renamed)')
    expect(calls).toEqual([])
    advance(1500)
    expect(calls).toEqual(['folder Notes/01 Faith → Notes/01 Faith (renamed)'])
  })
  it('the books inside a renamed folder get no moves of their own: the folder move covers their notes', () => {
    const { m, calls, advance } = setup()
    m.folderRenamed('Books/01 Faith', 'Books/01 Faith (renamed)')
    m.bookRenamed('Books/01 Faith/Bible.epub', 'Books/01 Faith (renamed)/Bible.epub')
    m.bookRenamed('Books/01 Faith/Sub/Psalms.pdf', 'Books/01 Faith (renamed)/Sub/Psalms.pdf')
    advance(5000)
    expect(calls).toEqual(['folder Notes/01 Faith → Notes/01 Faith (renamed)'])
  })
  it('a book moved on its own still takes its note along, after the move settles', () => {
    const { m, calls, advance } = setup()
    m.bookRenamed('Books/02 Health/Herbs.pdf', 'Books/03 Farming/Herbs.pdf')
    advance(1999); expect(calls).toEqual([])
    advance(1); expect(calls).toEqual(['note Books/02 Health/Herbs.pdf → Books/03 Farming/Herbs.pdf'])
  })
  it('a book moved out of that folder later is its own move again', () => {
    const { m, calls, advance } = setup(null)
    m.folderRenamed('Books/01 Faith', 'Books/01 Faith (renamed)')
    advance(60_000)
    m.bookRenamed('Books/01 Faith/Bible.epub', 'Books/02 Health/Bible.epub')
    advance(2000)
    expect(calls).toEqual(['note Books/01 Faith/Bible.epub → Books/02 Health/Bible.epub'])
  })
})
