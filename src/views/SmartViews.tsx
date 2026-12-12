import { useEffect, useMemo, useState } from 'react'
import { Artwork } from '../components/Artwork'
import { NotFound, PlayShuffle, useDocumentTitle } from '../components/Common'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'
import { PageHeader } from '../components/PageHeader'
import { TrackList } from '../components/TrackList'
import { primaryArtistId, useLibrary } from '../lib/library'
import { loadPlayCounts } from '../lib/playLog'
import { playTracks } from '../lib/player'
import { href } from '../lib/router'
import { allTimeCounts, computeStats, periodStart, SMART_LISTS, smartTracks, type Period, type SmartKind } from '../lib/stats'
import { formatDuration, plural } from '../lib/text'

/** Rows shown at the top of the Playlists page. */
export function SmartLinks() {
  const tracks = useLibrary((s) => s.tracks)
  return (
    <section className="pb-1">
      {SMART_LISTS.map((l) => (
        <a key={l.kind} href={href(`/smart/${l.kind}`)} className="flex h-18 items-center gap-3 px-4 hover:bg-surface-2/60 md:px-8">
          <span className="grid size-14 place-items-center rounded-lg bg-accent/12 text-accent">
            <Icon name={l.icon} size={24} />
          </span>
          <span className="flex min-w-0 flex-1 items-center justify-between gap-2 self-stretch border-b border-line">
            <span className="min-w-0">
              <span className="block truncate text-[16px]">{l.label}</span>
              <span className="block truncate text-[13px] text-ink-3">
                {l.blurb}
                {tracks.length ? ` · ${plural(smartTracks(l.kind, tracks).length, 'song')}` : ''}
              </span>
            </span>
            <Icon name="chevronRight" size={18} className="shrink-0 text-ink-3" />
          </span>
        </a>
      ))}
      <a href={href('/stats')} className="flex h-18 items-center gap-3 px-4 hover:bg-surface-2/60 md:px-8">
        <span className="grid size-14 place-items-center rounded-lg bg-accent/12 text-accent">
          <Icon name="chart" size={24} />
        </span>
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2 self-stretch border-b border-line">
          <span className="min-w-0">
            <span className="block truncate text-[16px]">Listening Stats</span>
            <span className="block truncate text-[13px] text-ink-3">Your top songs and artists</span>
          </span>
          <Icon name="chevronRight" size={18} className="shrink-0 text-ink-3" />
        </span>
      </a>
    </section>
  )
}

export function SmartPlaylistView({ kind }: { kind: string }) {
  const def = SMART_LISTS.find((l) => l.kind === kind)
  const all = useLibrary((s) => s.tracks)
  const tracks = useMemo(() => (def ? smartTracks(def.kind, all) : []), [def, all])
  useDocumentTitle(def?.label ?? 'Playlist')

  if (!def) {
    return (
      <>
        <PageHeader title="Playlist" back={{ label: 'Playlists', path: '/playlists' }} compact />
        <NotFound what="playlist" />
      </>
    )
  }
  const duration = tracks.reduce((n, t) => n + (t.durationSec || 0), 0)
  const context = { label: def.label, path: `/smart/${def.kind}` }
  const empty: Record<SmartKind, string> = {
    'recently-added': 'Import some music and it will show up here.',
    'most-played': 'Songs you listen to all the way through will appear here.',
    'recently-played': 'Songs you listen to all the way through will appear here.',
    'never-played': 'You’ve played everything at least once. Nice!',
  }
  return (
    <>
      <PageHeader title={def.label} back={{ label: 'Playlists', path: '/playlists' }} compact />
      <section className="flex flex-col items-center gap-5 px-4 pt-2 pb-5 text-center md:flex-row md:items-end md:px-8 md:text-left">
        <span className="grid size-40 place-items-center rounded-2xl bg-accent/12 text-accent shadow-xl shadow-black/15 md:size-40">
          <Icon name={def.icon} size={64} />
        </span>
        <div className="min-w-0 md:flex-1">
          <h1 className="font-display text-[24px] leading-tight font-bold tracking-tight md:text-3xl">{def.label}</h1>
          <p className="mt-1 text-[13px] text-ink-3">
            {def.blurb} · {plural(tracks.length, 'song')}
            {tracks.length ? ` · ${formatDuration(duration)}` : ''}
          </p>
          <PlayShuffle ids={tracks.map((t) => t.id)} context={context} className="mt-4 md:max-w-sm" />
        </div>
      </section>
      {tracks.length === 0 ? (
        <p className="px-4 py-10 text-center text-[15px] text-ink-3 md:px-8">{empty[def.kind]}</p>
      ) : (
        <div className="pb-10">
          <TrackList tracks={tracks} context={context} />
        </div>
      )}
    </>
  )
}

const PERIODS: { value: Period; label: string }[] = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
  { value: 'all', label: 'All Time' },
]

export function StatsView() {
  useDocumentTitle('Listening Stats')
  const tracks = useLibrary((s) => s.tracks)
  const byId = useLibrary((s) => s.byId)
  const [period, setPeriod] = useState<Period>('month')
  const [counts, setCounts] = useState<Map<string, number> | null>(null)
  const [firstAt, setFirstAt] = useState<number | null>(null)

  useEffect(() => {
    let live = true
    const since = periodStart(period)
    if (since == null) {
      setCounts(allTimeCounts(tracks))
      void loadPlayCounts(0).then((r) => live && setFirstAt(r.firstAt))
    } else {
      setCounts(null)
      void loadPlayCounts(since).then((r) => {
        if (!live) return
        setCounts(r.counts)
        setFirstAt(r.firstAt)
      })
    }
    return () => {
      live = false
    }
  }, [period, tracks])

  const stats = useMemo(() => (counts ? computeStats(counts, byId) : null), [counts, byId])
  const topIds = useMemo(() => stats?.topSongs.map((s) => s.track.id) ?? [], [stats])
  // History only exists from when logging began, so say so when a short window predates it.
  const since = periodStart(period)
  const partial = since != null && (firstAt == null || firstAt > since)

  return (
    <>
      <PageHeader title="Listening Stats" back={{ label: 'Playlists', path: '/playlists' }} compact />
      <div className="px-4 pb-12 md:px-8">
        <div role="radiogroup" aria-label="Time period" className="mb-5 flex rounded-xl bg-surface-2 p-0.5 md:max-w-md">
          {PERIODS.map((p) => (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={period === p.value}
              onClick={() => setPeriod(p.value)}
              className={`flex-1 rounded-[10px] px-2 py-1.5 text-[14px] font-medium ${period === p.value ? 'bg-surface text-ink shadow-sm' : 'text-ink-2'}`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {!stats ? null : stats.plays === 0 ? (
          <EmptyState icon="chart" title="Nothing here yet">
            {period === 'all'
              ? 'Listen to some songs all the way through and your stats will show up here.'
              : 'No songs finished in this time. Plays are counted when a song plays to the end.'}
          </EmptyState>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-3 md:max-w-xl">
              <Tile label="Plays" value={String(stats.plays)} />
              <Tile label="Listening" value={formatDuration(stats.seconds)} />
              <Tile label="Songs" value={String(stats.songs)} />
            </div>
            {partial && (
              <p className="mt-3 text-[12.5px] text-ink-3">
                {firstAt
                  ? `Detailed history started ${new Date(firstAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}, so this may be incomplete.`
                  : 'Detailed history is just getting started. Check All Time for your full counts.'}
              </p>
            )}

            <h2 className="mt-7 mb-1 font-display text-[19px] font-bold tracking-tight">Top Songs</h2>
            <ol>
              {stats.topSongs.map(({ track, count }, i) => (
                <li key={track.id}>
                  <button
                    type="button"
                    onClick={() => playTracks(topIds, i, { context: { label: 'Top Songs', path: '/stats' } })}
                    className="flex h-16 w-full items-center gap-3 text-left hover:bg-surface-2/60"
                  >
                    <span className="w-5 shrink-0 text-center text-[14px] text-ink-3 tabular-nums">{i + 1}</span>
                    <Artwork artId={track.artId} className="size-11 shrink-0" />
                    <span className="min-w-0 flex-1 border-b border-line py-2">
                      <span className="block truncate text-[16px]">{track.title}</span>
                      <span className="block truncate text-[13px] text-ink-3">{track.artist || 'Unknown Artist'}</span>
                    </span>
                    <span className="shrink-0 text-[13px] text-ink-3 tabular-nums">{plural(count, 'play')}</span>
                  </button>
                </li>
              ))}
            </ol>

            <h2 className="mt-7 mb-1 font-display text-[19px] font-bold tracking-tight">Top Artists</h2>
            <ol>
              {stats.topArtists.map((a, i) => (
                <li key={a.name}>
                  <a
                    href={href(`/artists/${encodeURIComponent(primaryArtistId(a.name))}`)}
                    className="flex h-14 items-center gap-3 hover:bg-surface-2/60"
                  >
                    <span className="w-5 shrink-0 text-center text-[14px] text-ink-3 tabular-nums">{i + 1}</span>
                    <span className="flex min-w-0 flex-1 items-center justify-between gap-3 self-stretch border-b border-line">
                      <span className="truncate text-[16px]">{a.name}</span>
                      <span className="shrink-0 text-[13px] text-ink-3 tabular-nums">{plural(a.count, 'play')}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </>
  )
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-surface px-3 py-3 text-center">
      <p className="font-display text-[20px] leading-tight font-bold tabular-nums">{value}</p>
      <p className="mt-0.5 text-[12px] text-ink-3">{label}</p>
    </div>
  )
}
