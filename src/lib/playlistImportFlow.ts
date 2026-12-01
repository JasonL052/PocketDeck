import { importParsedPlaylists } from './library'
import { parsePlaylistFile } from './playlistImport'
import { navigate } from './router'
import { plural } from './text'
import { closeSheet, showToast } from './ui'

export const PLAYLIST_ACCEPT = '.csv,.tsv,.txt,text/csv,text/plain'

/** Read exported playlist files (Exportify CSV etc.), create playlists, report the result. */
export async function importPlaylistFiles(files: File[]) {
  closeSheet()
  let total = 0
  let lastId: string | null = null
  const summaries: string[] = []

  for (const f of files) {
    let text: string
    try {
      text = await f.text()
    } catch {
      summaries.push(`Couldn’t read ${f.name}`)
      continue
    }
    const parsed = parsePlaylistFile(f.name, text)
    if (!parsed.length) {
      summaries.push(`No songs found in ${f.name}`)
      continue
    }
    const results = await importParsedPlaylists(parsed, f.name)
    for (const r of results) {
      total++
      lastId = r.id
      const all = r.matched + r.missing
      summaries.push(
        r.missing
          ? `“${r.name}”: ${r.matched} of ${plural(all, 'song')} found`
          : `“${r.name}”: all ${plural(all, 'song')} found`,
      )
    }
  }

  if (total === 1 && lastId) navigate(`/playlists/${lastId}`)
  else if (total > 1) navigate('/playlists')
  showToast(total > 1 ? `Imported ${plural(total, 'playlist')}` : summaries[0] ?? 'Nothing imported', 4000)
}
