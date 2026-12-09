/**
 * 自建 Sherpa 朗读音频本地缓存（只服务「语音服务测试」页）。
 *
 * 与 `services/tts-cache.ts`（讯飞、media_cache、300 MB、永不过期）分开：
 *   - 24 小时短时缓存（用户要求），过期即删；
 *   - 总量 ≤ 100 MB，超过按最久未用淘汰到 80%；
 *   - 索引放 uni Storage（`elr.sherpa.cache.v1`），音频放 `_doc/sherpa/`。
 * 这样测试页的临时音频不会污染词库朗读缓存，也方便一键清空。
 */
import { textHash } from '../utils/audio-file.ts'
import { probeFile, removeFile, writeBytes } from '../utils/plus-io.ts'
import { errText, kb, logger } from '../utils/log.ts'

export const SHERPA_CACHE_LIMIT_BYTES = 100 * 1024 * 1024
export const SHERPA_CACHE_TTL_MS = 24 * 60 * 60 * 1000
export const SHERPA_CACHE_RATIO = 0.8
const STORAGE_KEY = 'elr.sherpa.cache.v1'

export interface SherpaCacheEntry {
  hash: string
  path: string
  bytes: number
  at: number
  format: 'mp3' | 'wav'
}

/** 与 tts-cache 的 normText 同口径：只折空白与 Unicode 形式，标点保留。 */
function norm(text: string): string {
  return String(text ?? '')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC')
}

export function sherpaCacheKey(text: string, voice: string, speed: number, format: string): string {
  return textHash(`sherpa|${voice}|${speed}|${format}|${norm(text)}`)
}

function readIndex(): SherpaCacheEntry[] {
  try {
    const raw = uni.getStorageSync(STORAGE_KEY) as unknown
    return Array.isArray(raw) ? (raw as SherpaCacheEntry[]).filter((e) => e && e.hash && e.path) : []
  } catch (_) {
    return []
  }
}

function writeIndex(list: SherpaCacheEntry[]): void {
  try { uni.setStorageSync(STORAGE_KEY, list) } catch (e) { logger.warn('sherpa.cache.index', { msg: errText(e) }) }
}

/**
 * 纯函数：算出该删的条目。
 * 1) 超过 TTL 的旧条目一律删；
 * 2) 剩余总量仍超上限时，按 at 升序（最久未用）删到 limit * ratio 以下。
 */
export function pickSherpaPrune(
  entries: SherpaCacheEntry[],
  now: number,
  limit = SHERPA_CACHE_LIMIT_BYTES,
  ttl = SHERPA_CACHE_TTL_MS,
  targetRatio = SHERPA_CACHE_RATIO,
): { keep: SherpaCacheEntry[]; drop: SherpaCacheEntry[] } {
  const fresh: SherpaCacheEntry[] = []
  const drop: SherpaCacheEntry[] = []
  for (const e of entries) {
    if (!e || !e.hash) continue
    if (now - (Number(e.at) || 0) > ttl) drop.push(e)
    else fresh.push(e)
  }
  let total = fresh.reduce((n, e) => n + Math.max(0, Number(e.bytes) || 0), 0)
  if (limit > 0 && total > limit) {
    const target = Math.floor(limit * targetRatio)
    for (const e of [...fresh].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0))) {
      if (total <= target) break
      if (!drop.includes(e)) drop.push(e)
      total -= Math.max(0, Number(e.bytes) || 0)
    }
  }
  const dropSet = new Set(drop)
  return { keep: fresh.filter((e) => !dropSet.has(e)), drop }
}

async function prune(entries: SherpaCacheEntry[]): Promise<SherpaCacheEntry[]> {
  const { keep, drop } = pickSherpaPrune(entries, Date.now())
  for (const e of drop) {
    await removeFile(e.path).catch(() => { /* 文件已不在也要删索引 */ })
  }
  if (drop.length) logger.info('sherpa.cache.prune', { removed: drop.length, kept: keep.length })
  return keep
}

export interface SherpaLookup {
  path: string
  bytes: number
}

/** 命中且文件仍在才返回；死条目自愈删除。 */
export async function lookupSherpaAudio(text: string, voice: string, speed: number, format: 'mp3' | 'wav'): Promise<SherpaLookup | null> {
  const hash = sherpaCacheKey(text, voice, speed, format)
  const list = readIndex()
  const hit = list.find((e) => e.hash === hash)
  if (!hit) return null
  if (Date.now() - (Number(hit.at) || 0) > SHERPA_CACHE_TTL_MS) {
    await removeFile(hit.path).catch(() => { /* ignore */ })
    writeIndex(list.filter((e) => e.hash !== hash))
    return null
  }
  const file = await probeFile(hit.path).catch(() => ({ exists: false, bytes: 0 }))
  if (!file.exists || file.bytes <= 0) {
    writeIndex(list.filter((e) => e.hash !== hash))
    return null
  }
  // 命中回写 at，让 LRU 反映真实使用时间
  writeIndex(list.map((e) => (e.hash === hash ? { ...e, at: Date.now(), bytes: file.bytes } : e)))
  logger.debug('sherpa.cache.hit', { hash, kb: kb(file.bytes) })
  return { path: hit.path, bytes: file.bytes }
}

/** 写入音频 + 索引；失败只影响缓存，不影响本次播放。 */
export async function storeSherpaAudio(
  text: string, voice: string, speed: number, format: 'mp3' | 'wav', bytes: Uint8Array,
): Promise<string> {
  const hash = sherpaCacheKey(text, voice, speed, format)
  const name = `${hash}.${format}`
  let path = await writeBytes(name, bytes, 'sherpa')
  // #ifdef APP-PLUS
  // 与 tts-cache 同口径：返回 `_doc/...` 相对路径，播放时再由 absolutePath 转绝对路径。
  // 不用 entry.toLocalURL() 的 file:// 形式，部分 ROM 的 MediaPlayer 会直接 MediaError。
  path = `_doc/sherpa/${name}`
  // #endif
  const kept = await prune(readIndex().filter((e) => e.hash !== hash))
  kept.push({ hash, path, bytes: bytes.length, at: Date.now(), format })
  writeIndex(kept)
  logger.debug('sherpa.cache.store', { hash, format, kb: kb(bytes.length) })
  return path
}

export async function sherpaCacheStats(): Promise<{ count: number; bytes: number; limit: number }> {
  const list = readIndex()
  const now = Date.now()
  return {
    count: list.filter((e) => now - (Number(e.at) || 0) <= SHERPA_CACHE_TTL_MS).length,
    bytes: list.reduce((n, e) => n + Math.max(0, Number(e.bytes) || 0), 0),
    limit: SHERPA_CACHE_LIMIT_BYTES,
  }
}

/** 清空：文件与索引一起删。返回删除条数。 */
export async function clearSherpaCache(): Promise<number> {
  const list = readIndex()
  for (const e of list) await removeFile(e.path).catch(() => { /* ignore */ })
  writeIndex([])
  logger.info('sherpa.cache.clear', { rows: list.length })
  return list.length
}
