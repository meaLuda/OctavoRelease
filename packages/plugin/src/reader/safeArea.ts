/** The device's safe-area insets in px (camera cutout, Dynamic Island, home indicator); all 0 on desktop. */
export interface Insets { top: number; right: number; bottom: number; left: number }

/** Read through a hidden element padded by env(safe-area-inset-*), as the mobile diagnostics do. */
export function safeAreaInsets(doc: Document): Insets {
  const probe = doc.body.createDiv({ cls: 'octavo-safe-area-probe' })
  const cs = doc.defaultView!.getComputedStyle(probe)
  const px = (v: string) => parseFloat(v) || 0
  const out = { top: px(cs.paddingTop), right: px(cs.paddingRight), bottom: px(cs.paddingBottom), left: px(cs.paddingLeft) }
  probe.remove()
  return out
}

/**
 * The EPUB page margins in px (foliate reads plain numbers only). Text starts below the status bar and camera cutout
 * when the reader reaches the top of the screen, ends above the footer (whose height includes the home indicator),
 * and keeps clear of a landscape notch.
 */
export function readerMargins(o: { narrow: boolean; side: number; safe: Insets; rootTop: number; footer: number }) {
  return {
    top: Math.round(Math.max(o.narrow ? 36 : 44, o.safe.top - o.rootTop + 12)),
    bottom: Math.round(Math.max(o.narrow ? 40 : 44, o.footer + 8)),
    left: Math.round(o.side + o.safe.left),
    right: Math.round(o.side + o.safe.right),
  }
}
