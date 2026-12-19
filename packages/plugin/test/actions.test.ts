import { describe, expect, it } from 'vitest'
import { ACTIONS, actionById, splitActions } from '../src/reader/actions'

const ALL = ACTIONS.map(a => a.id)

describe('selection menu actions', () => {
  it('one table: unique ids, each with a label and an icon, in the order the menu shows them', () => {
    expect(new Set(ALL).size).toBe(ALL.length)
    for (const a of ACTIONS) { expect(a.label, a.id).toBeTruthy(); expect(a.icon, a.id).toBeTruthy() }
    // design v7, screen 2: Think with comes after Quote card; screen 3 adds Blank word and Permanent note after it
    expect(ALL).toEqual(['note', 'tags', 'copyLink', 'copyAs', 'define', 'ask', 'summarise', 'speak', 'translate', 'card', 'think', 'blank', 'permanent', 'openInNote', 'remove'])
    expect(ALL.indexOf('remove')).toBe(ALL.length - 1)
  })

  it('the AI actions are marked Pro (Octavo AI), Speak when natural voices are picked; Define never is', () => {
    expect(ACTIONS.filter(a => a.pro === 'ai').map(a => a.id)).toEqual(['ask', 'summarise', 'translate'])
    expect(actionById('speak')!.pro).toBe('tts')
    expect(actionById('define')!.pro).toBeUndefined()
    expect(actionById('ask')!.kind).toBe('ai')
    expect(actionById('think')!.kind).toBe('study')
  })

  it('Simple mode off: every available action is shown, nothing in More', () => {
    expect(splitActions(['note', 'define', 'ask'], { on: false, four: ['note', 'copyLink', 'define', 'think'] })).toEqual({ main: ['note', 'define', 'ask'], more: [] })
  })

  it('Simple mode on: the four chosen (in their order) and More with every other action in menu order (design v7, screen 7)', () => {
    const fresh = ['note', 'tags', 'copyLink', 'copyAs', 'define', 'ask', 'summarise', 'speak', 'translate', 'card', 'think']
    const r = splitActions(fresh, { on: true, four: ['note', 'copyLink', 'define', 'think'] })
    expect(r.main).toEqual(['note', 'copyLink', 'define', 'think'])
    expect(r.more).toEqual(['tags', 'copyAs', 'ask', 'summarise', 'speak', 'translate', 'card'])
  })

  it('a chosen action that is not available here is skipped (no empty slot); an AI action chosen as one of the four is shown', () => {
    const r = splitActions(['note', 'define', 'ask', 'speak'], { on: true, four: ['ask', 'copyLink', 'note', 'think'] })
    expect(r).toEqual({ main: ['ask', 'note'], more: ['define', 'speak'] })
    expect(splitActions(['note', 'define', 'ask', 'speak'], { on: true, four: ['copyLink', 'note', 'think', 'card'] }).more).toEqual(['define', 'ask', 'speak'])
  })
})
