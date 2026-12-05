/**
 * Export playlists made in PocketDeck as one CSV (pocketdeck_playlists.csv) so other devices can
 * import them, e.g. via the Dropbox folder. Each row carries the playlist's id and last edit
 * time; importParsedPlaylists uses them to update the same playlist and never replace a newer
 * copy with an older one. Waiting ("not in library yet") songs are included in their places.
 *
 * Playlists imported from Spotify exports are skipped: they already have their own files.
 */
import { approximatePositions, library, type Playlist, type Track } from './library'
import { isIOS } from './platform'
import { plural } from './text'
import { showToast } from './ui'

export const EXPORT_FILE_NAME = 'pocketdeck_playlists.csv'

const HEADERS = ['Playlist', 'PocketDeck ID', 'Updated At', 'Track Name', 'Artist Name(s)', 'Album Name', 'Track Duration (ms)']

const cell = (v: string | number | undefined) => `"${String(v ?? '').replace(/"/g, '""')}"`

/** Playlists that belong in the export: made in PocketDeck (or received from another device). */
export function exportablePlaylists(playlists: Playlist[]): Playlist[] {
  return playlists.filter((p) => !p.importedFrom && (p.trackIds.length > 0 || (p.wanted?.length ?? 0) > 0))
}

export function buildPlaylistsCsv(playlists: Playlist[], byId: Map<string, Track>): string {
  const lines = [HEADERS.map(cell).join(',')]
  for (const p of playlists) {
    const head = [p.name, p.id, new Date(p.updatedAt).toISOString()]
    // Present songs and waiting songs, back in playlist order.
    const positions = approximatePositions(p)
    const rows: { at: number; cols: (string | number | undefined)[] }[] = []
    p.trackIds.forEach((id, i) => {
      const t = byId.get(id)
      if (t) rows.push({ at: positions[i]!, cols: [t.title, t.artist, t.album, t.durationSec ? Math.round(t.durationSec * 1000) : ''] })
    })
    for (const w of p.wanted ?? []) rows.push({ at: w.index, cols: [w.title, w.artist, w.album, w.durationMs] })
    rows.sort((a, b) => a.at - b.at)
    for (const r of rows) lines.push([...head, ...r.cols].map(cell).join(','))
  }
  return lines.join('\n') + '\n'
}

/** Save or share the export. Call from a tap handler (iOS share sheet needs the gesture). */
export function exportPlaylists() {
  const s = library.get()
  const mine = exportablePlaylists(s.playlists)
  if (!mine.length) {
    showToast('No playlists to export yet. Spotify imports already have their own files.', 4000)
    return
  }
  const file = new File([buildPlaylistsCsv(mine, s.byId)], EXPORT_FILE_NAME, { type: 'text/csv' })
  const done = `Exported ${plural(mine.length, 'playlist')}. Put the file in your Dropbox folder.`

  // iPhone: the share sheet offers "Save to Files" → Dropbox.
  if (isIOS() && navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file] }).then(
      () => showToast(done, 4000),
      (e: unknown) => {
        if ((e as DOMException)?.name !== 'AbortError') showToast('Couldn’t share the file', 3000)
      },
    )
    return
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = EXPORT_FILE_NAME
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  showToast(done, 4000)
}
