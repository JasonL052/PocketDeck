# PocketDeck: notes for Claude Code

Personal, offline-first music player PWA. Hosted on GitHub Pages
(https://jasonl052.github.io/PocketDeck/), installed on iPhone (Safari → Add to Home Screen)
and Mac (Safari → Add to Dock). The owner imports their own audio files; everything is stored
on-device in IndexedDB. No backend, no accounts, no analytics. Personal use only.

## Commands

```bash
npm install          # commit package-lock.json if it changed
npm run dev          # Vite dev server (service worker disabled in dev)
npm run build        # tsc --noEmit && vite build → dist/
npm run preview      # serve the production build (with service worker)
npm run typecheck
```

Deploy = push to `main`. `.github/workflows/deploy.yml` builds and publishes `dist/` to Pages.
Never break the build on `main`: run `npm run build` before committing.

## Stack (keep it lean)

Vite 8 · React 19 · TypeScript (strict, `noUncheckedIndexedAccess`) · Tailwind CSS 4 ·
vite-plugin-pwa (Workbox `generateSW`, `registerType: 'prompt'`).
**Runtime dependency is React only.** The tag parser, IndexedDB layer, router, store and
virtual list are hand-written on purpose (small, testable, no Safari-hostile deps). Ask the
owner before adding runtime dependencies.

## Layout

```
src/lib/
  db.ts               IndexedDB: tracks · audio · artThumbs · artFull · playlists · kv
                      (withStores() retries once on iOS "connection lost")
  library.ts          in-memory library store; albums/artists DERIVED from tracks (not stored);
                      playlists incl. imported ones with `wanted` (missing songs) + resolveWanted()
  metadata/           tag + duration parser: id3.ts, mp3.ts (Xing/VBRI/CBR), mp4.ts (ilst/mvhd/stsd),
                      flac.ts, riff.ts (WAV/AIFF), vorbis.ts, genres.ts. Never throws.
  importer.ts         queue → fingerprint (SHA-256 of first 256 KB + size) → parse → artwork →
                      audio blob → track record. Audio written BEFORE metadata.
  playlistImport.ts   Exportify/CSV/TXT parsing + title/artist matching (titleKey strips
                      feat./remaster suffixes; same title + different artist = no match)
  playlistImportFlow.ts  UI glue for playlist import
  artwork.ts          192/640 px JPEG resize; LRU object-URL cache (useArtUrl)
  player.ts           audio engine (see invariants below)
  router.ts           hash router (#/albums/:id). Hash routing is REQUIRED (GitHub Pages + base './')
  store.ts            tiny external store + useStore(selector)
  ui.ts               sheets / prompts / confirms / toasts
src/components/       AppShell, Sidebar, TabBar, MiniPlayer, PlayerBar, NowPlaying, Sheets,
                      Import (pickers, drag-drop, progress), VirtualList, TrackList, …
src/views/            Songs/Albums/Artists (LibraryViews), Playlists, Search, Settings
```

## Invariants: don't regress these

- `vite.config.ts` `base: './'` + hash routes. Manifest `start_url`/`scope` are `./`.
- Service worker: `registerType: 'prompt'`, never auto-reload (it would stop playback).
  No runtime caching; audio/art are `blob:` URLs from IndexedDB.
- **Player** (`lib/player.ts`):
  - One long-lived `<audio>` element; no Web Audio graph (breaks iOS background playback).
  - `unlock()` must run synchronously inside tap handlers (plays a silent WAV once) so later
    async IndexedDB reads can still start playback on iOS.
  - Next track's blob URL is prefetched; `onEnded` swaps `src` synchronously (locked-screen
    reliability). Max two audio object URLs alive; revoke old ones.
  - UI status follows real element events only (`playing`/`pause`/…), not optimistic state.
  - Media Session: register play/pause/previoustrack/nexttrack/seekto. Do NOT register
    seekbackward/seekforward (iOS would replace prev/next with ±10 s on the lock screen).
  - Watchdog recreates the element if play() resolves but nothing plays (iOS 26 reopen bug).
  - Session (queue/index/position/shuffle/repeat) persisted to `kv` every ~5 s and on pagehide.
- iOS: `audio.volume` is ignored, so the volume slider is hidden on iOS. Inputs use font-size
  ≥16px (prevents zoom). Respect safe areas (`pt-safe`, `pb-safe`, `--sab`).
- Import `accept` lists extensions explicitly (iOS greys out FLAC with `audio/*` alone);
  Blob type is set from the sniffed container, not `File.type` (often empty on iOS).
- Installed app storage is separate from Safari tabs and per device; there is no sync.

## Testing

There's no automated test suite in the repo yet (previous work was verified with throwaway
Node/Playwright scripts). Good first task: add Vitest (parser + playlist matching + library
logic with fake-indexeddb) and a Playwright e2e that imports generated audio and plays it.
Test fixtures can be generated with ffmpeg (`sine` source + `-metadata` + attached cover),
covering MP3 (ID3v2.3 and 2.4, VBR), M4A (AAC), FLAC with PICTURE, WAV with INFO, untagged.
Things only a real device verifies: lock-screen playback/controls, FLAC on iOS, background
auto-advance, reopen-after-suspend.

## Style

- Design tokens in `src/index.css` (`--pd-*`, violet accent, slate neutrals, light/dark).
  Use semantic Tailwind colors (`bg-surface`, `text-ink-2`, `text-accent`), not raw colors.
- Copy is plain and friendly; Apple-Music-like layout (large titles, mini-player, sheets).
- Owner is not a full-time developer: explain deploy/update steps simply when relevant.
