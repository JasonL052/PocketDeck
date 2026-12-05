/**
 * Spotify playlist sync (read-only). No backend: Authorization Code + PKCE straight from the PWA,
 * tokens kept in IndexedDB `kv` on this device. Synced playlists go through the normal playlist
 * import, so songs not in the library land in "Waiting for" and fill in when files are imported.
 *
 * API notes (Feb 2026 Web API changes): playlist songs are read from /playlists/{id}/items and
 * each entry holds the track under `item` (formerly `track`); the playlist object's `tracks`
 * became `items`. Songs are only readable for playlists the user owns or collaborates on.
 */
import { kvGet, kvSet } from './db'
import { importParsedPlaylists, library } from './library'
import type { ParsedPlaylist, WantedSong } from './playlistImport'
import { createStore, useStore } from './store'
import { showToast } from './ui'
import { plural } from './text'

const AUTH_URL = 'https://accounts.spotify.com/authorize'
const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const API = 'https://api.spotify.com/v1'
const SCOPES = 'playlist-read-private playlist-read-collaborative user-library-read'
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
export const LIKED_ID = 'liked'

const K = {
  clientId: 'spotify.clientId',
  auth: 'spotify.auth',
  pkce: 'spotify.pkce',
  selected: 'spotify.selected',
  lastSync: 'spotify.lastSync',
} as const

interface Auth {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export interface SpotifyPlaylistInfo {
  id: string
  name: string
  total: number | null
  /** False for playlists the user only follows: Spotify doesn't share their songs. */
  readable: boolean
}

interface SpotifyState {
  ready: boolean
  clientId: string
  connected: boolean
  selected: string[]
  lastSync: number | null
  syncing: boolean
  error: string | null
}

export const spotify = createStore<SpotifyState>({
  ready: false,
  clientId: '',
  connected: false,
  selected: [],
  lastSync: null,
  syncing: false,
  error: null,
})

export function useSpotify<S>(selector: (s: SpotifyState) => S): S {
  return useStore(spotify, selector)
}

/** The exact redirect address to register in the Spotify developer dashboard. */
export function redirectUri(): string {
  return `${location.origin}${location.pathname.replace(/index\.html$/, '')}`
}

/* ------------------------------------------------------------------ */
/* PKCE helpers                                                        */
/* ------------------------------------------------------------------ */

function randomString(len: number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = crypto.getRandomValues(new Uint8Array(len))
  return Array.from(bytes, (b) => chars[b % chars.length]).join('')
}

function base64Url(buf: ArrayBuffer): string {
  let s = ''
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

export async function setClientId(id: string) {
  const clientId = id.trim()
  await kvSet(K.clientId, clientId)
  spotify.set({ clientId })
}

export async function connectSpotify() {
  const { clientId } = spotify.get()
  if (!clientId) return
  const verifier = randomString(64)
  const state = randomString(16)
  const challenge = base64Url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  await kvSet(K.pkce, { verifier, state })
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
    state,
  })
  location.assign(`${AUTH_URL}?${params}`)
}

export async function disconnectSpotify() {
  await kvSet(K.auth, null)
  spotify.set({ connected: false, error: null })
}

async function tokenRequest(body: Record<string, string>): Promise<Auth> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const err = new Error(String(json.error_description || json.error || `Spotify sign-in failed (${res.status})`))
    ;(err as Error & { code?: unknown }).code = json.error
    throw err
  }
  const prev = await kvGet<Auth | null>(K.auth)
  const auth: Auth = {
    accessToken: String(json.access_token),
    // Spotify may or may not rotate the refresh token; keep the old one if none is returned.
    refreshToken: String(json.refresh_token ?? body.refresh_token ?? prev?.refreshToken ?? ''),
    expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000,
  }
  await kvSet(K.auth, auth)
  return auth
}

/** Finish sign-in if this page load is Spotify's redirect (?code=… or ?error=…). */
async function handleRedirect(): Promise<boolean> {
  const q = new URLSearchParams(location.search)
  const code = q.get('code')
  const error = q.get('error')
  if (!code && !error) return false
  // Drop the query, land on Settings.
  history.replaceState(null, '', `${redirectUri()}#/settings`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  const pkce = await kvGet<{ verifier: string; state: string } | null>(K.pkce)
  await kvSet(K.pkce, null)
  if (error) {
    showToast(error === 'access_denied' ? 'Spotify connection cancelled' : `Spotify: ${error}`, 4000)
    return true
  }
  if (!pkce || pkce.state !== q.get('state')) {
    showToast('Spotify sign-in expired. Try Connect again.', 4000)
    return true
  }
  try {
    await tokenRequest({
      grant_type: 'authorization_code',
      code: code!,
      redirect_uri: redirectUri(),
      client_id: spotify.get().clientId,
      code_verifier: pkce.verifier,
    })
    spotify.set({ connected: true, error: null })
    showToast('Spotify connected. Pick playlists to sync.', 3500)
  } catch (e) {
    showToast(e instanceof Error ? e.message : 'Spotify sign-in failed', 4000)
  }
  return true
}

let refreshing: Promise<Auth> | null = null
async function accessToken(force = false): Promise<string> {
  const auth = await kvGet<Auth | null>(K.auth)
  if (!auth) throw new Error('Not connected to Spotify')
  if (!force && auth.expiresAt - 60_000 > Date.now()) return auth.accessToken
  refreshing ??= tokenRequest({
    grant_type: 'refresh_token',
    refresh_token: auth.refreshToken,
    client_id: spotify.get().clientId,
  }).finally(() => (refreshing = null))
  try {
    return (await refreshing).accessToken
  } catch (e) {
    if ((e as { code?: unknown }).code === 'invalid_grant') {
      await disconnectSpotify()
      throw new Error('Spotify sign-in expired. Connect again in Settings.')
    }
    throw e
  }
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function api<T>(pathOrUrl: string): Promise<T> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API}${pathOrUrl}`
  let forced = false
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken(forced)}` } })
    if (res.ok) return (await res.json()) as T
    if (res.status === 401 && !forced) {
      forced = true
      continue
    }
    if (res.status === 429 || res.status >= 500) {
      const wait = Number(res.headers.get('Retry-After')) || 2 ** attempt
      await sleep(Math.min(wait, 30) * 1000)
      continue
    }
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    const err = new Error(body?.error?.message || `Spotify error ${res.status}`)
    ;(err as Error & { status?: number }).status = res.status
    throw err
  }
  throw new Error('Spotify is busy. Try again later.')
}

interface Page<T> {
  items: T[]
  next: string | null
}

async function allPages<T>(first: string): Promise<T[]> {
  const out: T[] = []
  let next: string | null = first
  while (next) {
    const page: Page<T> = await api<Page<T>>(next)
    out.push(...(page.items ?? []))
    next = page.next
  }
  return out
}

interface ApiTrack {
  type?: string
  name?: string
  duration_ms?: number
  artists?: { name?: string }[]
  album?: { name?: string }
}

/** Playlist entries hold the track under `item` (current API) or `track` (older responses). */
interface ApiPlaylistEntry {
  item?: ApiTrack | null
  track?: ApiTrack | null
}

interface ApiPlaylist {
  id: string
  name: string
  collaborative?: boolean
  owner?: { id?: string }
  items?: { total?: number } | null
  tracks?: { total?: number } | null
}

/** Spotify track → a "wanted" song. Skips podcast episodes and empty (removed) entries. */
export function toWantedSongs(tracks: (ApiTrack | null | undefined)[]): WantedSong[] {
  const out: WantedSong[] = []
  for (const t of tracks) {
    if (!t?.name || (t.type && t.type !== 'track')) continue
    out.push({
      title: t.name,
      artist: (t.artists ?? []).map((a) => a.name).filter(Boolean).join(', '),
      album: t.album?.name || undefined,
      durationMs: t.duration_ms || undefined,
      index: out.length,
    })
  }
  return out
}

export async function listSpotifyPlaylists(): Promise<SpotifyPlaylistInfo[]> {
  const [me, lists] = await Promise.all([api<{ id: string }>('/me'), allPages<ApiPlaylist>('/me/playlists?limit=50')])
  return lists
    .filter((p) => p?.id)
    .map((p) => ({
      id: p.id,
      name: p.name || 'Untitled playlist',
      total: p.items?.total ?? p.tracks?.total ?? null,
      readable: p.owner?.id === me.id || !!p.collaborative,
    }))
}

async function fetchPlaylist(id: string, name: string): Promise<ParsedPlaylist> {
  if (id === LIKED_ID) {
    const saved = await allPages<{ track?: ApiTrack | null; item?: ApiTrack | null }>('/me/tracks?limit=50')
    return { name, songs: toWantedSongs(saved.map((s) => s.item ?? s.track)), spotifyId: id }
  }
  const entries = await allPages<ApiPlaylistEntry>(`/playlists/${encodeURIComponent(id)}/items?limit=50`)
  return { name, songs: toWantedSongs(entries.map((e) => e.item ?? e.track)), spotifyId: id }
}

/* ------------------------------------------------------------------ */
/* Sync                                                                */
/* ------------------------------------------------------------------ */

export async function setSelected(ids: string[]) {
  await kvSet(K.selected, ids)
  spotify.set({ selected: ids })
}

/** Fetch every selected playlist and re-import it. Returns a short summary for a toast. */
export async function syncSpotify(): Promise<string> {
  const s = spotify.get()
  if (s.syncing) return 'Already syncing'
  if (!s.connected) throw new Error('Not connected to Spotify')
  if (!s.selected.length) return 'Pick at least one playlist to sync'
  spotify.set({ syncing: true, error: null })
  try {
    const names = new Map<string, string>([[LIKED_ID, 'Liked Songs']])
    if (s.selected.some((id) => id !== LIKED_ID)) {
      for (const p of await listSpotifyPlaylists()) names.set(p.id, p.name)
    }
    const parsed: ParsedPlaylist[] = []
    let skipped = 0
    for (const id of s.selected) {
      const name = names.get(id)
      if (!name) {
        skipped++ // deleted or unfollowed on Spotify: leave the local copy alone
        continue
      }
      try {
        parsed.push(await fetchPlaylist(id, name))
      } catch (e) {
        if ((e as { status?: number }).status === 403 || (e as { status?: number }).status === 404) skipped++
        else throw e
      }
    }

    const before = new Map(library.get().playlists.map((p) => [p.id, p.wanted?.length ?? 0]))
    const results = await importParsedPlaylists(parsed, 'Spotify')
    let newWaiting = 0
    for (const r of results) newWaiting += Math.max(0, r.missing - (before.get(r.id) ?? 0))

    const now = Date.now()
    await kvSet(K.lastSync, now)
    spotify.set({ lastSync: now })
    const parts = [`Synced ${plural(results.length, 'playlist')}`]
    if (newWaiting) parts.push(`${plural(newWaiting, 'new song')} waiting`)
    if (skipped) parts.push(`${skipped} skipped`)
    return parts.join(' · ')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    spotify.set({ error: msg })
    throw e
  } finally {
    spotify.set({ syncing: false })
  }
}

/** Load settings, finish a sign-in redirect, and run the weekly sync if it's due. */
export async function initSpotify() {
  const [clientId, auth, selected, lastSync] = await Promise.all([
    kvGet<string>(K.clientId),
    kvGet<Auth | null>(K.auth),
    kvGet<string[]>(K.selected),
    kvGet<number>(K.lastSync),
  ])
  spotify.set({
    ready: true,
    clientId: clientId ?? '',
    connected: !!auth?.refreshToken,
    selected: selected ?? [],
    lastSync: lastSync ?? null,
  })
  if (await handleRedirect()) return

  const s = spotify.get()
  const due = !s.lastSync || Date.now() - s.lastSync > WEEK_MS
  if (s.connected && s.selected.length && due && navigator.onLine) {
    try {
      showToast(`Spotify: ${await syncSpotify()}`, 3500)
    } catch (e) {
      console.warn('[spotify] weekly sync failed', e)
    }
  }
}
