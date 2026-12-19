import { describe, expect, it } from 'vitest'
import { statusOnProgress } from '../src/library/readingStatus'

describe('status while reading (EPUB and PDF alike)', () => {
  it('a "Want to read" book (Up next) becomes Reading once reading moves, so it reaches Continue reading', () => {
    expect(statusOnProgress('want', false)).toBe('reading')
  })
  it('reaching the end marks it finished, once', () => {
    expect(statusOnProgress('want', true)).toBe('finished')
    expect(statusOnProgress('reading', true)).toBe('finished')
    expect(statusOnProgress('finished', true)).toBeNull()
  })
  it('otherwise nothing changes', () => {
    for (const s of ['reading', 'finished', 'abandoned', undefined, '']) expect(statusOnProgress(s, false), String(s)).toBeNull()
  })
})
