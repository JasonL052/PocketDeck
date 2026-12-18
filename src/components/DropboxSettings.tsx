import { useState } from 'react'
import { useOnline } from '../lib/diagnostics'
import {
  beginDropboxSignIn,
  checkDropbox,
  disconnectDropbox,
  finishDropboxSignIn,
  initDropbox,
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
  // Sign-in is two steps: open Dropbox and tap Allow, then paste the code it shows.
  const [signIn, setSignIn] = useState<{ url: string; code: string; busy: boolean } | null>(null)

  if (!ready) {
    // Never leave the section missing: if startup couldn't read settings, let the user retry.
    return (
      <Section title="Dropbox Folder">
        <ActionRow label="Load Dropbox Settings" onClick={() => void initDropbox()} />
      </Section>
    )
  }

  const startSignIn = async () => {
    try {
      setSignIn({ url: await beginDropboxSignIn(), code: '', busy: false })
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Couldn’t start Dropbox sign-in', 4000)
    }
  }
  const finishSignIn = async () => {
    if (!signIn) return
    setSignIn({ ...signIn, busy: true })
    try {
      await finishDropboxSignIn(signIn.code)
      setSignIn(null)
      showToast('Dropbox connected. Tap Check Now to import your folder.', 3500)
    } catch (e) {
      setSignIn((s) => s && { ...s, busy: false })
      showToast(e instanceof Error ? e.message : 'Dropbox sign-in failed', 4500)
    }
  }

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
            signIn
              ? 'Dropbox will show a short code after you tap Allow. Copy it, come back here and paste it in.'
              : 'Connect once on each device. iPhone and Mac keep separate libraries, and each one imports from the same folder.'
          ) : (
            <>
              Put music (and Exportify’s spotify_playlists.zip) in a Dropbox folder and import it on any device
              with one tap. One-time setup: create an app at dropbox.com/developers with “App folder” access and the
              files.content.read permission, then paste its App key here.
            </>
          )
        }
      >
        {appKey ? (
          <>
            {signIn ? (
              <>
                <a
                  href={signIn.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-11 items-center px-4 py-2.5 text-[15px] font-medium text-accent hover:bg-surface-2"
                >
                  1. Open Dropbox and tap Allow
                </a>
                <div className="flex min-h-11 items-center gap-3 px-4 py-2">
                  <span className="shrink-0 text-[15px]">2. Code</span>
                  <input
                    value={signIn.code}
                    onChange={(e) => setSignIn({ ...signIn, code: e.target.value })}
                    placeholder="Paste the code here"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    className="min-w-0 flex-1 bg-transparent text-right text-[16px] outline-none placeholder:text-ink-3"
                  />
                </div>
                <ActionRow
                  label={signIn.busy ? 'Connecting…' : 'Finish Connecting'}
                  disabled={signIn.busy || !signIn.code.trim() || !online}
                  onClick={() => void finishSignIn()}
                />
                <ActionRow label="Cancel" onClick={() => setSignIn(null)} />
              </>
            ) : (
              <ActionRow label="Connect Dropbox" disabled={!online} onClick={() => void startSignIn()} />
            )}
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
