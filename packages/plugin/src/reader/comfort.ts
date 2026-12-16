import { Platform } from 'obsidian'
import { el } from './ui'
import type { RulerStyle } from '../settings'

/**
 * Reading comfort shared by the EPUB and PDF readers: a dimmer below the screen's lowest brightness,
 * keeping the screen on while reading, and a reading ruler.
 */

/** A black layer over the whole reader (pointer events pass through). 0 = off. */
export class Dimmer {
  private layer: HTMLElement
  constructor(root: HTMLElement) {
    this.layer = el('div', 'octavo-dim', root)
    this.layer.setAttribute('aria-hidden', 'true')
  }
  set(level: number): void {
    const v = Math.max(0, Math.min(0.7, level || 0))
    this.layer.toggle(v > 0)
    this.layer.setCssProps({ '--octavo-dim': String(v) })
  }
}

interface WakeLockSentinelLike { released: boolean; release(): Promise<void> }
type WakeNavigator = Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } }

/** Minutes without a page turn or tap after which the screen may sleep again. */
export const AWAKE_IDLE_MS = 10 * 60_000

/**
 * Keeps the screen on while a book is being read (Screen Wake Lock API). The lock is dropped after
 * AWAKE_IDLE_MS without activity, when the tab is hidden or the reader is not the active view, and
 * taken again on the next activity. Does nothing where the API is missing.
 */
export class AwakeKeeper {
  private lock: WakeLockSentinelLike | null = null
  /** A request on its way: further pokes wait for it instead of asking for (and leaking) a second lock. */
  private asking = false
  private idle = 0
  private wanted = false
  constructor(private doc: () => Document, private enabled: () => boolean, private active: () => boolean) {}

  /** Call on page turns, taps and scrolls. */
  poke(): void {
    if (!this.enabled() || !this.active()) return this.release()
    this.wanted = true
    window.clearTimeout(this.idle)
    this.idle = window.setTimeout(() => this.release(), AWAKE_IDLE_MS)
    if ((!this.lock || this.lock.released) && !this.asking) void this.acquire()
  }

  /** The page became visible again: the browser dropped the lock while hidden. */
  onVisible(): void { if (this.wanted && !this.doc().hidden) this.poke() }

  private async acquire(): Promise<void> {
    const wl = (this.doc().defaultView?.navigator as WakeNavigator)?.wakeLock
    if (!wl || this.doc().hidden) return
    this.asking = true
    try {
      const got = await wl.request('screen')
      // released (idle, closed, hidden) while the request was on its way: let it go at once
      if (!this.wanted) void got.release().catch(() => {})
      else this.lock = got
    } catch { this.lock = null } finally { this.asking = false }
  }

  release(): void {
    this.wanted = false
    window.clearTimeout(this.idle)
    const l = this.lock
    this.lock = null
    if (l && !l.released) void l.release().catch(() => {})
  }
}

/** A line of text on screen, top and bottom in viewport pixels; with columns side by side, also its column and the column's sides. */
export interface LineBand { top: number; bottom: number; col?: number; left?: number; right?: number }

/** A text rectangle in viewport pixels (left and right when the reader knows them). */
export interface TextRect { top: number; bottom: number; left?: number; right?: number }

/**
 * Columns side by side (a two-page spread, a two-column paper): horizontal ranges that no text crosses, left to right.
 * Text that spans the gap (a title across the page) makes it one column.
 */
export function textColumns(rects: TextRect[], gap = 12): Array<{ left: number; right: number }> {
  const xs = rects.filter(r => r.left !== undefined && r.right !== undefined).map(r => ({ left: r.left!, right: r.right! })).sort((a, b) => a.left - b.left)
  const cols: Array<{ left: number; right: number }> = []
  for (const r of xs) {
    const last = cols[cols.length - 1]
    if (last && r.left <= last.right + gap) last.right = Math.max(last.right, r.right)
    else cols.push({ ...r })
  }
  return cols
}

/**
 * Text rectangles (viewport pixels) merged into lines: rectangles that overlap vertically by at least half of
 * the shorter one are the same line. Only lines fully inside `top`..`bottom` are kept. With two or more columns
 * of text side by side, each column has its own lines (left column first, each top to bottom), so the ruler can
 * stay on the column being read; otherwise side-by-side rectangles share a line.
 */
export function mergeTextLines(rects: TextRect[], top: number, bottom: number): LineBand[] {
  const rs = rects.filter(r => r.bottom - r.top > 2 && r.top >= top - 1 && r.bottom <= bottom + 1)
  const cols = textColumns(rs)
  const perCol = cols.map(c => rows(rs.filter(r => r.left! >= c.left && r.right! <= c.right)))
  // a stray label in the margin doesn't make columns: at least two of them need two lines or more
  if (perCol.filter(ls => ls.length >= 2).length < 2) return rows(rs)
  return perCol.flatMap((ls, col) => ls.map(l => ({ ...l, col, left: cols[col].left, right: cols[col].right })))
}

function rows(rects: TextRect[]): LineBand[] {
  const rs = [...rects].sort((a, b) => a.top - b.top)
  const out: LineBand[] = []
  for (const r of rs) {
    const last = out[out.length - 1]
    const overlap = last ? Math.min(last.bottom, r.bottom) - Math.max(last.top, r.top) : 0
    if (last && overlap >= 0.5 * Math.min(last.bottom - last.top, r.bottom - r.top)) {
      last.top = Math.min(last.top, r.top); last.bottom = Math.max(last.bottom, r.bottom)
    } else out.push({ top: r.top, bottom: r.bottom })
  }
  return out
}

/** The column numbers present in `lines`, left to right (none when the text is one column). */
function columnsIn(lines: LineBand[]): number[] {
  return [...new Set(lines.map(l => l.col).filter((c): c is number => c !== undefined))].sort((a, b) => a - b)
}

/** Index of the line nearest to `y` (by its middle), or -1 when there are no lines. */
export function nearestLine(lines: LineBand[], y: number): number {
  let best = -1, d = Infinity
  lines.forEach((l, i) => {
    const dist = y < l.top ? l.top - y : y > l.bottom ? y - l.bottom : 0
    if (dist < d) { d = dist; best = i }
  })
  return best
}

/** The band over line `i` (and its neighbours when `count` is 3), with a little air above and below. */
export function bandOver(lines: LineBand[], i: number, count: 1 | 3): LineBand {
  const a = count === 3 ? Math.max(0, i - 1) : i, b = count === 3 ? Math.min(lines.length - 1, i + 1) : i
  const first = lines[a], last = lines[b]
  const pad = Math.max(2, (first.bottom - first.top) * 0.18)
  return { top: first.top - pad, bottom: last.bottom + pad }
}

/** Rectangles of the text under `root` (a book section or the PDF Text view) inside `view` (viewport pixels). */
export function textRects(root: Node, view: DOMRect, dx = 0, dy = 0): TextRect[] {
  const doc = root.ownerDocument ?? (root as Document)
  const out: TextRect[] = []
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (!(n as Text).data.trim() || n.parentElement?.closest('script,style,rt') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  const range = doc.createRange()
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const box = n.parentElement?.getBoundingClientRect()
    if (box && (box.bottom + dy < view.top || box.top + dy > view.bottom || box.right + dx < view.left || box.left + dx > view.right)) continue
    range.selectNodeContents(n)
    for (const r of Array.from(range.getClientRects())) {
      if (r.right + dx < view.left || r.left + dx > view.right || r.width < 1) continue
      out.push({ top: r.top + dy, bottom: r.bottom + dy, left: r.left + dx, right: r.right + dx })
    }
  }
  return out
}

export interface RulerLook { style: RulerStyle; lines: 1 | 3; darkness: number }

/**
 * Reading ruler (styles from the CHI 2023 study "Digital Reading Rulers"): Lightbox clears the line and dims the
 * rest, Shade dims only what is above (already read), Bar tints the line, Underline draws a line under it.
 * The band sits on real lines of text when the reader gives it a `lines` source, otherwise on a band of
 * `fallbackH`. Desktop: slides freely with the pointer, one line tall. Touch: drag the handle. Keys: up and down step it onto the next line (`step`);
 * after a page turn it starts on the first line again. Colours come from the theme; it glides between lines
 * unless the system asks for reduced motion.
 */
export class Ruler {
  private box: HTMLElement
  private handle: HTMLElement
  /** middle of the band, in pixels from the top of the reader */
  private y = -1
  private fallbackH = 28
  private look: RulerLook = { style: 'lightbox', lines: 1, darkness: 0.25 }
  private source: (() => LineBand[] | null) | null = null
  private cache: LineBand[] | null = null
  private pendingEdge: 1 | -1 | 0 = 0
  /** following the pointer or a finger: the band slides freely (a ruler over the page); keys and read-aloud step it onto lines */
  private free = false
  /** with columns side by side: the one being read, and a window x that picks it at the next placing (pointer, spoken word) */
  private col = 0
  private pickX: number | null = null
  private timer = 0
  on = false

  constructor(private root: HTMLElement) {
    this.box = el('div', 'octavo-ruler', root)
    this.box.setAttribute('aria-hidden', 'true')
    el('div', 'octavo-ruler-above', this.box)
    el('div', 'octavo-ruler-band', this.box)
    el('div', 'octavo-ruler-below', this.box)
    el('div', 'octavo-ruler-side is-left', this.box)
    el('div', 'octavo-ruler-side is-right', this.box)
    this.handle = el('div', 'octavo-ruler-handle', this.box)
    this.handle.setAttribute('aria-label', 'Drag the reading ruler')
    this.handle.addEventListener('pointerdown', e => this.drag(e))
    this.box.hide()
  }

  set(on: boolean, look: RulerLook, fallbackLineH: number): void {
    const was = this.on
    this.on = on
    this.look = look
    this.fallbackH = Math.max(14, fallbackLineH)
    this.box.toggle(on)
    this.handle.toggle(Platform.isMobile)
    this.box.dataset.style = look.style
    this.box.setCssProps({ '--ruler-dark': String(Math.max(0.05, Math.min(0.7, look.darkness))) })
    if (on && !was) this.pendingEdge = 1
    this.invalidate()
  }

  /** Where the lines of text are now (viewport pixels); null when there is no text layer. */
  setSource(fn: (() => LineBand[] | null) | null): void { this.source = fn; this.invalidate() }

  /**
   * The text moved (page turn, scroll, resize, new look): find the lines again once layout settles.
   * `edge`: a page turn forwards (1) puts the ruler on the first line, backwards (-1) on the last.
   */
  invalidate(edge: 1 | -1 | 0 = 0): void {
    if (edge) this.pendingEdge = this.pendingEdge || edge
    this.cache = null
    if (!this.on) return
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.place(), 180)
  }

  /** Pointer position in window coordinates (desktop), forwarded from the book's iframe too. */
  pointerAt(clientX: number, clientY: number): void {
    if (!this.on || Platform.isMobile) return
    this.y = clientY - this.root.getBoundingClientRect().top
    this.pickX = clientX
    this.free = true
    this.pendingEdge = 0 // the pointer is where the reader is looking: it wins over "start at the top"
    this.place()
  }

  /** Read-aloud: put the ruler on the line being spoken (window coordinates; `x` picks its column). */
  follow(top: number, bottom: number, x?: number): void {
    if (!this.on) return
    this.cache = null
    if (x !== undefined) this.pickX = x
    this.pendingEdge = 0
    this.free = false
    this.y = (top + bottom) / 2 - this.root.getBoundingClientRect().top
    this.place()
  }

  /** One line down (1) or up (-1). Returns false at the last (or first) line, where the page should turn. */
  step(dir: 1 | -1): boolean {
    const all = this.lines()
    const rt = this.root.getBoundingClientRect().top
    if (all?.length) {
      const lines = this.active(all).lines
      const i = nearestLine(lines, this.y + rt)
      this.free = false
      const next = i + dir
      if (next < 0 || next >= lines.length) {
        // the end of a column: carry on at the top of the next one (or the bottom of the one before) before the page turns
        const cols = columnsIn(all)
        const to = cols.indexOf(this.col) + dir
        if (to < 0 || to >= cols.length) { this.pendingEdge = dir; return false }
        this.col = cols[to]!
        const there = all.filter(l => l.col === this.col), l = dir > 0 ? there[0] : there[there.length - 1]
        this.y = (l.top + l.bottom) / 2 - rt
        this.place()
        return true
      }
      this.y = (lines[next].top + lines[next].bottom) / 2 - rt
      this.place()
      return true
    }
    const h = this.root.clientHeight || 1
    const next = this.y + dir * this.fallbackH
    if (next > h * 0.92 || next < h * 0.06) { this.pendingEdge = dir; return false }
    this.y = next
    this.place()
    return true
  }

  private lines(): LineBand[] | null {
    if (this.cache) return this.cache
    if (!this.source) return null
    try { this.cache = this.source() } catch { this.cache = null }
    return this.cache?.length ? this.cache : null
  }

  /**
   * With columns side by side, the lines of the column being read: under the pointer or spoken word, the first one
   * after a page turn forwards (the last one backwards), else the one it was on. One column: all the lines.
   */
  private active(all: LineBand[]): { lines: LineBand[]; col: { left: number; right: number; gapL: number; gapR: number } | null } {
    const cols = columnsIn(all)
    if (cols.length < 2) { this.col = 0; return { lines: all, col: null } }
    const side = (c: number) => all.find(l => l.col === c)!
    if (this.pendingEdge) this.col = this.pendingEdge > 0 ? cols[0] : cols[cols.length - 1]
    else if (this.pickX !== null) {
      const x = this.pickX
      const dist = (c: number) => { const s = side(c); return x < s.left! ? s.left! - x : x > s.right! ? x - s.right! : 0 }
      this.col = cols.reduce((a, b) => (dist(b) < dist(a) ? b : a))
    } else if (!cols.includes(this.col)) this.col = cols[0]!
    this.pickX = null
    const k = cols.indexOf(this.col), me = side(this.col)
    const prev = k > 0 ? side(cols[k - 1]) : null, next = k < cols.length - 1 ? side(cols[k + 1]) : null
    return {
      lines: all.filter(l => l.col === this.col),
      col: { left: me.left!, right: me.right!, gapL: prev ? me.left! - prev.right! : Infinity, gapR: next ? next.left! - me.right! : Infinity },
    }
  }

  private place(): void {
    if (!this.on) return
    const rr = this.root.getBoundingClientRect()
    const h = rr.height || 1
    const all = this.lines()
    const { lines, col } = all?.length ? this.active(all) : { lines: all, col: null }
    const n = this.look.lines
    let top: number, bottom: number
    if (this.pendingEdge) this.free = false
    if (lines?.length && this.free) {
      // slide with the pointer, as tall as the lines under it (their spacing, so it never cuts a line in half)
      const i = nearestLine(lines, this.y + rr.top)
      const l = lines[i], next = lines[i + 1], prev = lines[i - 1]
      const pitch = next ? next.top - l.top : prev ? l.top - prev.top : (l.bottom - l.top) * 1.3
      const bh = Math.max(l.bottom - l.top, Math.min(pitch, (l.bottom - l.top) * 2)) * n + (l.bottom - l.top) * 0.3
      top = Math.max(0, Math.min(h - bh, this.y - bh / 2)); bottom = top + bh
    } else if (lines?.length) {
      let i: number
      if (this.pendingEdge) i = this.pendingEdge > 0 ? Math.min(lines.length - 1, n === 3 ? 1 : 0) : Math.max(0, lines.length - (n === 3 ? 2 : 1))
      else i = nearestLine(lines, this.y < 0 ? rr.top + h * 0.3 : this.y + rr.top)
      const b = bandOver(lines, i, n)
      top = b.top - rr.top; bottom = b.bottom - rr.top
      this.y = (lines[i].top + lines[i].bottom) / 2 - rr.top
    } else {
      if (this.pendingEdge) this.y = this.pendingEdge > 0 ? h * 0.1 : h * 0.88
      else if (this.y < 0) this.y = h * 0.3
      const bh = this.fallbackH * (n === 3 ? 3 : 1) * 1.25
      top = Math.max(0, Math.min(h - bh, this.y - bh / 2)); bottom = top + bh
    }
    this.pendingEdge = 0
    // on one column of several the band covers that column (and a little air), not the whole page
    const x0 = col ? Math.max(0, col.left - rr.left - Math.min(14, col.gapL / 2)) : 0
    const x1 = col ? Math.max(0, rr.right - col.right - Math.min(14, col.gapR / 2)) : 0
    this.box.toggleClass('is-free', this.free)
    this.box.setCssProps({ '--ruler-top': `${Math.round(top)}px`, '--ruler-h': `${Math.round(bottom - top)}px`, '--ruler-x0': `${Math.round(x0)}px`, '--ruler-x1': `${Math.round(x1)}px` })
  }

  private drag(e: PointerEvent): void {
    e.preventDefault(); e.stopPropagation()
    const win = this.root.win
    const move = (ev: PointerEvent) => { this.y = ev.clientY - this.root.getBoundingClientRect().top; this.pickX = ev.clientX; this.free = true; this.pendingEdge = 0; this.place() }
    const up = () => { win.removeEventListener('pointermove', move); win.removeEventListener('pointerup', up); win.removeEventListener('pointercancel', up) }
    win.addEventListener('pointermove', move)
    win.addEventListener('pointerup', up)
    win.addEventListener('pointercancel', up)
  }
}
