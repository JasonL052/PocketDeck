import * as db from './db'
import { buildMatchIndex, matchSong, type ParsedPlaylist, type WantedSong } from './playlistImport'
import { createStore, useStore } from './store'
import { compareText, normalize, sortKey, uid } from './text'

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

/** Lightweight metadata record (~0.5 KB). The audio blob lives in the `audio` store. */
export interface Track {
  id: string
  title: string
  artist: string
  album: string
  albumArtist: string
  trackNo: number | null
  trackTotal: number | null
  discNo: number | null
  year: number | null
  genre: string | null
  compilation: boolean
  durationSec: number
  codec: string | null
  container: string
  sampleRate: number | null
  bitrate: number | null
  fileName: string
  fileSize: number
  mime: string
  artId: string | null
  contentHash: string
  playable: boolean
  addedAt: number
  playCount: number
  lastPlayedAt: number | null
}

export interface Playlist {
  id: string
  name: string
  trackIds: string[]
  createdAt: number
  updatedAt: number
  /** Imported playlists: songs not in the library yet. Filled in automatically on import. */
  wanted?: WantedSong[]
  /** Where an imported playlist came from (file name), for display. */
  importedFrom?: string
}

/** Albums and artists are derived from tracks in memory (cheap even for thousands). */
export interface Album {
  id: string
  title: string
  artist: string
  year: number | null
  artId: string | null
  trackIds: string[]
  durationSec: number
  sort: string
}

export interface Artist {
  id: string
  name: string
  albumIds: string[]
  trackIds: string[]
  artId: string | null
  sort: string
}

export const UNKNOWN_ARTIST = 'Unknown Artist'
export const UNKNOWN_ALBUM = 'Unknown Album'
export const VARIOUS_ARTISTS = 'Various Artists'

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

interface LibraryState {
  loaded: boolean
  error: string | null
  tracks: Track[]
  byId: Map<string, Track>
  albums: Album[]
  albumById: Map<string, Album>
  artists: Artist[]
  artistById: Map<string, Artist>
  playlists: Playlist[]
  /** Bumped on every change; handy as a cheap dependency. */
  version: number
}

export const library = createStore<LibraryState>({
  loaded: false,
  error: null,
  tracks: [],
  byId: new Map(),
  albums: [],
  albumById: new Map(),
  artists: [],
  artistById: new Map(),
  playlists: [],
  version: 0,
})

export function useLibrary<S>(selector: (s: LibraryState) => S): S {
  return useStore(library, selector)
}

export function albumArtistOf(t: Pick<Track, 'albumArtist' | 'artist' | 'compilation'>) {
  if (t.albumArtist) return t.albumArtist
  if (t.compilation) return VARIOUS_ARTISTS
  return t.artist || UNKNOWN_ARTIST
}

export function albumIdOf(t: Track) {
  return `${normalize(albumArtistOf(t))}|${normalize(t.album || UNKNOWN_ALBUM)}`
}

/**
 * Split a collaboration credit into its artists: "Jay Chou, A-Mei Chang" → both. Splits on
 * commas, semicolons, "feat./ft./featuring", " / " and Chinese 、，；. Does NOT split on "&" or
 * "and" (Simon & Garfunkel, Mumford & Sons) or "Tyler, The Creator"-style names.
 */
export function splitArtists(name: string): string[] {
  const parts = name
    .split(/\s*(?:[,;、，；]|\s\/\s|\s(?:feat\.?|ft\.?|featuring)\s)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 2 || parts.slice(1).some((p) => /^the\s/i.test(p))) return [name.trim() || name]
  return parts
}

/** Id of the first-listed artist: where "Go to Artist" should lead for a collaboration. */
export function primaryArtistId(name: string) {
  return artistIdOf(splitArtists(name)[0] ?? name)
}

export function artistIdOf(name: string) {
  return normalize(name) || 'unknown'
}

function compareTracksInAlbum(a: Track, b: Track) {
  return (
    (a.discNo ?? 1) - (b.discNo ?? 1) ||
    (a.trackNo ?? 9999) - (b.trackNo ?? 9999) ||
    compareText(a.title, b.title)
  )
}

function derive(tracks: Track[], playlists: Playlist[]): Omit<LibraryState, 'loaded' | 'error' | 'version'> {
  const sorted = [...tracks].sort((a, b) => compareText(sortKey(a.title), sortKey(b.title)))
  const byId = new Map(sorted.map((t) => [t.id, t]))

  const albumMap = new Map<string, Album & { tracks: Track[] }>()
  for (const t of tracks) {
    const id = albumIdOf(t)
    let a = albumMap.get(id)
    if (!a) {
      const title = t.album || UNKNOWN_ALBUM
      a = { id, title, artist: albumArtistOf(t), year: t.year, artId: t.artId, trackIds: [], durationSec: 0, sort: sortKey(title), tracks: [] }
      albumMap.set(id, a)
    }
    a.tracks.push(t)
    a.durationSec += t.durationSec || 0
    a.artId ??= t.artId
    if (t.year && (!a.year || t.year > a.year)) a.year = t.year
  }
  const albums: Album[] = [...albumMap.values()]
    .map(({ tracks: ts, ...a }) => ({ ...a, trackIds: ts.sort(compareTracksInAlbum).map((t) => t.id) }))
    .sort((a, b) => compareText(a.sort, b.sort) || compareText(a.artist, b.artist))

  const artistMap = new Map<string, Artist>()
  const ensureArtist = (name: string) => {
    const id = artistIdOf(name)
    let ar = artistMap.get(id)
    if (!ar) {
      ar = { id, name, albumIds: [], trackIds: [], artId: null, sort: sortKey(name) }
      artistMap.set(id, ar)
    }
    return ar
  }
  for (const a of albums) {
    // A collaboration album ("Jay Chou, A-Mei Chang") is listed under each artist.
    for (const name of a.artist === VARIOUS_ARTISTS ? [a.artist] : splitArtists(a.artist)) {
      const ar = ensureArtist(name)
      ar.albumIds.push(a.id)
      ar.artId ??= a.artId
    }
  }
  for (const t of sorted) {
    // A song counts once for every artist credited on it (album artist and track artist).
    const credited = new Set<string>()
    for (const credit of [albumArtistOf(t), t.artist || UNKNOWN_ARTIST]) {
      if (credit === VARIOUS_ARTISTS) continue
      for (const name of splitArtists(credit)) {
        const ar = ensureArtist(name)
        if (credited.has(ar.id)) continue
        credited.add(ar.id)
        ar.trackIds.push(t.id)
      }
    }
    if (!credited.size) ensureArtist(albumArtistOf(t)).trackIds.push(t.id)
  }
  for (const ar of artistMap.values()) {
    ar.albumIds.sort((x, y) => (albumMap.get(y)?.year ?? 0) - (albumMap.get(x)?.year ?? 0))
  }
  // Most songs first; ties alphabetical.
  const artists = [...artistMap.values()].sort((a, b) => b.trackIds.length - a.trackIds.length || compareText(a.sort, b.sort))

  return {
    tracks: sorted,
    byId,
    albums,
    albumById: new Map(albums.map((a) => [a.id, a])),
    artists,
    artistById: new Map(artists.map((a) => [a.id, a])),
    playlists: [...playlists].sort((a, b) => compareText(a.name, b.name)),
  }
}

function commit(tracks: Track[], playlists: Playlist[]) {
  library.set((s) => ({ ...derive(tracks, playlists), version: s.version + 1 }))
}

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

export async function loadLibrary() {
  try {
    const [tracks, playlists] = await Promise.all([db.getAll<Track>('tracks'), db.getAll<Playlist>('playlists')])
    commit(tracks, playlists)
    library.set({ loaded: true, error: null })
    // Re-check "waiting for" songs against the whole library, so matching improvements
    // (or songs imported before the playlist) are picked up without a new import.
    if (playlists.some((p) => p.wanted?.length)) void resolveWanted().catch((e) => console.warn('[library] resolveWanted', e))
  } catch (e) {
    console.error('[library] load failed', e)
    library.set({ loaded: true, error: e instanceof Error ? e.message : String(e) })
  }
}

/* ------------------------------------------------------------------ */
/* Track mutations                                                     */
/* ------------------------------------------------------------------ */

export function hasContentHash(hash: string) {
  return library.get().tracks.some((t) => t.contentHash === hash)
}

/** Add already-persisted tracks to the in-memory library. */
export function addTracksToMemory(tracks: Track[]) {
  const s = library.get()
  commit([...s.tracks, ...tracks], s.playlists)
  if (s.playlists.some((p) => p.wanted?.length)) void resolveWanted(tracks)
}

export async function updateTrack(id: string, patch: Partial<Track>) {
  const s = library.get()
  const t = s.byId.get(id)
  if (!t) return
  const next = { ...t, ...patch }
  await db.put('tracks', next)
  const cur = library.get()
  commit(cur.tracks.map((x) => (x.id === id ? next : x)), cur.playlists)
}

/** Delete tracks + their audio, remove them from playlists, and drop orphaned artwork. */
export async function deleteTracks(ids: string[]) {
  const drop = new Set(ids)
  const s = library.get()
  const remaining = s.tracks.filter((t) => !drop.has(t.id))
  const usedArt = new Set(remaining.map((t) => t.artId).filter(Boolean))
  const orphanArt = [...new Set(s.tracks.filter((t) => drop.has(t.id) && t.artId && !usedArt.has(t.artId)).map((t) => t.artId!))]
  const changedPlaylists = s.playlists
    .filter((p) => p.trackIds.some((id) => drop.has(id)))
    // Not an edit of the playlist itself: keep updatedAt so cross-device "newest wins" isn't skewed.
    .map((p) => ({ ...p, trackIds: p.trackIds.filter((id) => !drop.has(id)) }))

  await db.withStores(['tracks', 'audio', 'artThumbs', 'artFull', 'playlists'], 'readwrite', (tx) => {
    for (const id of ids) {
      tx.objectStore('tracks').delete(id)
      tx.objectStore('audio').delete(id)
    }
    for (const a of orphanArt) {
      tx.objectStore('artThumbs').delete(a)
      tx.objectStore('artFull').delete(a)
    }
    for (const p of changedPlaylists) tx.objectStore('playlists').put(p)
  })

  const byPl = new Map(changedPlaylists.map((p) => [p.id, p]))
  commit(remaining, s.playlists.map((p) => byPl.get(p.id) ?? p))
}

export async function wipeLibrary() {
  await db.clearStores(['tracks', 'audio', 'artThumbs', 'artFull', 'playlists', 'kv'])
  commit([], [])
}

/* ------------------------------------------------------------------ */
/* Playlists                                                           */
/* ------------------------------------------------------------------ */

async function savePlaylist(p: Playlist) {
  await db.put('playlists', p)
  const s = library.get()
  const exists = s.playlists.some((x) => x.id === p.id)
  commit(s.tracks, exists ? s.playlists.map((x) => (x.id === p.id ? p : x)) : [...s.playlists, p])
  return p
}

function getPlaylist(id: string) {
  const p = library.get().playlists.find((x) => x.id === id)
  if (!p) throw new Error('Playlist not found')
  return p
}

export function createPlaylist(name: string, trackIds: string[] = []) {
  const now = Date.now()
  return savePlaylist({ id: uid(), name: name.trim() || 'Untitled Playlist', trackIds, createdAt: now, updatedAt: now })
}

export function renamePlaylist(id: string, name: string) {
  return savePlaylist({ ...getPlaylist(id), name: name.trim() || 'Untitled Playlist', updatedAt: Date.now() })
}

export function addToPlaylist(id: string, trackIds: string[]) {
  const p = getPlaylist(id)
  return savePlaylist({ ...p, trackIds: [...p.trackIds, ...trackIds], updatedAt: Date.now() })
}

export function removeFromPlaylist(id: string, index: number) {
  const p = getPlaylist(id)
  const trackIds = p.trackIds.filter((_, i) => i !== index)
  return savePlaylist({ ...p, trackIds, updatedAt: Date.now() })
}

export function movePlaylistItem(id: string, from: number, to: number) {
  const p = getPlaylist(id)
  if (to < 0 || to >= p.trackIds.length || from === to) return Promise.resolve(p)
  const trackIds = [...p.trackIds]
  const [item] = trackIds.splice(from, 1)
  trackIds.splice(to, 0, item!)
  return savePlaylist({ ...p, trackIds, updatedAt: Date.now() })
}

export async function deletePlaylist(id: string) {
  await db.del('playlists', id)
  const s = library.get()
  commit(s.tracks, s.playlists.filter((p) => p.id !== id))
}

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

export function tracksFor(ids: string[]): Track[] {
  const byId = library.get().byId
  return ids.map((id) => byId.get(id)).filter((t): t is Track => !!t)
}

export function getAudioBlob(trackId: string): Promise<Blob | undefined> {
  return db.get<{ trackId: string; blob: Blob }>('audio', trackId).then((r) => r?.blob)
}

/* ------------------------------------------------------------------ */
/* Imported (e.g. Spotify) playlists                                   */
/* ------------------------------------------------------------------ */

/**
 * Insert a matched track where it belonged in the original playlist: right after the
 * nearest earlier song that's already present.
 */
function insertAt(trackIds: string[], positions: number[], trackId: string, index: number) {
  let at = 0
  for (let i = 0; i < positions.length; i++) if (positions[i]! < index) at = i + 1
  trackIds.splice(at, 0, trackId)
  positions.splice(at, 0, index)
}

/** Match a parsed playlist against `tracks`; returns ordered ids + still-missing songs. */
function matchPlaylist(songs: WantedSong[], tracks: Track[]) {
  const index = buildMatchIndex(tracks)
  const trackIds: string[] = []
  const wanted: WantedSong[] = []
  for (const song of songs) {
    const t = matchSong(song, index)
    if (t) trackIds.push(t.id)
    else wanted.push(song)
  }
  return { trackIds, wanted }
}

export interface PlaylistImportResult {
  name: string
  id: string
  matched: number
  missing: number
  replaced: boolean
  /** PocketDeck export whose playlist is already as new (or newer) here: left alone. */
  unchanged?: boolean
}

/** Create (or replace same-named imported) playlists from parsed files. */
export async function importParsedPlaylists(parsed: ParsedPlaylist[], fileName: string): Promise<PlaylistImportResult[]> {
  const results: PlaylistImportResult[] = []
  for (const pl of parsed) {
    const s = library.get()
    const { trackIds, wanted } = matchPlaylist(pl.songs, s.tracks)
    const now = Date.now()
    if (pl.id) {
      // PocketDeck export: same playlist on every device; the newest edit wins, never older.
      const mine = s.playlists.find((p) => p.id === pl.id)
      if (mine && pl.updatedAt != null && mine.updatedAt >= pl.updatedAt) {
        results.push({ name: mine.name, id: mine.id, matched: trackIds.length, missing: wanted.length, replaced: false, unchanged: true })
        continue
      }
      const saved = await savePlaylist({
        id: pl.id,
        name: pl.name,
        trackIds,
        wanted,
        createdAt: mine?.createdAt ?? now,
        updatedAt: pl.updatedAt ?? now,
      })
      results.push({ name: saved.name, id: saved.id, matched: trackIds.length, missing: wanted.length, replaced: !!mine })
      continue
    }
    const existing = s.playlists.find((p) => p.importedFrom && p.name.toLowerCase() === pl.name.toLowerCase())
    const saved = await savePlaylist({
      id: existing?.id ?? uid(),
      name: pl.name,
      trackIds,
      wanted,
      importedFrom: fileName,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })
    results.push({ name: saved.name, id: saved.id, matched: trackIds.length, missing: wanted.length, replaced: !!existing })
  }
  return results
}

/** After new tracks arrive, move any now-available "wanted" songs into their playlists. */
export async function resolveWanted(newTracks?: Track[]) {
  const s = library.get()
  const pool = newTracks ?? s.tracks
  if (!pool.length) return
  const index = buildMatchIndex(pool)
  for (const p of s.playlists) {
    if (!p.wanted?.length) continue
    // Reconstruct original positions of present tracks so inserts land in order.
    const trackIds = [...p.trackIds]
    const positions = approximatePositions(p)
    const stillWanted: WantedSong[] = []
    let changed = false
    for (const w of p.wanted) {
      const t = matchSong(w, index)
      if (t) {
        insertAt(trackIds, positions, t.id, w.index)
        changed = true
      } else stillWanted.push(w)
    }
    if (changed) {
      const cur = library.get().playlists.find((x) => x.id === p.id)
      // Filling in waiting songs isn't a user edit: keep updatedAt (see importParsedPlaylists).
      if (cur) await savePlaylist({ ...cur, trackIds, wanted: stillWanted })
    }
  }
}

/**
 * Original-index estimate for each present track: the gaps left by wanted songs tell us
 * where present songs sat. (Exact unless the user reordered the playlist by hand, in which
 * case new songs still land in a sensible place.)
 */
export function approximatePositions(p: Playlist): number[] {
  const missing = new Set((p.wanted ?? []).map((w) => w.index))
  const out: number[] = []
  let idx = 0
  for (let i = 0; i < p.trackIds.length; i++) {
    while (missing.has(idx)) idx++
    out.push(idx++)
  }
  return out
}

export async function clearWanted(id: string) {
  const p = getPlaylist(id)
  await savePlaylist({ ...p, wanted: [], updatedAt: Date.now() })
}
