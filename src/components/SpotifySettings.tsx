import { useEffect, useState } from 'react'
import {
  LIKED_ID,
  connectSpotify,
  disconnectSpotify,
  listSpotifyPlaylists,
  redirectUri,
  setClientId,
  setSelected,
  syncSpotify,
  useSpotify,
  type SpotifyPlaylistInfo,
} from '../lib/spotify'
import { plural } from '../lib/text'
import { confirmAction, promptText, showToast } from '../lib/ui'
import { useOnline } from '../lib/diagnostics'
import { Icon } from './Icon'
import { ActionRow, Row, Section } from './SettingsRows'

/** Settings → Spotify: connect once per device, tick playlists, synced weekly on open. */
export function SpotifySettings() {
  const ready = useSpotify((s) => s.ready)
  const clientId = useSpotify((s) => s.clientId)
  const connected = useSpotify((s) => s.connected)
  const selected = useSpotify((s) => s.selected)
  const lastSync = useSpotify((s) => s.lastSync)
  const syncing = useSpotify((s) => s.syncing)
  const error = useSpotify((s) => s.error)
  const online = useOnline()
  const [lists, setLists] = useState<SpotifyPlaylistInfo[] | null>(null)
  const [listError, setListError] = useState<string | null>(null)

  useEffect(() => {
    if (!connected || !online) return
    let cancelled = false
    setListError(null)
    listSpotifyPlaylists()
      .then((l) => !cancelled && setLists(l))
      .catch((e) => !cancelled && setListError(e instanceof Error ? e.message : String(e)))
    return () => {
      cancelled = true
    }
  }, [connected, online])

  if (!ready) return null

  const editClientId = async () => {
    const v = await promptText({ title: 'Spotify Client ID', placeholder: 'Paste the Client ID', initial: clientId, confirmLabel: 'Save' })
    if (v != null) await setClientId(v)
  }

  if (!clientId || !connected) {
    return (
      <Section
        title="Spotify"
        footer={
          !clientId ? (
            <>
              Keep imported playlists up to date with Spotify. One-time setup: create a free app at developer.spotify.com
              (your account needs Premium), add the redirect address above to it, then paste its Client ID here. Songs still
              need to be imported as files; this only updates the “Waiting for” lists.
            </>
          ) : (
            <>Connect once on each device. iPhone and Mac keep separate libraries.</>
          )
        }
      >
        <Row
          label="Redirect address"
          value={<span className="select-all text-[13px] break-all">{redirectUri()}</span>}
        />
        {clientId ? (
          <>
            <ActionRow label="Connect Spotify" disabled={!online} onClick={() => void connectSpotify()} />
            <ActionRow label="Change Client ID…" onClick={editClientId} />
          </>
        ) : (
          <ActionRow label="Enter Client ID…" onClick={editClientId} />
        )}
      </Section>
    )
  }

  const toggle = (id: string) => {
    void setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])
  }

  const options: SpotifyPlaylistInfo[] = [{ id: LIKED_ID, name: 'Liked Songs', total: null, readable: true }, ...(lists ?? [])]

  return (
    <Section
      title="Spotify"
      footer="Ticked playlists refresh once a week when you open PocketDeck. Songs you don’t have yet show under “Waiting for” in each playlist and fill in when you import them. Spotify only shares songs from playlists you made or collaborate on."
    >
      {options.map((p) => {
        const on = selected.includes(p.id)
        return (
          <button
            key={p.id}
            type="button"
            role="checkbox"
            aria-checked={on}
            disabled={!p.readable}
            onClick={() => toggle(p.id)}
            className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left text-[15px] hover:bg-surface-2 disabled:opacity-40"
          >
            <span
              className={`flex size-5 shrink-0 items-center justify-center rounded-md border ${
                on ? 'border-accent bg-accent text-white' : 'border-line'
              }`}
            >
              {on && <Icon name="check" size={14} />}
            </span>
            <span className="min-w-0 flex-1 truncate text-ink">{p.name}</span>
            <span className="shrink-0 text-[13px] text-ink-3">
              {!p.readable ? 'Not yours' : p.total != null ? plural(p.total, 'song') : ''}
            </span>
          </button>
        )
      })}
      {!lists && !listError && <Row label={<span className="text-ink-3">Loading playlists…</span>} />}
      {listError && <Row label="Couldn’t load playlists" value={listError} tone="warn" />}
      <Row label="Last synced" value={lastSync ? new Date(lastSync).toLocaleString() : 'Never'} />
      {error && <Row label="Last error" value={error} tone="warn" />}
      <ActionRow
        label={syncing ? 'Syncing…' : 'Sync Now'}
        disabled={syncing || !online || !selected.length}
        onClick={async () => {
          try {
            showToast(await syncSpotify(), 3500)
          } catch (e) {
            showToast(e instanceof Error ? e.message : 'Sync failed', 4000)
          }
        }}
      />
      <ActionRow
        label="Disconnect Spotify"
        destructive
        onClick={async () => {
          const ok = await confirmAction({
            title: 'Disconnect Spotify?',
            message: 'Synced playlists stay in your library but stop updating.',
            confirmLabel: 'Disconnect',
            destructive: true,
          })
          if (ok) await disconnectSpotify()
        }}
      />
    </Section>
  )
}
