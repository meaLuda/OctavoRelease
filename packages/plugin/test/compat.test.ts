import { afterEach, describe, expect, it } from 'vitest'
import { ConfirmationModal, SettingGroup } from 'obsidian'
import { askToConfirm, registerRatingType, settingsSection } from '../src/compat'
import { ConfirmModal } from '../src/library/filterUi'

const g = globalThis as unknown as { __apiVersion?: string; __modals?: unknown[] }
afterEach(() => { delete g.__apiVersion; delete g.__modals })
const app = {} as never

describe('asking first uses Obsidian’s own confirmation dialog when there is one', () => {
  it('on Obsidian 1.13+: a ConfirmationModal with a destructive action and Cancel; the action answers yes', async () => {
    g.__apiVersion = '1.13.0'; g.__modals = []
    const answer = askToConfirm(app, 'Remove this highlight?', 'Its answers will be removed too.', 'Remove')
    const m = g.__modals[0] as ConfirmationModal & { title: string; content: string; buttons: { text: string; destructive: boolean; cancel: boolean; click?: () => unknown }[] }
    expect(m).toBeInstanceOf(ConfirmationModal)
    expect(m.title).toBe('Remove this highlight?')
    expect(m.content).toBe('Its answers will be removed too.')
    expect(m.buttons.map(b => [b.text, b.destructive, b.cancel])).toEqual([['Remove', true, false], ['Cancel', false, true]])
    m.buttons[0]!.click!(); m.close()
    await expect(answer).resolves.toBe(true)
  })
  it('closing it any other way (Cancel, Esc) answers no', async () => {
    g.__apiVersion = '1.16.0'; g.__modals = []
    const answer = askToConfirm(app, 'Delete “Study”?', 'Removes the collection.', 'Delete collection')
    ;(g.__modals[0] as ConfirmationModal).close()
    await expect(answer).resolves.toBe(false)
  })
  it('before 1.13: Octavo’s own dialog', () => {
    g.__apiVersion = '1.12.3'; g.__modals = []
    void askToConfirm(app, 'Remove this highlight?', 'x', 'Remove')
    expect(g.__modals[0]).toBeInstanceOf(ConfirmModal)
  })
})

describe('settings sections use Obsidian’s setting groups when there are some', () => {
  it('on 1.11+: a SettingGroup with the heading; its list holds the section’s settings', () => {
    g.__apiVersion = '1.11.0'
    const c = document.createElement('div')
    const el = settingsSection(c, 'Book notes')
    const group = (SettingGroup as unknown as { last: SettingGroup & { heading: string; containerEl: HTMLElement } }).last
    expect(group.heading).toBe('Book notes')
    expect(group.containerEl).toBe(c)
    expect(el).toBe(group.listEl)
  })
  it('before 1.11: a heading row, and the settings go in the same container', () => {
    g.__apiVersion = '1.10.0'
    const c = document.createElement('div')
    expect(settingsSection(c, 'Book notes')).toBe(c)
  })
})

describe('rating is a number property', () => {
  const plugin = (types: unknown, has = true) => {
    const calls: string[][] = []
    const p = {
      app: { vault: { configDir: '.obsidian', adapter: { read: async (path: string) => { if (path !== '.obsidian/types.json' || types === undefined) throw new Error('missing'); return JSON.stringify(types) } } } },
      ...(has ? { registerPropertyType: (n: string, t: string) => { calls.push([n, t]) } } : {}),
    }
    return { p: p as never, calls }
  }
  it('on 1.16+ it is registered as a number', async () => {
    g.__apiVersion = '1.16.0'
    const { p, calls } = plugin({ types: { tags: 'tags' } })
    await registerRatingType(p)
    expect(calls).toEqual([['rating', 'number']])
  })
  it('a vault with no types file gets it too', async () => {
    g.__apiVersion = '1.16.0'
    const { p, calls } = plugin(undefined)
    await registerRatingType(p)
    expect(calls).toEqual([['rating', 'number']])
  })
  it('a vault where the reader gave rating another type keeps theirs', async () => {
    g.__apiVersion = '1.16.0'
    const { p, calls } = plugin({ types: { rating: 'text' } })
    await registerRatingType(p)
    expect(calls).toEqual([])
  })
  it('older Obsidian, or no such method: nothing happens and nothing throws', async () => {
    g.__apiVersion = '1.13.1'
    const a = plugin({}); await registerRatingType(a.p); expect(a.calls).toEqual([])
    g.__apiVersion = '1.16.0'
    const b = plugin({}, false); await expect(registerRatingType(b.p)).resolves.toBeUndefined()
  })
})
