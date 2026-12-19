import { describe, expect, it } from 'vitest'
import { shouldPrompt, markPrompted, promptCopy, SYNC_LIMIT_BYTES, MAX_SEEN } from '../src/cloud/prompts'

const on = (seen: string[] = []) => ({ cloudPrompts: true, promptsSeen: seen })
describe('cloud prompts', () => {
  it('big-book hint only above the 5 MB Sync limit and never for cloud placeholders', () => {
    expect(shouldPrompt(on(), 'big', 'b1', { size: SYNC_LIMIT_BYTES })).toBe(false)
    expect(shouldPrompt(on(), 'big', 'b1', { size: SYNC_LIMIT_BYTES + 1 })).toBe(true)
    expect(shouldPrompt(on(), 'big', 'b1', { size: 50e6, isStub: true })).toBe(false)
  })
  it('shows each kind at most once per book', () => {
    const seen = markPrompted([], 'scan', 'b1')
    expect(shouldPrompt(on(seen), 'scan', 'b1')).toBe(false)
    expect(shouldPrompt(on(seen), 'scan', 'b2')).toBe(true)
    expect(shouldPrompt(on(seen), 'voice', 'b1', { systemVoice: true })).toBe(true)
    expect(markPrompted(seen, 'scan', 'b1')).toEqual(['scan:b1'])
  })
  it('respects the setting, a missing book id, and the voice context', () => {
    expect(shouldPrompt({ cloudPrompts: false, promptsSeen: [] }, 'scan', 'b1')).toBe(false)
    expect(shouldPrompt(on(), 'scan', '')).toBe(false)
    expect(shouldPrompt(on(), 'voice', 'b1', { systemVoice: false })).toBe(false)
  })
  it('keeps the remembered list bounded', () => {
    let seen: string[] = []
    for (let i = 0; i < MAX_SEEN + 20; i++) seen = markPrompted(seen, 'big', `b${i}`)
    expect(seen).toHaveLength(MAX_SEEN)
    expect(seen.at(-1)).toBe(`big:b${MAX_SEEN + 19}`)
  })
  it('offers the action itself to everyone (free tries), with the Pro badge when the plan does not include it', () => {
    expect(promptCopy('big', false)).toEqual({ text: 'Over Obsidian Sync\'s 5 MB limit? Keep this book in your Cloud library.', action: 'Move to Octavo Cloud', pro: true })
    expect(promptCopy('big', true)).toEqual({ text: 'Over Obsidian Sync\'s 5 MB limit? Keep this book in your Cloud library.', action: 'Move to Octavo Cloud', pro: false })
    expect(promptCopy('scan', false)).toEqual({ text: 'This looks like a scan. Make it searchable with OCR.', action: 'Make searchable (OCR)', pro: true })
    expect(promptCopy('scan', true, true).action).toBe('Make searchable (OCR)')
    expect(promptCopy('voice', false)).toEqual({ text: 'Natural voices read the book more clearly than system voices.', action: 'Use natural voices', pro: true })
    expect(promptCopy('voice', true)).toEqual({ text: 'Natural voices are included in your plan.', action: 'Use natural voices', pro: false })
  })
})
