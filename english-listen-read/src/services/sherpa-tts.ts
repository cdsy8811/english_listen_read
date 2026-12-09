/**
 * TTS 业务层：长文本按句切分 → 逐段合成 → 顺序播放，并预取下一段。
 *
 * 说明（uni-app 的现实约束）：`uni.createInnerAudioContext()` 只能播放文件 / URL，
 * 没有「边下载边解码」的内存播放接口。所以这里的「流式播放」= 拿到第一段字节立刻落盘
 * 并开始播放，同时并行合成下一段；整段文本不会等全部合成完才出声。
 *
 * 本地缓存：`services/sherpa-cache.ts`（24h / 100MB，与主朗读 `media_cache` 隔离）。
 * 服务端缓存：同一文本重复请求时响应头 X-Cache: hit，页面会显示。
 */
import { fetchHealth, fetchVoices, requestTts, SHERPA_TTS_MAX_CHARS } from '../api/sherpa.ts'
import { absolutePath, writeBytes } from '../utils/plus-io.ts'
import { errText, kb, logger } from '../utils/log.ts'
import { lookupSherpaAudio, sherpaCacheKey, storeSherpaAudio } from './sherpa-cache.ts'
import { sherpaBase, sherpaReady } from '../api/runtime-config.ts'
import type { SherpaAudioMeta, SherpaHealth, SherpaVoice } from '../api/sherpa.ts'

export interface SpeakSherpaOptions {
  voice: string
  speed: number
  format?: 'mp3' | 'wav'
  /** 0–100，只作用于播放侧，不进缓存键 */
  volume?: number
  /** 只合成不播放（缓存命中测试用） */
  play?: boolean
  /** 默认 true；做「服务端 X-Cache」对比时传 false */
  useLocalCache?: boolean
  /** 401 自测时传一个错误 token */
  token?: string
  /** 单段字符上限：越小首段出声越快，默认 280 */
  maxChars?: number
}

export interface SherpaSegmentInfo {
  index: number
  chars: number
  bytes: number
  /** 服务端 X-Cache */
  cache: 'hit' | 'miss' | 'unknown'
  /** 是否命中本地缓存 */
  localHit: boolean
  duration?: number
  rtf?: number
  elapsedMs: number
}

export interface SherpaSpeakResult {
  segments: SherpaSegmentInfo[]
  totalBytes: number
  elapsedMs: number
}

/**
 * 长文本切分：先按句末标点切，再按 maxChars 打包；超长单句按空格继续切。
 * 纯函数，离线可测。
 */
export function splitForTts(text: string, maxChars = 280): string[] {
  const max = Math.max(20, Math.floor(maxChars))
  const normalized = String(text ?? '')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return []
  if (normalized.length <= max) return [normalized]

  const pieces = normalized.match(/[^.!?;。！？；]+[.!?;。！？；]*/g) ?? [normalized]
  const out: string[] = []
  let buf = ''
  const push = () => { if (buf.trim()) out.push(buf.trim()); buf = '' }
  for (const raw of pieces) {
    const piece = raw.trim()
    if (!piece) continue
    if (piece.length > max) {
      push()
      for (const sub of hardSplit(piece, max)) out.push(sub)
      continue
    }
    if (!buf) { buf = piece; continue }
    if (buf.length + 1 + piece.length <= max) buf = `${buf} ${piece}`
    else { push(); buf = piece }
  }
  push()
  return out.length ? out : [normalized.slice(0, max)]
}

/** 单句仍超长时按空格切，单词本身超长就硬切。 */
function hardSplit(s: string, max: number): string[] {
  const words = s.split(' ')
  const out: string[] = []
  let buf = ''
  for (const w of words) {
    if (w.length > max) {
      if (buf) { out.push(buf); buf = '' }
      for (let i = 0; i < w.length; i += max) out.push(w.slice(i, i + max))
      continue
    }
    if (!buf) { buf = w; continue }
    if (buf.length + 1 + w.length <= max) buf = `${buf} ${w}`
    else { out.push(buf); buf = w }
  }
  if (buf) out.push(buf)
  return out
}

/* ---------------- 播放 ---------------- */

type AudioCtx = ReturnType<typeof uni.createInnerAudioContext>
let current: AudioCtx | null = null
/** 每次 speak / stop 递增；旧循环发现 token 变了就停止后续段落。 */
let playToken = 0

export function stopSherpaPlayback(): void {
  playToken++
  const ctx = current
  current = null
  if (!ctx) return
  try { ctx.stop(); ctx.destroy() } catch (_) { /* ignore */ }
  logger.debug('sherpa.play.stop', {})
}

function playFile(path: string, volume: number): Promise<void> {
  return new Promise((resolve) => {
    let ctx: AudioCtx
    try {
      ctx = uni.createInnerAudioContext()
    } catch (e) {
      logger.warn('sherpa.play.create.fail', { msg: errText(e) })
      resolve()
      return
    }
    current = ctx
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      if (current === ctx) current = null
      try { ctx.destroy() } catch (_) { /* ignore */ }
      resolve()
    }
    ctx.onEnded(finish)
    ctx.onError((e) => { logger.warn('sherpa.play.error', { msg: errText(e) }); finish() })
    ctx.src = absolutePath(path)
    ctx.volume = Math.min(1, Math.max(0, (volume ?? 100) / 100))
    try { ctx.play() } catch (_) { finish() }
  })
}

/* ---------------- 合成 + 播放 ---------------- */

interface Prepared {
  path: string
  info: SherpaSegmentInfo
}

export async function speakSherpa(text: string, opts: SpeakSherpaOptions): Promise<SherpaSpeakResult> {
  const trim = String(text ?? '').trim()
  if (!trim) throw new Error('请先输入要朗读的英文')
  if (trim.length > SHERPA_TTS_MAX_CHARS) {
    throw new Error(`文本过长（${trim.length} 字符，上限 ${SHERPA_TTS_MAX_CHARS}）`)
  }
  const format = opts.format === 'wav' ? 'wav' : 'mp3'
  const voice = opts.voice || 'lessac'
  const speed = Math.min(2, Math.max(0.5, Number(opts.speed) || 1))
  const parts = splitForTts(trim, opts.maxChars ?? 280)
  const token = ++playToken
  const t0 = Date.now()

  const prepare = async (i: number): Promise<Prepared> => {
    const part = parts[i]
    if (opts.useLocalCache !== false) {
      const hit = await lookupSherpaAudio(part, voice, speed, format)
      if (hit) {
        logger.debug('sherpa.tts.local.hit', { index: i, kb: kb(hit.bytes) })
        return {
          path: hit.path,
          info: { index: i, chars: part.length, bytes: hit.bytes, cache: 'unknown', localHit: true, elapsedMs: 0 },
        }
      }
    }
    const audio = await requestTts({ text: part, voice, speed, format, token: opts.token })
    let path = ''
    try {
      path = await storeSherpaAudio(part, voice, speed, format, audio.bytes)
    } catch (e) {
      // 缓存写失败不影响本次播放：直接写到临时文件
      logger.warn('sherpa.tts.cache.write.fail', { msg: errText(e) })
      const tmp = `tmp-${sherpaCacheKey(part, voice, speed, format)}-${Date.now()}.${format}`
      path = await writeBytes(tmp, audio.bytes, 'sherpa')
      // #ifdef APP-PLUS
      path = `_doc/sherpa/${tmp}`
      // #endif
    }
    return {
      path,
      info: {
        index: i,
        chars: part.length,
        bytes: audio.bytes.length,
        cache: audio.meta.cache,
        localHit: false,
        duration: audio.meta.duration,
        rtf: audio.meta.rtf,
        elapsedMs: audio.elapsedMs,
      },
    }
  }

  const infos: SherpaSegmentInfo[] = []
  let next: Promise<Prepared> | null = prepare(0)
  for (let i = 0; i < parts.length; i++) {
    const cur = await (next as Promise<Prepared>)
    // 先发起下一段合成，再播当前段：长文本首段等待 ≈ 一句的时间
    next = i + 1 < parts.length ? prepare(i + 1) : null
    if (next) next.catch(() => { /* 等真正 await 时再抛，避免未处理拒绝 */ })
    infos.push(cur.info)
    logger.debug('sherpa.tts.seg', {
      index: i, total: parts.length, chars: cur.info.chars, kb: kb(cur.info.bytes),
      serverCache: cur.info.cache, localHit: cur.info.localHit,
    })
    if (token !== playToken) break
    if (opts.play !== false) await playFile(cur.path, opts.volume ?? 100)
    if (token !== playToken) break
  }
  const result: SherpaSpeakResult = {
    segments: infos,
    totalBytes: infos.reduce((n, x) => n + x.bytes, 0),
    elapsedMs: Date.now() - t0,
  }
  logger.info('sherpa.tts.done', {
    segments: infos.length, kb: kb(result.totalBytes), ms: result.elapsedMs, voice, speed,
  })
  return result
}

/** 页面直接展示用的元信息（不涉及密钥）。 */
export type { SherpaAudioMeta }

/** 可用性探测：/health + /voices。音色列表由服务端下发，页面不硬编码。 */
export async function probeSherpa(token?: string): Promise<{ health: SherpaHealth; voices: SherpaVoice[] }> {
  const health = await fetchHealth(token)
  const voices = await fetchVoices(token)
  logger.info('sherpa.probe.ok', { voices: voices.length, engines: (health.tts || []).join(',') })
  return { health, voices }
}

/** 页面展示用的目标信息（不含 Token 值）。 */
export function sherpaTarget(): { ready: boolean; base: string } {
  return { ready: sherpaReady(), base: sherpaBase() }
}
