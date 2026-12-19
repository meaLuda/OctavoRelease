import { describe, expect, it } from 'vitest'
import { Platform } from 'obsidian'
import { menuTitle, meterEl, proBadge } from '../src/cloud/proUi'

describe('Pro badge and meter (design v7)', () => {
  it('the badge is one span saying Pro (CSS shows it uppercase, gold)', () => {
    const host = document.createElement('div')
    const b = proBadge(host)
    expect(b.className).toBe('octavo-pro-badge')
    expect(b.textContent).toBe('Pro')
    expect(proBadge(host, true).className).toBe('octavo-pro-badge is-mini')
  })

  it('a menu title carries the badge in Obsidian menus, and plain text "· Pro" in native menus (phones, or "Native menus" on)', () => {
    const t = menuTitle('Move to Octavo Cloud', true)
    expect(t).toBeInstanceOf(DocumentFragment)
    expect((t as DocumentFragment).textContent).toBe('Move to Octavo CloudPro')
    expect(menuTitle('Open', false)).toBe('Open')
    expect(menuTitle('Make searchable (OCR)', true, document, true)).toBe('Make searchable (OCR) · Pro')
    const before = Platform.isMobile
    ;(Platform as { isMobile: boolean }).isMobile = true
    expect(menuTitle('Make searchable (OCR)', true)).toBe('Make searchable (OCR) · Pro')
    ;(Platform as { isMobile: boolean }).isMobile = before
  })

  it('the meter is 4 dots, the ones left filled', () => {
    const m = meterEl(document.createElement('div'), 3)
    expect(m.querySelectorAll('i').length).toBe(4)
    expect(m.querySelectorAll('i.is-on').length).toBe(3)
    expect(m.getAttribute('aria-label')).toBe('3 of 4 free uses left')
  })
})
