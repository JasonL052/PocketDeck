/**
 * Appearance: "auto" follows the device, "light"/"dark" force it. A forced choice is stored in
 * localStorage (read synchronously by the inline script in index.html so there's no flash) and
 * applied as data-theme on <html>; index.css keys its colour variables off that attribute.
 */
import { createStore, useStore } from './store'

export type Theme = 'auto' | 'light' | 'dark'

const KEY = 'pd-theme'
const BAR = { light: '#f4f5f9', dark: '#0f1115' }

function read(): Theme {
  try {
    const t = localStorage.getItem(KEY)
    return t === 'light' || t === 'dark' ? t : 'auto'
  } catch {
    return 'auto'
  }
}

const store = createStore<{ theme: Theme }>({ theme: read() })
export const useTheme = () => useStore(store, (s) => s.theme)

/** Match the browser/status-bar colour: forced themes override the media-based tags. */
function applyBarColor(theme: Theme) {
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    const original = m.dataset.media ?? m.getAttribute('media') ?? ''
    m.dataset.media = original
    if (theme === 'auto') {
      m.content = original.includes('dark') ? BAR.dark : BAR.light
      if (original) m.setAttribute('media', original)
    } else {
      m.content = BAR[theme]
      m.setAttribute('media', 'all')
    }
  })
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement
  if (theme === 'auto') delete root.dataset.theme
  else root.dataset.theme = theme
  applyBarColor(theme)
}

export function setTheme(theme: Theme) {
  try {
    if (theme === 'auto') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, theme)
  } catch {
    /* storage unavailable: applies for this session only */
  }
  store.set({ theme })
  applyTheme(theme)
}

/** Call once at startup (the inline script already set data-theme; this syncs the bar colour). */
export function initTheme() {
  applyTheme(store.get().theme)
}
