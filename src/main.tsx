import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { loadLibrary } from './lib/library'
import { initPlayer } from './lib/player'
import { initSpotify } from './lib/spotify'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Load metadata (not audio) from IndexedDB, then restore the last playback session.
const loaded = loadLibrary()
void loaded.then(() => initPlayer())
// Spotify: finish a sign-in redirect, or run the weekly playlist sync if it's due.
void loaded.then(() => initSpotify()).catch((e) => console.warn('[spotify]', e))
