import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { loadLibrary } from './lib/library'
import { initDropbox } from './lib/dropbox'
import { initPlayer } from './lib/player'
import { initTheme } from './lib/theme'
import './index.css'

initTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Load metadata (not audio) from IndexedDB, then restore the last playback session.
const loaded = loadLibrary()
void loaded.then(() => initPlayer())
// Dropbox: finish a sign-in redirect, then auto-import new files from the folder.
void loaded.then(() => initDropbox()).catch((e) => console.warn('[dropbox]', e))
