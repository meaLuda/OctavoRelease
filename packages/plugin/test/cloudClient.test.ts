import { describe, expect, it } from 'vitest'
import { CloudClient } from '../src/cloud/CloudClient'

const ok = (json: unknown) => ({ status: 200, json })
function client(trials: unknown, tier = 'free') {
  const seen: string[] = []
  ;(globalThis as any).__modals = []
  ;(globalThis as any).__requestUrl = async (p: { url: string }) => {
    seen.push(p.url.replace('http://api.test', ''))
    if (p.url.endsWith('/v1/me')) return ok({ tier, entitlement: 'not-a-token', trials })
    if (p.url.endsWith('/v1/library')) return ok({ books: [{ id: 'b1', title: 'Kept book', filename: 'k.pdf', size: 1, format: 'pdf' }] })
    return { status: 404, json: {} }
  }
  const plugin = { settings: { cloud: { apiBase: 'http://api.test', token: 'session', email: 'a@x.io' }, ai: { provider: 'none' } }, saveSettings: async () => {}, app: {} }
  return { c: new CloudClient(plugin as any), seen, modals: () => (globalThis as any).__modals as Array<{ constructor: { name: string } }> }
}

describe('review fix: the Cloud library can always be browsed when signed in', () => {
  it('a lapsed reader whose library tries are used still sees the books kept for them (browsing is not a Pro action)', async () => {
    const t = client({ limit: 4, features: { library: { used: 4, left: 0 } } })
    await t.c.browse()
    expect(t.seen).toContain('/v1/library')
    expect(t.modals().map(m => m.constructor.name)).toEqual(['CloudLibraryModal'])
  })
  it('the same with free tries off (the server sends no tries)', async () => {
    const t = client(null)
    await t.c.browse()
    expect(t.modals().map(m => m.constructor.name)).toEqual(['CloudLibraryModal'])
  })
})
