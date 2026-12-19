import { Platform } from 'obsidian'

/**
 * The Pro badge and the free-uses meter, drawn the same everywhere a Pro feature appears (design v7): a small gold
 * pill saying Pro, and four dots with the uses left filled. Plain DOM (no Obsidian helpers) so it also works inside
 * menu titles, settings rows and popout windows.
 */
export function proBadge(parent: HTMLElement | DocumentFragment, mini = false): HTMLElement {
  const doc = (parent as Node).ownerDocument ?? activeDocument
  const b = doc.createElement('span')
  b.className = mini ? 'octavo-pro-badge is-mini' : 'octavo-pro-badge'
  b.textContent = 'Pro'
  parent.appendChild(b)
  return b
}

/**
 * A menu item title with the badge. Obsidian's own menus take a DocumentFragment; native menus (phones, and desktop
 * with "Native menus" on) take text only, so there the badge becomes " · Pro".
 */
export function menuTitle(label: string, pro: boolean, doc: Document = activeDocument, native = false): string | DocumentFragment {
  if (!pro) return label
  if (native || Platform.isMobile) return `${label} · Pro`
  const f = doc.createDocumentFragment()
  f.appendChild(doc.createTextNode(label))
  proBadge(f)
  return f
}

/** Four dots, the uses left filled. */
export function meterEl(parent: HTMLElement, left: number, limit = 4): HTMLElement {
  const doc = parent.ownerDocument
  const m = doc.createElement('span')
  m.className = 'octavo-pro-meter'
  m.setAttribute('aria-label', `${left} of ${limit} free uses left`)
  for (let i = 0; i < limit; i++) {
    const dot = doc.createElement('i')
    if (i < left) dot.className = 'is-on'
    m.appendChild(dot)
  }
  parent.appendChild(m)
  return m
}
