/**
 * Import playlists exported from Spotify (or other services) as CSV / text files and
 * match their songs against the local library.
 *
 * Supported inputs:
 *  - Exportify CSV (exportify.app): "Track Name", "Artist Name(s)", "Album Name",
 *    "Track Duration (ms)". One playlist per file; name comes from the file name.
 *  - CSVs with a "Playlist name" column (e.g. TuneMyMusic): split into several playlists.
 *  - Any CSV with title + artist columns (headers matched loosely).
 *  - PocketDeck's own export (pocketdeck_playlists.csv): "Playlist", "PocketDeck ID",
 *    "Updated At" + song columns; grouped by ID so playlists keep their identity across devices.
 *  - Plain text: one song per line, "Artist - Title".
 */
import { normalize } from './text'
import type { Track } from './library'

export interface WantedSong {
  title: string
  artist: string
  album?: string
  durationMs?: number
  /** Position in the original playlist (0-based). */
  index: number
}

export interface ParsedPlaylist {
  name: string
  songs: WantedSong[]
  /** PocketDeck export only: the playlist's id and last edit time on the exporting device. */
  id?: string
  updatedAt?: number
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

/** RFC 4180-ish CSV parser (quoted fields, escaped quotes, CRLF, embedded newlines). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const s = text.replace(/^﻿/, '')
  const delim = guessDelimiter(s)

  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === delim) {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      row.push(field)
      if (row.some((f) => f.trim() !== '')) rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  row.push(field)
  if (row.some((f) => f.trim() !== '')) rows.push(row)
  return rows
}

function guessDelimiter(s: string): string {
  const firstLine = s.slice(0, s.search(/\r?\n|$/))
  const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length] as const)
  return counts.sort((a, b) => b[1] - a[1])[0]![0]
}

function findColumn(headers: string[], ...patterns: RegExp[]): number {
  const h = headers.map((x) => x.trim().toLowerCase())
  for (const p of patterns) {
    const i = h.findIndex((x) => p.test(x))
    if (i >= 0) return i
  }
  return -1
}

function nameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Imported Playlist'
}

export function parsePlaylistFile(fileName: string, text: string): ParsedPlaylist[] {
  const isCsv = /\.(csv|tsv)$/i.test(fileName) || /^﻿?"?[^\n]*(track|title|song)[^\n]*[,;\t]/i.test(text)
  return isCsv ? parseCsvPlaylists(fileName, text) : parseTextPlaylist(fileName, text)
}

function parseCsvPlaylists(fileName: string, text: string): ParsedPlaylist[] {
  const rows = parseCsv(text)
  if (rows.length < 2) return []
  const headers = rows[0]!
  const cTitle = findColumn(headers, /^track name$/, /^track$/, /^title$/, /^song( name)?$/, /^name$/, /track.*name/, /title/)
  const cArtist = findColumn(headers, /^artist name\(s\)$/, /^artist name$/, /^artists?$/, /artist/)
  const cAlbum = findColumn(headers, /^album name$/, /^album$/, /album(?! artist)(?! uri)/)
  const cDur = findColumn(headers, /duration.*ms/, /duration/)
  const cPlaylist = findColumn(headers, /^playlist( name)?$/, /playlist/)
  const cId = findColumn(headers, /^pocketdeck id$/)
  const cUpdated = findColumn(headers, /^updated at$/)
  if (cTitle < 0) return []

  const groups = new Map<string, WantedSong[]>()
  const meta = new Map<string, { name: string; id?: string; updatedAt?: number }>()
  const fallbackName = nameFromFile(fileName)
  for (const r of rows.slice(1)) {
    const title = r[cTitle]?.trim()
    if (!title) continue
    const name = (cPlaylist >= 0 ? r[cPlaylist]?.trim() : '') || fallbackName
    const id = cId >= 0 ? r[cId]?.trim() || undefined : undefined
    const pl = id ? `id:${id}` : name
    if (!meta.has(pl)) {
      const updated = cUpdated >= 0 ? Date.parse(r[cUpdated] ?? '') : NaN
      meta.set(pl, { name, id, updatedAt: Number.isFinite(updated) ? updated : undefined })
    }
    const list = groups.get(pl) ?? []
    const dur = cDur >= 0 ? Number(r[cDur]) : NaN
    list.push({
      title,
      artist: cArtist >= 0 ? (r[cArtist] ?? '').trim() : '',
      album: cAlbum >= 0 ? r[cAlbum]?.trim() || undefined : undefined,
      durationMs: Number.isFinite(dur) && dur > 0 ? dur : undefined,
      index: list.length,
    })
    groups.set(pl, list)
  }
  return [...groups].map(([key, songs]) => ({ ...meta.get(key)!, songs }))
}

function parseTextPlaylist(fileName: string, text: string): ParsedPlaylist[] {
  const songs: WantedSong[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*\d+[.)]\s+/, '').trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(line)
    songs.push(m ? { artist: m[1]!, title: m[2]!, index: songs.length } : { artist: '', title: line, index: songs.length })
  }
  return songs.length ? [{ name: nameFromFile(fileName), songs }] : []
}

/* ------------------------------------------------------------------ */
/* Matching                                                            */
/* ------------------------------------------------------------------ */

/**
 * Normalize a title for matching: drop "(feat. X)", "- Remastered 2011", "(Radio Edit)"-style
 * version suffixes that differ between streaming catalogs and file tags.
 */
export function titleKey(title: string): string {
  let t = title
    .replace(/\s*[([](feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/gi, '')
    .replace(/\s+(feat\.?|ft\.?|featuring)\s.+$/i, '')
    .replace(/\s+-\s+((\d{4}\s+)?(digital(ly)?\s+)?remaster(ed)?(\s+\d{4})?(\s+version)?|single version|album version|radio edit|mono|stereo|explicit|clean|bonus track)\b.*$/i, '')
    .replace(/\s*[([]((\d{4}\s+)?(digital(ly)?\s+)?remaster(ed)?(\s+\d{4})?(\s+version)?|explicit|clean|single version|album version|radio edit|mono|stereo|bonus track)[)\]]/gi, '')
  t = normalize(t)
  return t || normalize(title)
}

function artistTokens(s: string): string[] {
  return s
    .split(/\s*(?:,|;|&|\/|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\band\b|\bx\b)\s*/i)
    .map((a) => normalize(a).replace(/^the /, ''))
    .filter(Boolean)
}

/**
 * Looser key: the title with any trailing subtitle removed, e.g.
 * "不染 (電視劇《香蜜沉沉燼如霜》主題曲)" → "不染", "你的答案 - 电视剧《…》主题曲" → "你的答案",
 * "Song [Live]" → "song". Only used as a fallback, and only when the artist also matches.
 */
export function baseTitleKey(title: string): string {
  let t = title.trim()
  for (;;) {
    const next = t
      .replace(/\s*[([（【][^()[\]（）【】]*[)\]）】]\s*$/u, '')
      .replace(/\s+[-–—－]\s+.*$/u, '')
      .trim()
    if (next === t || !next) break
    t = next
  }
  return normalize(t) || titleKey(title)
}

export interface MatchIndex {
  byTitle: Map<string, Track[]>
  byBase: Map<string, Track[]>
}

function addTo(map: Map<string, Track[]>, key: string, t: Track) {
  const list = map.get(key)
  if (list) list.push(t)
  else map.set(key, [t])
}

export function buildMatchIndex(tracks: Track[]): MatchIndex {
  const byTitle = new Map<string, Track[]>()
  const byBase = new Map<string, Track[]>()
  for (const t of tracks) {
    addTo(byTitle, titleKey(t.title), t)
    addTo(byBase, baseTitleKey(t.title), t)
  }
  return { byTitle, byBase }
}

/**
 * Best local track for a wanted song, or null. Title must match; artist must overlap if both known.
 * Falls back to matching base titles (subtitles dropped), which additionally requires known,
 * overlapping artists.
 */
export function matchSong(song: WantedSong, index: MatchIndex): Track | null {
  return (
    bestCandidate(song, index.byTitle.get(titleKey(song.title)), false) ??
    bestCandidate(song, index.byBase.get(baseTitleKey(song.title)), true)
  )
}

function bestCandidate(song: WantedSong, candidates: Track[] | undefined, requireArtist: boolean): Track | null {
  if (!candidates?.length) return null
  const want = artistTokens(song.artist)
  if (requireArtist && !want.length) return null

  let best: Track | null = null
  let bestScore = -Infinity
  for (const t of candidates) {
    const have = artistTokens(`${t.artist}, ${t.albumArtist}`)
    let score = 0
    if (requireArtist && !have.length) continue
    if (want.length && have.length) {
      const overlap = want.some((w) => have.some((h) => h === w || h.includes(w) || w.includes(h)))
      if (!overlap) continue // same title, different artist: not a match
      score += 10
    }
    if (song.album && t.album && normalize(song.album) === normalize(t.album)) score += 4
    if (song.durationMs && t.durationSec) {
      const diff = Math.abs(song.durationMs / 1000 - t.durationSec)
      score += diff < 3 ? 3 : diff < 10 ? 1 : -2
    }
    if (!t.playable) score -= 5
    if (score > bestScore) {
      bestScore = score
      best = t
    }
  }
  return best
}
