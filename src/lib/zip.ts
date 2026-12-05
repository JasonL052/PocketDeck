/**
 * Minimal ZIP reader for playlist exports (Exportify "Export All" → spotify_playlists.zip).
 * Reads the central directory; supports stored (0) and deflated (8) entries, the latter via
 * DecompressionStream('deflate-raw') (Safari 16.4+). No ZIP64, no encryption. Never throws for
 * individual entries: unreadable ones are skipped.
 */

export interface ZipEntry {
  /** Path inside the archive, e.g. "chill_vibes.csv" or "folder/x.csv". */
  name: string
  data: Uint8Array
}

const EOCD_SIG = 0x06054b50
const CEN_SIG = 0x02014b50
const LOC_SIG = 0x04034b50

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function readZip(buf: ArrayBuffer): Promise<ZipEntry[]> {
  const bytes = new Uint8Array(buf)
  const view = new DataView(buf)

  // End of central directory: last 22 bytes + up to 64 KB comment.
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('Not a zip file')

  const count = view.getUint16(eocd + 10, true)
  let p = view.getUint32(eocd + 16, true)
  const utf8 = new TextDecoder('utf-8')
  const out: ZipEntry[] = []

  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (view.getUint32(p, true) !== CEN_SIG) break
    const flags = view.getUint16(p + 8, true)
    const method = view.getUint16(p + 10, true)
    const compSize = view.getUint32(p + 20, true)
    const nameLen = view.getUint16(p + 28, true)
    const extraLen = view.getUint16(p + 30, true)
    const commentLen = view.getUint16(p + 32, true)
    const localOff = view.getUint32(p + 42, true)
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen))
    p += 46 + nameLen + extraLen + commentLen

    if (name.endsWith('/') || flags & 0x1) continue // folder or encrypted
    if (localOff + 30 > bytes.length || view.getUint32(localOff, true) !== LOC_SIG) continue
    const start = localOff + 30 + view.getUint16(localOff + 26, true) + view.getUint16(localOff + 28, true)
    const raw = bytes.subarray(start, start + compSize)
    try {
      if (method === 0) out.push({ name, data: raw })
      else if (method === 8) out.push({ name, data: await inflateRaw(raw) })
    } catch (e) {
      console.warn('[zip] skipped', name, e)
    }
  }
  return out
}
