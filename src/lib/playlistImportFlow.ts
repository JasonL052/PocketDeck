import { kvGet, kvSet } from './db'
import { importParsedPlaylists } from './library'
import { parsePlaylistFile } from './playlistImport'
import { navigate } from './router'
import { createStore, useStore } from './store'
import { plural } from './text'
import { closeSheet, showToast } from './ui'
import { isZip, readZip } from './zip'

export const PLAYLIST_ACCEPT = '.csv,.tsv,.txt,.zip,text/csv,text/plain,application/zip'
export const EXPORTIFY_URL = 'https://exportify.app/'

const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000
const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000
const K_LAST = 'playlists.lastImport'
const K_SNOOZE = 'playlists.refreshSnoozedUntil'

/* ------------------------------------------------------------------ */
/* Weekly refresh reminder                                             */
/* ------------------------------------------------------------------ */

const refresh = createStore<{ lastImport: number | null; snoozedUntil: number; loaded: boolean }>({
  lastImport: null,
  snoozedUntil: 0,
  loaded: false,
})

let loading: Promise<void> | null = null
function loadRefreshState() {
  loading ??= Promise.all([kvGet<number>(K_LAST), kvGet<number>(K_SNOOZE)])
    .then(([lastImport, snoozedUntil]) => refresh.set({ lastImport: lastImport ?? null, snoozedUntil: snoozedUntil ?? 0, loaded: true }))
    .catch(() => refresh.set({ loaded: true }))
  return loading
}

/**
 * True when imported playlists are a week old and the reminder isn't snoozed.
 * `fallback` is used before the first import is recorded (playlists imported by older versions).
 */
export function useRefreshDue(fallbackLastImport: number | null): boolean {
  void loadRefreshState()
  const s = useStore(refresh, (x) => x)
  if (!s.loaded) return false
  const last = s.lastImport ?? fallbackLastImport
  if (!last) return false
  const now = Date.now()
  return now - last > REFRESH_AFTER_MS && now > s.snoozedUntil
}

export async function snoozeRefresh() {
  const snoozedUntil = Date.now() + SNOOZE_MS
  refresh.set({ snoozedUntil })
  await kvSet(K_SNOOZE, snoozedUntil)
}

async function markImported() {
  const now = Date.now()
  refresh.set({ lastImport: now, snoozedUntil: 0 })
  await kvSet(K_LAST, now)
  await kvSet(K_SNOOZE, 0)
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

interface TextFile {
  name: string
  text: string
}

const PLAYLIST_FILE = /\.(csv|tsv|txt)$/i

/** Expand .zip files (Exportify "Export All") into their playlist files. */
async function readPlaylistFiles(files: File[], problems: string[]): Promise<TextFile[]> {
  const out: TextFile[] = []
  const utf8 = new TextDecoder('utf-8')
  for (const f of files) {
    try {
      const buf = await f.arrayBuffer()
      if (isZip(new Uint8Array(buf, 0, Math.min(4, buf.byteLength)))) {
        const entries = (await readZip(buf)).filter((e) => {
          const base = e.name.split('/').pop() ?? ''
          return (
            PLAYLIST_FILE.test(base) &&
            !base.startsWith('.') &&
            !e.name.startsWith('__MACOSX/') &&
            !/^saved_albums/i.test(base) // Exportify's saved-albums list isn't a playlist
          )
        })
        if (!entries.length) problems.push(`No playlists found in ${f.name}`)
        for (const e of entries) {
          const base = e.name.split('/').pop()!
          // Exportify names Liked Songs "liked.csv"
          out.push({ name: /^liked\.csv$/i.test(base) ? 'Liked Songs.csv' : base, text: utf8.decode(e.data) })
        }
      } else {
        out.push({ name: f.name, text: utf8.decode(buf) })
      }
    } catch {
      problems.push(`Couldn’t read ${f.name}`)
    }
  }
  return out
}

/**
 * Read exported playlist files (Exportify CSV / zip etc.), create or update playlists, report the
 * result. `quiet` (background imports, e.g. from Dropbox): no navigation, no toast.
 * Returns the number of playlists created or updated.
 */
export async function importPlaylistFiles(files: File[], { quiet = false }: { quiet?: boolean } = {}): Promise<number> {
  if (!quiet) closeSheet()
  let total = 0
  let unchanged = 0
  let fromSpotify = false
  let waiting = 0
  let lastId: string | null = null
  const summaries: string[] = []

  for (const f of await readPlaylistFiles(files, summaries)) {
    const parsed = parsePlaylistFile(f.name, f.text)
    if (!parsed.length) {
      summaries.push(`No songs found in ${f.name}`)
      continue
    }
    const results = await importParsedPlaylists(parsed, f.name)
    for (const r of results) {
      if (r.unchanged) {
        unchanged++
        continue
      }
      total++
      // PocketDeck's own export (has ids) shouldn't reset the weekly Spotify reminder.
      if (!parsed.some((p) => p.id)) fromSpotify = true
      waiting += r.missing
      lastId = r.id
      const all = r.matched + r.missing
      summaries.push(
        r.missing
          ? `“${r.name}”: ${r.matched} of ${plural(all, 'song')} found`
          : `“${r.name}”: all ${plural(all, 'song')} found`,
      )
    }
  }

  if (fromSpotify) await markImported()
  if (quiet) return total
  if (total === 1 && lastId) navigate(`/playlists/${lastId}`)
  else if (total > 1) navigate('/playlists')
  showToast(
    total > 1
      ? `Updated ${plural(total, 'playlist')}${waiting ? ` · ${plural(waiting, 'song')} waiting` : ''}`
      : total
        ? summaries[summaries.length - 1]!
        : unchanged
          ? 'Playlists are already up to date'
          : (summaries[0] ?? 'Nothing imported'),
    4000,
  )
  return total
}
