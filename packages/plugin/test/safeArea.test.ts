import { describe, expect, it } from 'vitest'
import { readerMargins } from '../src/reader/safeArea'

const none = { top: 0, right: 0, bottom: 0, left: 0 }

describe('EPUB margins and the safe area', () => {
  it('iPhone with a Dynamic Island: text starts below it and ends above the footer', () => {
    // GitHub issue #1: iPhone 15 Pro Max, safe area 59 px top and 34 px bottom, the reader at the top of the screen
    const m = readerMargins({ narrow: true, side: 22, safe: { top: 59, right: 0, bottom: 34, left: 0 }, rootTop: 0, footer: 64 })
    expect(m.top).toBeGreaterThan(59)
    expect(m.bottom).toBeGreaterThan(64)
    expect([m.left, m.right]).toEqual([22, 22])
  })

  it('desktop and phones without a notch keep the old margins', () => {
    expect(readerMargins({ narrow: false, side: 40, safe: none, rootTop: 80, footer: 30 })).toEqual({ top: 44, bottom: 44, left: 40, right: 40 })
    expect(readerMargins({ narrow: true, side: 22, safe: none, rootTop: 0, footer: 30 })).toEqual({ top: 36, bottom: 40, left: 22, right: 22 })
  })

  it('a reader that starts below the status bar is not pushed down again; a landscape notch widens its side', () => {
    expect(readerMargins({ narrow: true, side: 22, safe: { top: 59, right: 0, bottom: 0, left: 0 }, rootTop: 103, footer: 30 }).top).toBe(36)
    expect(readerMargins({ narrow: false, side: 40, safe: { top: 0, right: 0, bottom: 21, left: 59 }, rootTop: 0, footer: 50 }).left).toBe(99)
  })
})
