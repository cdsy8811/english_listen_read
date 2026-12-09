/**
 * 原生 TTS 降级档（完全离线、免费）。
 * 安卓：plus.android + android.speech.tts.TextToSpeech（OnInitListener 可用）；
 * iOS：plus.ios + AVSpeechSynthesizer（系统语音，随系统语言包）。
 * 主线已改用自建 Sherpa TTS（英文 US / UK、中文可配），本档只在三种情况使用：
 * 无网 / 云调用失败 / 中文音色未配置（SHERPA_TTS_VOICE_ZH 为空）。不进主线。
 */
import { logger } from '../utils/log.ts'
import type { SpeakOptions } from './tts.ts'

type TtsInstance = {
  setLanguage: (l: unknown) => number
  setSpeechRate: (s: number) => number
  speak: (text: string, mode: number, params: unknown) => number
  setOnUtteranceProgressListener: (l: unknown) => number
  shutdown: () => void
}

type IosUtterance = {
  plusSetAttribute: (key: string, value: unknown) => void
}

type IosSynth = {
  speakUtterance: (u: unknown) => void
  stopSpeakingAtBoundary: (boundary: number) => boolean
  plusSetAttribute: (key: string, value: unknown) => void
}

/** importClass 返回的是泛化的 PlusAndroidClassObject，按实际用到的类收敛类型。 */
function androidClass<T>(name: string): T {
  return plus.android.importClass(name) as unknown as T
}

/** 运行时判断 iOS：App 端一份 JS 同时跑安卓 / iOS，不能用编译期平台宏区分。 */
function isIos(): boolean {
  try {
    return String(uni.getSystemInfoSync().platform || '').toLowerCase() === 'ios'
  } catch (_) {
    return false
  }
}

let cached: TtsInstance | null = null
let cachedIos: IosSynth | null = null

export function nativeAvailable(): boolean {
  // #ifdef APP-PLUS
  return true
  // #endif
  // #ifndef APP-PLUS
  // 浏览器预览：用系统语音合成兜底，保证「点播放有声音」，便于校对界面与流程。
  return typeof window !== 'undefined' && 'speechSynthesis' in window
  // #endif
}

/** 浏览器预览朗读：Web Speech API，同样用 onend / onerror 回调驱动队列。 */
function browserSpeak(text: string, opts: SpeakOptions): Promise<void> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      resolve()
    }
    const utter = new SpeechSynthesisUtterance(text)
    utter.lang = opts.lang === 'zh' ? 'zh-CN' : (opts.accent === 'UK' ? 'en-GB' : 'en-US')
    utter.rate = Math.min(2, Math.max(0.5, opts.speed))
    utter.volume = Math.min(1, Math.max(0, opts.volume / 100))
    utter.onend = finish
    utter.onerror = finish
    timer = setTimeout(finish, Math.max(4000, text.length * 220))
    try {
      window.speechSynthesis.cancel()
      window.speechSynthesis.speak(utter)
    } catch (_) { finish() }
  })
}

/* ---------------- Android ---------------- */

function instance(): TtsInstance | null {
  // #ifdef APP-PLUS
  if (isIos()) return null
  if (cached) return cached
  try {
    const TTS = androidClass<new (activity: unknown, listener: unknown) => TtsInstance>(
      'android.speech.tts.TextToSpeech',
    )
    const Locale = androidClass<{ US: unknown }>('java.util.Locale')
    const activity = plus.android.runtimeMainActivity()
    const listener = plus.android.implements('android.speech.tts.TextToSpeech$OnInitListener', {
      onInit: (_status: number) => { /* 初始化完成后再 setLanguage */ },
    })
    const tts = new TTS(activity, listener)
    tts.setLanguage(Locale.US)
    cached = tts
    return tts
  } catch (e) {
    logger.warn('tts.native.init', { name: (e as Error).name })
    return null
  }
  // #endif
  // #ifndef APP-PLUS
  return null
  // #endif
}

/* ---------------- iOS ---------------- */

/** AVSpeechUtterance.rate 是 0–1，默认 0.5；把播放倍速映射到这个区间。 */
function iosRate(speed: number): number {
  return Math.min(1, Math.max(0.1, 0.5 * (Number.isFinite(speed) ? speed : 1)))
}

function iosSynth(): IosSynth | null {
  // #ifdef APP-PLUS
  if (cachedIos) return cachedIos
  try {
    const Synth = plus.ios.importClass('AVSpeechSynthesizer') as new () => IosSynth
    cachedIos = new Synth()
    return cachedIos
  } catch (e) {
    logger.warn('tts.ios.init', { name: (e as Error).name })
    return null
  }
  // #endif
  // #ifndef APP-PLUS
  return null
  // #endif
}

/**
 * iOS 朗读：AVSpeechSynthesizerDelegate 的 didFinish / didCancel 驱动队列。
 * 代理用 Objective-C 选择器名（带冒号）注册，这是 plus.ios.implements 的约定。
 */
function iosSpeak(text: string, opts: SpeakOptions): Promise<void> {
  return new Promise<void>((resolve) => {
    const synth = iosSynth()
    if (!synth) { resolve(); return }
    let done = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let delegate: unknown = null
    const finish = () => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      try { if (delegate) plus.ios.deleteObject(delegate) } catch (_) { /* ignore */ }
      resolve()
    }
    try {
      const Utterance = plus.ios.importClass('AVSpeechUtterance') as {
        speechUtteranceWithString: (t: string) => IosUtterance
      }
      const Voice = plus.ios.importClass('AVSpeechSynthesisVoice') as {
        voiceWithLanguage: (lang: string) => unknown
      }
      const utter = Utterance.speechUtteranceWithString(text)
      utter.plusSetAttribute('rate', iosRate(opts.speed))
      utter.plusSetAttribute('volume', Math.min(1, Math.max(0, opts.volume / 100)))
      const language = opts.lang === 'zh' ? 'zh-CN' : (opts.accent === 'UK' ? 'en-GB' : 'en-US')
      const voice = Voice.voiceWithLanguage(language)
      if (voice) utter.plusSetAttribute('voice', voice)
      delegate = plus.ios.implements('AVSpeechSynthesizerDelegate', {
        'speechSynthesizer:didFinishSpeechUtterance:': () => finish(),
        'speechSynthesizer:didCancelSpeechUtterance:': () => finish(),
      })
      synth.plusSetAttribute('delegate', delegate)
      synth.speakUtterance(utter)
      // 代理丢失时的兜底（不是串播计时，只是防止队列永久卡死）
      timer = setTimeout(finish, Math.max(4000, text.length * 220))
    } catch (e) {
      logger.warn('tts.ios.fail', { name: (e as Error).name })
      finish()
    }
  })
}

/**
 * 原生朗读：完成回调驱动队列，不用固定 sleep 串播。
 */
export async function nativeSpeak(text: string, opts: SpeakOptions): Promise<void> {
  // #ifdef APP-PLUS
  if (isIos()) { await iosSpeak(text, opts); return }
  const tts = instance()
  if (!tts) return
  const Locale = androidClass<{ CHINESE: unknown; US: unknown; UK: unknown }>('java.util.Locale')
  const HashMap = androidClass<new () => { put: (k: string, v: string) => void }>('java.util.HashMap')
  tts.setLanguage(opts.lang === 'zh' ? Locale.CHINESE : (opts.accent === 'UK' ? Locale.UK : Locale.US))
  tts.setSpeechRate(Math.min(2, Math.max(0.5, opts.speed)))
  await new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      resolve()
    }
    // 回调丢失时的兜底（不是串播计时，只是防止队列永久卡死）
    const timer = setTimeout(finish, Math.max(4000, text.length * 220))
    try {
      const listener = plus.android.implements('android.speech.tts.UtteranceProgressListener', {
        onStart: () => {},
        onDone: () => finish(),
        onError: () => finish(),
      })
      tts.setOnUtteranceProgressListener(listener)
    } catch (_) { /* 部分 ROM 不支持监听器，走兜底 */ }
    const params = new HashMap()
    params.put('utteranceId', 'elr-utterance')
    tts.speak(text, 0, params) // QUEUE_FLUSH
  })
  // #endif
  // #ifndef APP-PLUS
  await browserSpeak(text, opts)
  // #endif
}

/** 打断正在朗读的内容（用户点停止 / 切词时用），不销毁实例。 */
export function interruptNative(): void {
  // #ifdef APP-PLUS
  if (isIos()) {
    try { cachedIos?.stopSpeakingAtBoundary(0) } catch (_) { /* ignore */ }
    return
  }
  try { (cached as TtsInstance & { stop?: () => number } | null)?.stop?.() } catch (_) { /* ignore */ }
  // #endif
  // #ifndef APP-PLUS
  try { window.speechSynthesis?.cancel() } catch (_) { /* ignore */ }
  // #endif
}

export function releaseNative(): void {
  // #ifdef APP-PLUS
  if (isIos()) {
    try { cachedIos?.stopSpeakingAtBoundary(0) } catch (_) { /* ignore */ }
    try { if (cachedIos) plus.ios.deleteObject(cachedIos) } catch (_) { /* ignore */ }
    cachedIos = null
    return
  }
  try { cached?.shutdown() } catch (_) { /* ignore */ }
  cached = null
  // #endif
  // #ifndef APP-PLUS
  try { window.speechSynthesis?.cancel() } catch (_) { /* ignore */ }
  // #endif
}
