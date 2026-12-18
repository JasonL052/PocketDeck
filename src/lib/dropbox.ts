/**
 * Dropbox folder auto-import (read-only). No backend: OAuth 2 code flow with PKCE straight from
 * the PWA; Dropbox issues long-lived refresh tokens to public clients, so each device signs in
 * once. The Dropbox app uses "App folder" access, so PocketDeck only ever sees
 * Dropbox/Apps/<app name>/.
 *
 * Only when the user taps "Check Now": the folder is listed; audio files not imported yet are
 * downloaded (3 at a time) and fed to the normal importer (tags, art, de-dup) as they arrive, so
 * downloading and importing overlap; then playlist exports (.csv/.zip, e.g. Exportify's
 * spotify_playlists.zip) are imported quietly.
 * `dropbox.seen` (file id → rev) avoids downloading the same file twice; files already in the
 * library (same name + size) are marked seen without downloading.
 */
import { kvGet, kvSet } from './db'
import { importFiles, importState } from './importer'
import { library } from './library'
import { SUPPORTED_EXTENSIONS } from './metadata'
import { importPlaylistFiles } from './playlistImportFlow'
import { createStore, useStore } from './store'
import { plural } from './text'
import { showToast } from './ui'

const AUTH_URL = 'https://www.dropbox.com/oauth2/authorize'
const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token'
const API = 'https://api.dropboxapi.com/2'
const CONTENT = 'https://content.dropboxapi.com/2'
/** Downloads running at once. */
const CONCURRENCY = 3
/** Downloaded files allowed to wait in the importer queue (bounds memory on iPhone). */
const MAX_WAITING = 4

const K = {
  appKey: 'dropbox.appKey',
  auth: 'dropbox.auth',
  pkce: 'dropbox.pkce',
  seen: 'dropbox.seen',
  lastCheck: 'dropbox.lastCheck',
} as const

interface Auth {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

interface DropboxState {
  ready: boolean
  appKey: string
  connected: boolean
  checking: boolean
  /** Files downloaded so far in the current check / files to download. */
  progress: { done: number; total: number } | null
  lastCheck: number | null
  lastResult: string | null
  error: string | null
}

export const dropbox = createStore<DropboxState>({
  ready: false,
  appKey: '',
  connected: false,
  checking: false,
  progress: null,
  lastCheck: null,
  lastResult: null,
  error: null,
})

export function useDropbox<S>(selector: (s: DropboxState) => S): S {
  return useStore(dropbox, selector)
}

/** The exact redirect URI to register in the Dropbox App Console. */
export function redirectUri(): string {
  return `${location.origin}${location.pathname.replace(/index\.html$/, '')}`
}

/* ------------------------------------------------------------------ */
/* Sign-in (PKCE)                                                      */
/* ------------------------------------------------------------------ */

function randomString(len: number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), (b) => chars[b % chars.length]).join('')
}

function base64Url(buf: ArrayBuffer): string {
  let s = ''
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function setAppKey(key: string) {
  const appKey = key.trim()
  await kvSet(K.appKey, appKey)
  dropbox.set({ appKey })
}

/**
 * Sign-in step 1. Returns the Dropbox page to open. There is deliberately NO redirect_uri:
 * Dropbox then shows an access code to paste back into the app. A redirect would leave the
 * installed app, and on iPhone/Mac the page it returns to can have separate storage from the
 * installed app, so the sign-in never completes there.
 */
export async function beginDropboxSignIn(): Promise<string> {
  const { appKey } = dropbox.get()
  if (!appKey) throw new Error('Enter your Dropbox App key first.')
  const verifier = randomString(64)
  const state = randomString(16)
  const challenge = base64Url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  await kvSet(K.pkce, { verifier, state })
  const params = new URLSearchParams({
    client_id: appKey,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    token_access_type: 'offline',
    state,
  })
  return `${AUTH_URL}?${params}`
}

/** Sign-in step 2: exchange the pasted code for long-lived access. */
export async function finishDropboxSignIn(rawCode: string): Promise<void> {
  const code = rawCode.replace(/\s+/g, '')
  if (!code) throw new Error('Paste the code Dropbox showed you.')
  const pkce = await kvGet<{ verifier: string; state: string } | null>(K.pkce)
  if (!pkce) throw new Error('Start again: tap Connect Dropbox first.')
  try {
    await tokenRequest({
      grant_type: 'authorization_code',
      code,
      client_id: dropbox.get().appKey,
      code_verifier: pkce.verifier,
    })
  } catch (e) {
    if ((e as { code?: unknown }).code === 'invalid_grant') throw new Error('That code didn’t work or has expired. Tap Connect Dropbox to get a new one.')
    throw e
  }
  await kvSet(K.pkce, null)
  dropbox.set({ connected: true, error: null })
}

export async function disconnectDropbox() {
  await kvSet(K.auth, null)
  dropbox.set({ connected: false, error: null, lastResult: null })
}

async function tokenRequest(body: Record<string, string>): Promise<Auth> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const err = new Error(String(json.error_description || json.error || `Dropbox sign-in failed (${res.status})`))
    ;(err as Error & { code?: unknown }).code = json.error
    throw err
  }
  const prev = await kvGet<Auth | null>(K.auth)
  const auth: Auth = {
    accessToken: String(json.access_token),
    refreshToken: String(json.refresh_token ?? body.refresh_token ?? prev?.refreshToken ?? ''),
    expiresAt: Date.now() + (Number(json.expires_in) || 14400) * 1000,
  }
  await kvSet(K.auth, auth)
  return auth
}

/** Finish sign-in if this page load is Dropbox's redirect (?code=… or ?error=…). */
async function handleRedirect(): Promise<boolean> {
  const q = new URLSearchParams(location.search)
  const code = q.get('code')
  const error = q.get('error')
  if (!code && !error) return false
  history.replaceState(null, '', `${redirectUri()}#/settings`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  const pkce = await kvGet<{ verifier: string; state: string } | null>(K.pkce)
  await kvSet(K.pkce, null)
  if (error) {
    showToast(error === 'access_denied' ? 'Dropbox connection cancelled' : `Dropbox: ${q.get('error_description') || error}`, 4000)
    return true
  }
  if (!pkce || pkce.state !== q.get('state')) {
    showToast('Dropbox sign-in expired. Try Connect again.', 4000)
    return true
  }
  try {
    await tokenRequest({
      grant_type: 'authorization_code',
      code: code!,
      client_id: dropbox.get().appKey,
      code_verifier: pkce.verifier,
      redirect_uri: redirectUri(),
    })
    dropbox.set({ connected: true, error: null })
    showToast('Dropbox connected. Tap Check Now to import your folder.', 3500)
  } catch (e) {
    showToast(e instanceof Error ? e.message : 'Dropbox sign-in failed', 4000)
  }
  return true
}

let refreshing: Promise<Auth> | null = null
async function accessToken(force = false): Promise<string> {
  const auth = await kvGet<Auth | null>(K.auth)
  if (!auth) throw new Error('Not connected to Dropbox')
  if (!force && auth.expiresAt - 60_000 > Date.now()) return auth.accessToken
  refreshing ??= tokenRequest({
    grant_type: 'refresh_token',
    refresh_token: auth.refreshToken,
    client_id: dropbox.get().appKey,
  }).finally(() => (refreshing = null))
  try {
    return (await refreshing).accessToken
  } catch (e) {
    if ((e as { code?: unknown }).code === 'invalid_grant') {
      await disconnectDropbox()
      throw new Error('Dropbox access was removed. Connect again in Settings.')
    }
    throw e
  }
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Fetch with auth, one token refresh on 401, and backoff on 429/5xx. */
async function authedFetch(url: string, init: RequestInit): Promise<Response> {
  let forced = false
  for (let attempt = 0; attempt < 4; attempt++) {
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${await accessToken(forced)}`)
    const res = await fetch(url, { ...init, headers })
    if (res.ok) return res
    if (res.status === 401 && !forced) {
      forced = true
      continue
    }
    if (res.status === 429 || res.status >= 500) {
      const wait = Number(res.headers.get('Retry-After')) || 2 ** attempt
      await sleep(Math.min(wait, 30) * 1000)
      continue
    }
    const text = await res.text().catch(() => '')
    throw new Error(`Dropbox error ${res.status}${text ? `: ${text.slice(0, 160)}` : ''}`)
  }
  throw new Error('Dropbox is busy. Try again later.')
}

async function rpc<T>(path: string, body: unknown): Promise<T> {
  const res = await authedFetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return (await res.json()) as T
}

export interface DropboxFile {
  '.tag': 'file' | 'folder' | 'deleted'
  id: string
  name: string
  path_display?: string
  size?: number
  rev?: string
  is_downloadable?: boolean
}

async function listAll(): Promise<DropboxFile[]> {
  type Page = { entries: DropboxFile[]; cursor: string; has_more: boolean }
  let page = await rpc<Page>('/files/list_folder', { path: '', recursive: true, include_non_downloadable_files: false })
  const out = [...page.entries]
  while (page.has_more) {
    page = await rpc<Page>('/files/list_folder/continue', { cursor: page.cursor })
    out.push(...page.entries)
  }
  return out.filter((e) => e['.tag'] === 'file' && e.is_downloadable !== false)
}

async function download(f: DropboxFile): Promise<File> {
  const res = await authedFetch(`${CONTENT}/files/download`, {
    method: 'POST',
    // Using the file id keeps the header ASCII-only (names may contain any characters).
    headers: { 'Dropbox-API-Arg': JSON.stringify({ path: f.id }) },
  })
  return new File([await res.blob()], f.name)
}

/* ------------------------------------------------------------------ */
/* Folder check                                                        */
/* ------------------------------------------------------------------ */

const ext = (name: string) => name.toLowerCase().split('.').pop() ?? ''
const isAudioName = (name: string) => SUPPORTED_EXTENSIONS.includes(ext(name))
const isPlaylistName = (name: string) => ['csv', 'tsv', 'zip'].includes(ext(name)) && !/^saved_albums/i.test(name)

/** Files queued in the importer but not stored yet. */
function importerWaiting(): number {
  const s = importState.get()
  return s.active ? s.total - s.done : 0
}

/** Resolve once fewer than `n` files are waiting in the importer (0 = fully idle). */
function importerBelow(n: number): Promise<void> {
  const ok = () => (n === 0 ? !importState.get().active : importerWaiting() < n)
  if (ok()) return Promise.resolve()
  return new Promise((resolve) => {
    const off = importState.subscribe(() => {
      if (ok()) {
        off()
        resolve()
      }
    })
  })
}

/** Decide which listed files need downloading. Pure, for testing. */
export function planDownloads(
  files: DropboxFile[],
  seen: Record<string, string>,
  local: { fileName: string; fileSize: number }[],
): { audio: DropboxFile[]; playlists: DropboxFile[]; alreadyHave: DropboxFile[] } {
  const have = new Set(local.map((t) => `${t.fileName}\u0000${t.fileSize}`))
  const audio: DropboxFile[] = []
  const playlists: DropboxFile[] = []
  const alreadyHave: DropboxFile[] = []
  for (const f of files) {
    if (f.name.startsWith('.') || seen[f.id] === f.rev) continue
    if (isAudioName(f.name)) {
      if (!seen[f.id] && have.has(`${f.name}\u0000${f.size}`)) alreadyHave.push(f)
      else audio.push(f)
    } else if (isPlaylistName(f.name)) playlists.push(f)
  }
  return { audio, playlists, alreadyHave }
}

export async function checkDropbox(): Promise<string> {
  const s = dropbox.get()
  if (s.checking) return 'Already checking'
  if (!s.connected) throw new Error('Not connected to Dropbox')
  dropbox.set({ checking: true, error: null, progress: null })
  try {
    const seen = (await kvGet<Record<string, string>>(K.seen)) ?? {}
    const files = await listAll()
    const { audio, playlists, alreadyHave } = planDownloads(files, seen, library.get().tracks)
    for (const f of alreadyHave) seen[f.id] = f.rev ?? ''
    if (alreadyHave.length) await kvSet(K.seen, seen)

    let failed = 0
    const tracksBefore = library.get().tracks.length
    // The importer starts a fresh run (and clears its issue list) whenever it goes idle, so
    // collect file names it couldn't store while we're feeding it.
    const importIssues = new Set<string>()
    const offIssues = importState.subscribe(() => importState.get().issues.forEach((i) => importIssues.add(i.name)))
    const handed: DropboxFile[] = []
    dropbox.set({ progress: audio.length ? { done: 0, total: audio.length } : null })
    let nextIdx = 0
    const worker = async () => {
      while (nextIdx < audio.length) {
        const f = audio[nextIdx++]!
        await importerBelow(MAX_WAITING)
        try {
          importFiles([await download(f)])
          handed.push(f)
        } catch (e) {
          failed++
          console.warn('[dropbox] download failed', f.name, e)
        }
        dropbox.set((x) => ({ progress: x.progress && { ...x.progress, done: x.progress.done + 1 } }))
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, audio.length) }, worker))
      await importerBelow(0)
    } finally {
      offIssues()
    }
    // Remember files once (not per file); unfinished ones are found by name + size next time.
    for (const f of handed) if (!importIssues.has(f.name)) seen[f.id] = f.rev ?? ''
    failed += handed.filter((f) => importIssues.has(f.name)).length
    if (handed.length) await kvSet(K.seen, seen)
    const songs = Math.max(0, library.get().tracks.length - tracksBefore)

    let lists = 0
    for (const f of playlists) {
      try {
        lists += await importPlaylistFiles([await download(f)], { quiet: true })
        seen[f.id] = f.rev ?? ''
        await kvSet(K.seen, seen)
      } catch (e) {
        failed++
        console.warn('[dropbox] playlist import failed', f.name, e)
      }
    }

    const now = Date.now()
    await kvSet(K.lastCheck, now)
    const parts: string[] = []
    if (songs) parts.push(`${plural(songs, 'new song')}`)
    if (lists) parts.push(`${plural(lists, 'playlist')} updated`)
    if (failed) parts.push(`${failed} couldn’t be imported`)
    const result = parts.length ? parts.join(' · ') : 'Up to date'
    dropbox.set({ lastCheck: now, lastResult: result })
    return result
  } catch (e) {
    dropbox.set({ error: e instanceof Error ? e.message : String(e) })
    throw e
  } finally {
    dropbox.set({ checking: false, progress: null })
  }
}

/** Load settings and finish a sign-in redirect. Checking only happens on "Check Now". */
export async function initDropbox() {
  // A failed read (iOS can drop its IndexedDB connection) must never leave Settings without
  // the Dropbox section, so fall back to "not set up" and still mark ready.
  const safe = <T,>(p: Promise<T | undefined>) => p.catch(() => undefined)
  const [appKey, auth, lastCheck] = await Promise.all([
    safe(kvGet<string>(K.appKey)),
    safe(kvGet<Auth | null>(K.auth)),
    safe(kvGet<number>(K.lastCheck)),
  ])
  dropbox.set({ ready: true, appKey: appKey ?? '', connected: !!auth?.refreshToken, lastCheck: lastCheck ?? null })
  await handleRedirect().catch(() => undefined)
}
