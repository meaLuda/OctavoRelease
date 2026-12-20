import { describe, expect, it } from 'vitest'
import { devTickets } from '../src/devStrip'
import { QR } from '../src/devStripQr'

describe('developer strip tickets', () => {
  it('other platforms: the same three tickets, numbered 01 to 03', () => {
    const t = devTickets(false)
    expect(t.map(x => [x.no, x.cls])).toEqual([['No. 01', 'cloud'], ['No. 02', 'lpdf'], ['No. 03', 'btw']])
  })
  it('macOS desktop: StickyPeels comes first (No. 01), with the developer’s tagged link; munyala.pro stays last', () => {
    const t = devTickets(true)
    expect(t.map(x => [x.no, x.cls])).toEqual([['No. 01', 'sticky'], ['No. 02', 'cloud'], ['No. 03', 'lpdf'], ['No. 04', 'btw']])
    expect(t[0]).toMatchObject({ href: 'https://munyala.pro/stickypeels?utm_source=macnative.io', url: 'munyala.pro/stickypeels', label: 'StickyPeels' })
    // plans renamed: the Octavo ticket is Octavo Pro, and says the Pro features can be tried
    expect(t[1]).toMatchObject({ label: 'Octavo Pro', sub: 'Cloud library, OCR, natural voices. 4 free tries each.' })
  })
  it('every ticket has a bundled QR code', () => {
    for (const t of devTickets(true)) expect(QR[t.qr].d).toMatch(/^M0 0\.5h/)
  })
  it('each QR code opens the same link as its ticket (so a scan is counted like a click)', () => {
    for (const t of devTickets(true)) expect(QR[t.qr].text, t.cls).toBe(t.href)
  })
})
