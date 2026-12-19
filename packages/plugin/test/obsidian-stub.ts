// Runtime stand-in for the types-only `obsidian` package in unit tests.
export class TFile {}
export class Notice { constructor(_m?: string) {} }
export const normalizePath = (p: string) => p.replace(/\/+/g, '/').replace(/^\/|\/$/g, '')
export const moment = () => ({ format: () => '2026-10-05', valueOf: () => 0 })
export const Platform = { isMobile: false, isPhone: false, isTablet: false, isDesktopApp: true, isMobileApp: false, isIosApp: false, isAndroidApp: false }
export const loadPdfJs = async () => ({})
export class Modal {
  app: unknown
  contentEl = document.createElement('div'); modalEl = document.createElement('div')
  constructor(app?: unknown) { this.app = app }
  open() { (globalThis as unknown as { __modals?: unknown[] }).__modals?.push(this) }
  close() {}
  setTitle() { return this }
}
export class Setting { constructor(_el?: unknown) {} setName() { return this } setDesc() { return this } setHeading() { return this } addButton() { return this } addToggle() { return this } addText() { return this } addDropdown() { return this } }
export const setIcon = () => {}
/** Tests set globalThis.__requestUrl to answer requests; by default every request fails. */
export const requestUrl = (p: { url: string }) => ((globalThis as unknown as { __requestUrl?: (p: unknown) => Promise<unknown> }).__requestUrl ?? (async () => ({ status: 500, json: undefined })))(p)
// Obsidian's popout-safe globals
;(globalThis as unknown as { activeDocument: Document }).activeDocument ??= document
;(globalThis as unknown as { activeWindow: Window }).activeWindow ??= window
export class AbstractInputSuggest<T> { constructor(_app?: unknown, _el?: unknown) {} protected getSuggestions(_q: string): T[] { return [] } close() {} setValue(_v: string) {} }
export class FuzzySuggestModal<T> extends Modal { setPlaceholder() {} getItems(): T[] { return [] } }
export class MarkdownRenderer { static render = async () => {} }
export class Component { load() {} unload() {} }
export class ButtonComponent {
  buttonEl = document.createElement('button'); text = ''; destructive = false; cancel = false; click?: () => unknown
  setButtonText(t: string) { this.text = t; return this } setDestructive() { this.destructive = true; return this } setWarning() { return this }
  onClick(f: () => unknown) { this.click = f; return this } setCancel() { this.cancel = true; return this } setInitialFocus() { return this }
}
/** Tests set globalThis.__apiVersion; by default the stub is Obsidian 1.13.1, the typings this build uses. */
export const requireApiVersion = (v: string) => {
  const have = ((globalThis as unknown as { __apiVersion?: string }).__apiVersion ?? '1.13.1').split('.').map(Number)
  const want = v.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((have[i] ?? 0) !== (want[i] ?? 0)) return (have[i] ?? 0) > (want[i] ?? 0)
  return true
}
export class ConfirmationModal extends Modal {
  title = ''; content = ''; buttons: ButtonComponent[] = []
  setTitle(t?: string) { this.title = t ?? ''; return this }
  setContent(c: string) { this.content = c; return this }
  addButton(cb: (b: ButtonComponent) => unknown) { const b = new ButtonComponent(); cb(b); this.buttons.push(b); return this }
  addCancelButton(text = 'Cancel') { this.buttons.push(new ButtonComponent().setButtonText(text).setCancel()); return this }
  onClose() {}
  close() { this.onClose() }
}
export class SettingGroup {
  static last: SettingGroup
  heading = ''; listEl = document.createElement('div')
  constructor(public containerEl: HTMLElement) { SettingGroup.last = this; containerEl.appendChild(this.listEl) }
  setHeading(h: string) { this.heading = h; return this }
}
