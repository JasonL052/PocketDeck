/** Listening stats and smart playlists: pure functions over the library. */
import { splitArtists, type Track } from './library'

/* ------------------------------------------------------------------ */
/* Smart playlists                                                     */
/* ------------------------------------------------------------------ */

export type SmartKind = 'recently-added' | 'most-played' | 'recently-played' | 'never-played'

export const SMART_LISTS: { kind: SmartKind; label: string; blurb: string; icon: 'plus' | 'play' | 'clock' | 'songs' }[] = [
  { kind: 'recently-added', label: 'Recently Added', blurb: 'Newest imports first', icon: 'plus' },
  { kind: 'most-played', label: 'Most Played', blurb: 'Your top songs of all time', icon: 'play' },
  { kind: 'recently-played', label: 'Recently Played', blurb: 'What you listened to last', icon: 'clock' },
  { kind: 'never-played', label: 'Never Played', blurb: 'Songs you haven’t heard yet', icon: 'songs' },
]

const LIMIT = 100

export function smartTracks(kind: SmartKind, tracks: Track[]): Track[] {
  switch (kind) {
    case 'recently-added':
      return [...tracks].sort((a, b) => b.addedAt - a.addedAt).slice(0, LIMIT)
    case 'most-played':
      return tracks
        .filter((t) => t.playCount > 0)
        .sort((a, b) => b.playCount - a.playCount || (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))
        .slice(0, LIMIT)
    case 'recently-played':
      return tracks
        .filter((t) => t.lastPlayedAt)
        .sort((a, b) => b.lastPlayedAt! - a.lastPlayedAt!)
        .slice(0, LIMIT)
    case 'never-played':
      return tracks.filter((t) => !t.playCount).sort((a, b) => b.addedAt - a.addedAt)
  }
}

/* ------------------------------------------------------------------ */
/* Listening stats                                                     */
/* ------------------------------------------------------------------ */

export type Period = 'week' | 'month' | 'year' | 'all'

const DAY = 24 * 60 * 60 * 1000
/** Start of the rolling window, or null for all time. */
export function periodStart(period: Period, now = Date.now()): number | null {
  return period === 'week' ? now - 7 * DAY : period === 'month' ? now - 30 * DAY : period === 'year' ? now - 365 * DAY : null
}

export interface Stats {
  plays: number
  seconds: number
  songs: number
  topSongs: { track: Track; count: number }[]
  topArtists: { name: string; count: number }[]
}

/** `counts`: plays per track id. A song counts once for every artist credited on it. */
export function computeStats(counts: Map<string, number>, byId: Map<string, Track>, topN = 10): Stats {
  let plays = 0
  let seconds = 0
  const songs: { track: Track; count: number }[] = []
  const artists = new Map<string, { name: string; count: number }>()
  for (const [id, count] of counts) {
    const track = byId.get(id)
    if (!track || count <= 0) continue
    plays += count
    seconds += count * (track.durationSec || 0)
    songs.push({ track, count })
    const credited = new Map<string, string>()
    for (const name of splitArtists(track.artist || track.albumArtist || 'Unknown Artist')) credited.set(name.toLowerCase(), name)
    for (const [key, name] of credited) {
      const a = artists.get(key) ?? { name, count: 0 }
      a.count += count
      artists.set(key, a)
    }
  }
  const byCount = <T extends { count: number }>(a: T, b: T) => b.count - a.count
  return {
    plays,
    seconds,
    songs: songs.length,
    topSongs: songs.sort(byCount).slice(0, topN),
    topArtists: [...artists.values()].sort(byCount).slice(0, topN),
  }
}

/** All-time counts come from Track.playCount (includes plays from before the history existed). */
export function allTimeCounts(tracks: Track[]): Map<string, number> {
  return new Map(tracks.filter((t) => t.playCount > 0).map((t) => [t.id, t.playCount]))
}
