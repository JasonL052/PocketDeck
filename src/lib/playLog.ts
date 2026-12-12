/**
 * Play history for Listening Stats. Each finished play is appended to a per-month list in `kv`
 * (key `plays.YYYY-MM`, entries `[trackId, timestamp]`), so no IndexedDB schema change and each
 * write stays small. History starts when this shipped; all-time stats use Track.playCount, which
 * also covers earlier plays. A "play" is a song played to the end.
 */
import { kvGet, kvSet } from './db'

type Entry = [trackId: string, at: number]

const monthKey = (ts: number) => `plays.${new Date(ts).toISOString().slice(0, 7)}`
const FIRST_KEY = 'plays.firstAt'

let chain: Promise<unknown> = Promise.resolve()

/** Record one finished play (serialised, so quick successive songs never clobber each other). */
export function logPlay(trackId: string, at = Date.now()): Promise<unknown> {
  chain = chain
    .then(async () => {
      const key = monthKey(at)
      const list = (await kvGet<Entry[]>(key)) ?? []
      list.push([trackId, at])
      await kvSet(key, list)
      if ((await kvGet<number>(FIRST_KEY)) == null) await kvSet(FIRST_KEY, at)
    })
    .catch((e) => console.warn('[playLog]', e))
  return chain
}

/** Plays per track since `since` (ms), plus when history began. */
export async function loadPlayCounts(since: number, now = Date.now()): Promise<{ counts: Map<string, number>; firstAt: number | null }> {
  await chain
  const counts = new Map<string, number>()
  const d = new Date(since)
  let y = d.getUTCFullYear()
  let m = d.getUTCMonth()
  const end = new Date(now)
  while (y < end.getUTCFullYear() || (y === end.getUTCFullYear() && m <= end.getUTCMonth())) {
    const key = `plays.${y}-${String(m + 1).padStart(2, '0')}`
    for (const [id, at] of (await kvGet<Entry[]>(key).catch(() => undefined)) ?? []) {
      if (at >= since) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    if (++m > 11) {
      m = 0
      y++
    }
  }
  return { counts, firstAt: (await kvGet<number>(FIRST_KEY)) ?? null }
}
