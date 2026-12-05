import { useOnline } from '../lib/diagnostics'
import {
  checkDropbox,
  connectDropbox,
  disconnectDropbox,
  redirectUri,
  setAppKey,
  useDropbox,
} from '../lib/dropbox'
import { confirmAction, promptText, showToast } from '../lib/ui'
import { ActionRow, Row, Section } from './SettingsRows'

/** Settings → Dropbox: connect once per device; new files in the folder import automatically. */
export function DropboxSettings() {
  const ready = useDropbox((s) => s.ready)
  const appKey = useDropbox((s) => s.appKey)
  const connected = useDropbox((s) => s.connected)
  const checking = useDropbox((s) => s.checking)
  const progress = useDropbox((s) => s.progress)
  const lastCheck = useDropbox((s) => s.lastCheck)
  const lastResult = useDropbox((s) => s.lastResult)
  const error = useDropbox((s) => s.error)
  const online = useOnline()

  if (!ready) return null

  const editKey = async () => {
    const v = await promptText({ title: 'Dropbox App Key', placeholder: 'Paste the App key', initial: appKey, confirmLabel: 'Save' })
    if (v != null) await setAppKey(v)
  }

  if (!connected) {
    return (
      <Section
        title="Dropbox Folder"
        footer={
          appKey ? (
            'Connect once on each device. iPhone and Mac keep separate libraries, and each one imports from the same folder.'
          ) : (
            <>
              Put music (and Exportify’s spotify_playlists.zip) in a Dropbox folder and import it on any device
              with one tap. One-time setup: create an app at dropbox.com/developers with “App folder” access and the
              files.content.read permission, add the redirect address above, then paste its App key here.
            </>
          )
        }
      >
        <Row label="Redirect address" value={<span className="select-all text-[13px] break-all">{redirectUri()}</span>} />
        {appKey ? (
          <>
            <ActionRow label="Connect Dropbox" disabled={!online} onClick={() => void connectDropbox()} />
            <ActionRow label="Change App Key…" onClick={editKey} />
          </>
        ) : (
          <ActionRow label="Enter App Key…" onClick={editKey} />
        )}
      </Section>
    )
  }

  return (
    <Section
      title="Dropbox Folder"
      footer="Tap Check Now to import new songs and playlist exports from your Dropbox app folder. Songs already on this device are skipped. PocketDeck never changes or deletes anything in Dropbox."
    >
      <Row
        label="Status"
        value={
          checking
            ? progress && progress.done < progress.total
              ? `Downloading ${progress.done + 1} of ${progress.total}…`
              : progress
                ? 'Finishing import…'
                : 'Checking…'
            : (lastResult ?? 'Connected')
        }
        tone={error ? 'warn' : 'ok'}
      />
      <Row label="Last checked" value={lastCheck ? new Date(lastCheck).toLocaleString() : 'Never'} />
      {error && <Row label="Last error" value={<span className="text-[13px] break-all">{error}</span>} tone="warn" />}
      <ActionRow
        label={checking ? 'Checking…' : 'Check Now'}
        disabled={checking || !online}
        onClick={async () => {
          try {
            showToast(`Dropbox: ${await checkDropbox()}`, 3500)
          } catch (e) {
            showToast(e instanceof Error ? e.message : 'Check failed', 4000)
          }
        }}
      />
      <ActionRow
        label="Disconnect Dropbox"
        destructive
        onClick={async () => {
          const ok = await confirmAction({
            title: 'Disconnect Dropbox?',
            message: 'Songs already imported stay in your library. New files stop importing on this device.',
            confirmLabel: 'Disconnect',
            destructive: true,
          })
          if (ok) await disconnectDropbox()
        }}
      />
    </Section>
  )
}
