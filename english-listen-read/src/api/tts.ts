/**
 * TTS 能力：自建 Sherpa 服务（2026-12-09 起取代讯飞超拟人）。
 *
 * - 英文按设置里的口音选择音色（US / UK 各一个，id 见 .env.local 的 SHERPA_TTS_VOICE_*）；
 * - 中文音色未配置时返回空路径，由 player 退回系统原生 TTS，而不是用英文音色读中文；
 * - 本地缓存仍走 `media_cache`（永不过期 / 300 MB LRU），发音人写成 `sherpa:<id>`，
 *   与历史讯飞条目天然隔离，不会串音；
 * - 云端失败 / 无网 / H5 静态构建一律返回空路径，交给原生 / 浏览器 TTS。
 *
 * 页面只通过 services/index.ts 调用，不直接依赖这里的地址、Token 或音色。
 */
import { requestTts, SHERPA_TTS_MAX_CHARS } from './sherpa.ts'
import { sherpaReady, sherpaVoices } from './runtime-config.ts'
import { cacheKey, lookupAudio, storeAudio, type CacheMeta } from '../services/tts-cache.ts'
import { CloudError, logger } from '../utils/log.ts'
import { dedupe } from '../utils/retry.ts'
import { nativeAvailable, nativeSpeak, interruptNative } from './native-tts.ts'

export interface SpeakOptions {
  lang: 'zh' | 'en'
  speed: number
  volume: number
  /** 英文口音：仅在没带 voice 时作为回退（词典 US / UK 芯片、原生降级） */
  accent?: 'US' | 'UK'
  /** 服务端 /voices 里的音色 id；设置页选择后由调用方传入 */
  voice?: string
}

export interface VoiceMap {
  zh: string
  us: string
  uk: string
}

/** 纯函数：用户选中的音色优先；未选时按语种 + 口音回退到配置默认值。 */
export function pickVoice(
  lang: 'zh' | 'en', accent: 'US' | 'UK' | undefined, voices: VoiceMap, preferred?: string,
): string {
  const p = String(preferred || '').trim()
  if (p) return p
  if (lang === 'zh') return voices.zh
  return accent === 'UK' ? voices.uk : voices.us
}

/** 服务端 speed 是 0.5–2.0 的倍率，保留两位小数作为缓存键的一部分。 */
export function ttsSpeed(multiplier: number): number {
  const clamped = Math.min(2, Math.max(0.5, Number(multiplier) || 1))
  return Math.round(clamped * 100) / 100
}

/** 设置页展示用：当前语种 / 口音实际会用的音色 id（空串 = 系统 TTS）。 */
export function activeVoiceId(lang: 'zh' | 'en', accent?: 'US' | 'UK'): string {
  return pickVoice(lang, accent, sherpaVoices())
}

/** 中文音色缺失只提示一次，避免逐词刷日志。 */
let zhVoiceWarned = false

/**
 * 能力层 speak：文本 → 本地音频路径。
 * 空路径表示「已决定退回原生 TTS」，不是错误（player 会继续用系统语音播放）。
 */
export async function synthesize(text: string, opts: SpeakOptions): Promise<string> {
  if (!text.trim()) return ''
  const voice = pickVoice(opts.lang, opts.accent, sherpaVoices(), opts.voice)
  if (!voice) {
    if (opts.lang === 'zh' && !zhVoiceWarned) {
      zhVoiceWarned = true
      logger.warn('tts.voice.zh.missing', { msg: 'SHERPA_TTS_VOICE_ZH 未配置，中文改用系统 TTS' })
    }
    return ''
  }
  if (!sherpaReady()) return ''
  if (text.length > SHERPA_TTS_MAX_CHARS) {
    logger.warn('tts.text.too.long', { chars: text.length, max: SHERPA_TTS_MAX_CHARS })
    return ''
  }

  const speed = ttsSpeed(opts.speed)
  // media_cache.speed 是 INTEGER：用「百分之几」存，避免 0.85 这类浮点在索引里出现两种表示
  const meta: CacheMeta = { text, lang: opts.lang, vcn: `sherpa:${voice}`, speed: Math.round(speed * 100) }
  const t0 = Date.now()
  const cached = await lookupAudio(meta)
  if (cached) return cached

  try {
    // 同一段文本 / 音色 / 语速并发只合成一次（音量不进键，播放侧施加）
    const audio = await dedupe(cacheKey(meta), () =>
      requestTts({ text, voice, speed, format: 'mp3' }))
    const path = await storeAudio(meta, audio.bytes)
    logger.debug('tts.ok', {
      lang: opts.lang, voice, chars: text.length, kb: Math.round(audio.bytes.length / 1024),
      serverCache: audio.meta.cache, ms: Date.now() - t0,
    })
    return path
  } catch (e) {
    logger.warn('tts.fallback', {
      lang: opts.lang, voice, code: (e as CloudError).code, ms: Date.now() - t0,
    })
    if (nativeAvailable()) return '' // 空路径 = 交给原生 TTS 播放
    throw new CloudError('朗读服务暂不可用，请检查网络后重试', 0, undefined, true)
  }
}

/** 直接播放一段文本（原生降级时使用）。 */
export async function speakNative(text: string, opts: SpeakOptions): Promise<void> {
  await nativeSpeak(text, opts)
}

/** 打断正在朗读的原生 / 浏览器语音（停止播放、切词时调用）。 */
export function stopNative(): void {
  interruptNative()
}
