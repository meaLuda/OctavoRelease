import { describe, expect, it } from 'vitest'
import { devTickets } from '../src/devStrip'
import { QR } from '../src/devStripQr'

describe('developer strip tickets', () => {
  it('other platforms: the same three tickets, numbered 01 to 03', () => {
    const t = devTickets(false)
    expect(t.map(x => [x.no, x.cls])).toEqual([['No. 01', 'cloud'], ['No. 02', 'lpdf'], ['No. 03', 'btw']])
  })
  it('macOS desktop: StickyPeels is No. 03 and munyala.pro moves to No. 04', () => {
    const t = devTickets(true)
    expect(t.map(x => [x.no, x.cls])).toEqual([['No. 01', 'cloud'], ['No. 02', 'lpdf'], ['No. 03', 'sticky'], ['No. 04', 'btw']])
    expect(t[2]).toMatchObject({ href: 'https://munyala.pro/stickypeels', url: 'munyala.pro/stickypeels', label: 'StickyPeels' })
    // plans renamed: the first ticket is Octavo Pro, and says the Pro features can be tried
    expect(t[0]).toMatchObject({ label: 'Octavo Pro', sub: 'Cloud library, OCR, natural voices. 4 free tries each.' })
  })
  it('every ticket has a bundled QR code', () => {
    for (const t of devTickets(true)) expect(QR[t.qr].d).toMatch(/^M0 0\.5h/)
  })
})
