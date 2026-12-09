/**
 * 自建 Sherpa 语音服务传输层（TTS / ASR）。
 *
 * 契约（用户提供，勿自行发明参数）：
 *   GET  /health        可用性探测
 *   GET  /voices        音色列表（id 即 /tts 的 voice 参数，前端不硬编码）
 *   POST /tts           JSON → 音频二进制，响应头 X-Duration / X-Sample-Rate / X-RTF / X-Cache
 *   POST /asr           multipart/form-data，字段名固定 file
 *   WS   /asr/ws?token= 16k 单声道 PCM16 小端，100ms = 3200 字节一帧
 *
 * 只在本文件拼 Base URL / Token；日志走 logger + safeUrl，绝不打印 Authorization、
 * 完整 WS 地址（含 token）、合成文本或音频 base64。
 */
import { CloudError, errText, kb, logger, safeUrl } from '../utils/log.ts'
import { withRetry } from '../utils/retry.ts'
import { utf8Decode, utf8Encode } from '../utils/crypto.ts'
import { nativeFilePath } from '../utils/plus-io.ts'
import { sherpaBase, sherpaToken } from './runtime-config.ts'

export type SherpaKind = 'tts' | 'asr' | 'meta'

export interface SherpaHealth {
  status: string
  tts: string[]
  asr: boolean
  streaming_asr: boolean
  auth_required: boolean
}

export interface SherpaVoice {
  id: string
  name: string
  engine: string
  lang: string
  gender: string
  sample_rate: number
}

export interface SherpaAudioMeta {
  contentType: string
  /** 响应头 X-Duration：音频秒数 */
  duration?: number
  /** 响应头 X-Sample-Rate */
  sampleRate?: number
  /** 响应头 X-RTF：耗时倍率 */
  rtf?: number
  /** 响应头 X-Cache：hit = 服务端缓存命中 */
  cache: 'hit' | 'miss' | 'unknown'
}

export interface SherpaTtsAudio {
  bytes: Uint8Array
  meta: SherpaAudioMeta
  /** 客户端实测耗时（含排队 / 网络 / 写盘前） */
  elapsedMs: number
}

export interface SherpaAsrText {
  text: string
  duration: number
  elapsed: number
  rtf: number
  language: string
}

export interface SherpaStreamFrame {
  final?: boolean
  text?: string
  endpoint?: boolean
}

/* ---------------- URL / 错误 ---------------- */

/** H5 开发预览走同源代理（Token 不进浏览器）；App 端直连自建服务。 */
function requestPath(path: string): string {
  // #ifndef APP-PLUS
  if (import.meta.env.DEV) return `/__dev/sherpa${path}`
  // #endif
  return `${sherpaBase()}${path}`
}

/** WS 只允许把 token 放 query（协议限制）；日志里由 safeUrl 去掉整个查询串。 */
export function sherpaStreamUrl(token?: string): string {
  const t = token ?? sherpaToken()
  const base = sherpaBase().replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
  return `${base}/asr/ws?token=${encodeURIComponent(t)}`
}

/**
 * HTTP 状态码 → 用户能看懂的提示。纯函数，离线可测。
 * 400/413 = 文本过长 / 音频过长；401 = 鉴权失败；503 = 服务未就绪。
 */
export function sherpaHttpMessage(status: number, kind: SherpaKind): string {
  if (status === 401 || status === 403) return '语音服务鉴权失败'
  if (status === 400) return kind === 'asr' ? '音频格式不支持或参数错误' : '文本过长（上限 2000 字符）'
  if (status === 413) return kind === 'asr' ? '音频过长（单文件 ≤ 25 MB）' : '文本过长（上限 2000 字符）'
  if (status === 404) return '语音服务接口不存在，请检查 Base URL'
  if (status === 429) return '请求过于频繁，请稍后重试'
  if (status === 502 || status === 503 || status === 504) return '语音服务未就绪，请稍后重试'
  return `语音服务请求失败（HTTP ${status}）`
}

function httpError(status: number, kind: SherpaKind): CloudError {
  // code 即 HTTP 状态码：withRetry 据此判断 429/5xx 可重试、401/400 不重试
  return new CloudError(sherpaHttpMessage(status, kind), status)
}

function networkError(): CloudError {
  return new CloudError('网络连接失败，请检查网络后重试', 0, undefined, true)
}

/* ---------------- HTTP 基础 ---------------- */

interface RawRequest {
  path: string
  method?: 'GET' | 'POST'
  body?: unknown
  timeout?: number
  /** 401 分支自测时用错误的 token；正常请求不传 */
  token?: string
}

interface RawResponse {
  status: number
  bytes: Uint8Array
  header: Record<string, string>
  ms: number
}

function normalizeHeader(h: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!h || typeof h !== 'object') return out
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    out[k.toLowerCase()] = String(v ?? '')
  }
  return out
}

function toBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (typeof data === 'string') return utf8Encode(data)
  if (data && typeof data === 'object') return utf8Encode(JSON.stringify(data))
  return new Uint8Array(0)
}

function authHeader(token?: string): Record<string, string> {
  const t = token ?? sherpaToken()
  return t ? { Authorization: `Bearer ${t}` } : {}
}

function requestOnce(o: RawRequest): Promise<RawResponse> {
  const url = requestPath(o.path)
  const method = o.method ?? 'GET'
  const timeout = o.timeout ?? 15000
  const headers = authHeader(o.token)
  const t0 = Date.now()
  return new Promise((resolve, reject) => {
    // #ifdef APP-PLUS
    uni.request({
      url,
      method,
      header: headers,
      timeout,
      // 统一按二进制收：TTS 是音频，JSON 接口在下面用 utf8Decode 解
      responseType: 'arraybuffer',
      data: o.body as never,
      success: (res) => {
        resolve({
          status: res.statusCode,
          bytes: toBytes(res.data),
          header: normalizeHeader(res.header),
          ms: Date.now() - t0,
        })
      },
      fail: (e) => {
        logger.warn('sherpa.net.fail', { path: safeUrl(url), ms: Date.now() - t0, msg: errText(e) })
        reject(networkError())
      },
    })
    // #endif
    // #ifndef APP-PLUS
    // 浏览器预览：同源代理转发（dev），或按 CORS 直连（静态构建下通常没有 Token）
    const init: RequestInit = { method, headers: { ...headers } }
    if (o.body !== undefined) {
      init.headers = { ...headers, 'Content-Type': 'application/json' }
      init.body = JSON.stringify(o.body)
    }
    fetch(url, init)
      .then(async (r) => {
        const buf = new Uint8Array(await r.arrayBuffer())
        const header: Record<string, string> = {}
        r.headers.forEach((v, k) => { header[k.toLowerCase()] = v })
        resolve({ status: r.status, bytes: buf, header, ms: Date.now() - t0 })
      })
      .catch((e) => {
        logger.warn('sherpa.net.fail', { path: safeUrl(url), ms: Date.now() - t0, msg: errText(e) })
        reject(networkError())
      })
    // #endif
  })
}

function parseJson<T>(res: RawResponse, kind: SherpaKind): T {
  if (res.status >= 400) throw httpError(res.status, kind)
  const text = utf8Decode(res.bytes)
  try {
    return JSON.parse(text) as T
  } catch (_) {
    logger.warn('sherpa.json.bad', { status: res.status, kb: kb(res.bytes.length) })
    throw new CloudError('语音服务返回了非 JSON 响应，请检查服务地址', res.status, undefined, true)
  }
}

function httpJson<T>(o: RawRequest, kind: SherpaKind): Promise<T> {
  return withRetry(async () => parseJson<T>(await requestOnce(o), kind), { retries: 2 })
}

/* ---------------- GET /health、/voices ---------------- */

export async function fetchHealth(token?: string): Promise<SherpaHealth> {
  const t0 = Date.now()
  const h = await httpJson<SherpaHealth>({ path: '/health', token, timeout: 10000 }, 'meta')
  logger.info('sherpa.health', {
    ok: h.status === 'ok', tts: (h.tts || []).length, asr: !!h.asr, ws: !!h.streaming_asr, ms: Date.now() - t0,
  })
  return h
}

export async function fetchVoices(token?: string): Promise<SherpaVoice[]> {
  const v = await httpJson<{ voices?: SherpaVoice[] }>({ path: '/voices', token, timeout: 10000 }, 'meta')
  if (!Array.isArray(v.voices)) throw new CloudError('音色列表格式异常（缺少 voices 数组）')
  return v.voices.filter((x) => x && typeof x.id === 'string')
}

/* ---------------- POST /tts ---------------- */

export const SHERPA_TTS_MAX_CHARS = 2000

/**
 * 裸 PCM（16-bit 小端）→ WAV 容器字节。
 * `/asr` 只收 wav / mp3 等容器格式；iOS 录到的裸 PCM 必须先套 44 字节头再上传。
 * 纯函数，离线可测。
 */
export function pcmToWav(pcm: Uint8Array, sampleRate = 16000, channels = 1, bitsPerSample = 16): Uint8Array {
  const data = pcm.length
  const out = new Uint8Array(44 + data)
  const view = new DataView(out.buffer)
  const tag = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i)
  }
  const blockAlign = Math.max(1, Math.round(channels * bitsPerSample / 8))
  tag(0, 'RIFF')
  view.setUint32(4, 36 + data, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)
  tag(36, 'data')
  view.setUint32(40, data, true)
  out.set(pcm, 44)
  return out
}

function noteHeader(header: Record<string, string>, key: string): number | undefined {
  const raw = header[key]
  if (raw === undefined || raw === '') return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

export interface SherpaTtsRequest {
  text: string
  voice: string
  speed: number
  format: 'mp3' | 'wav'
  token?: string
  timeoutMs?: number
}

export async function requestTts(o: SherpaTtsRequest): Promise<SherpaTtsAudio> {
  const text = o.text ?? ''
  if (!text.trim()) throw new CloudError('文本不能为空')
  if (text.length > SHERPA_TTS_MAX_CHARS) throw new CloudError(sherpaHttpMessage(400, 'tts'), 400)
  const speed = Math.min(2, Math.max(0.5, Number(o.speed) || 1))
  const format = o.format === 'wav' ? 'wav' : 'mp3'
  const body = { text, voice: o.voice || 'lessac', speed, format }
  const t0 = Date.now()
  const res = await withRetry(
    async () => {
      const r = await requestOnce({
        path: '/tts',
        method: 'POST',
        body,
        token: o.token,
        timeout: o.timeoutMs ?? 30000,
      })
      if (r.status >= 400) throw httpError(r.status, 'tts')
      if (!r.bytes.length) throw new CloudError('合成未返回音频', r.status, undefined, true)
      return r
    },
    { retries: 2 },
  )
  const cacheRaw = (res.header['x-cache'] || '').toLowerCase()
  const meta: SherpaAudioMeta = {
    contentType: res.header['content-type'] || (format === 'wav' ? 'audio/wav' : 'audio/mpeg'),
    duration: noteHeader(res.header, 'x-duration'),
    sampleRate: noteHeader(res.header, 'x-sample-rate'),
    rtf: noteHeader(res.header, 'x-rtf'),
    cache: cacheRaw === 'hit' ? 'hit' : cacheRaw === 'miss' ? 'miss' : 'unknown',
  }
  logger.info('sherpa.tts.ok', {
    chars: text.length, voice: body.voice, speed, format,
    kb: kb(res.bytes.length), cache: meta.cache, rtf: meta.rtf, ms: Date.now() - t0,
  })
  return { bytes: res.bytes, meta, elapsedMs: Date.now() - t0 }
}

/* ---------------- POST /asr（multipart，字段名 file） ---------------- */

interface UploadResult { status: number; text: string; ms: number }

function uploadOnce(filePath: string, token?: string, timeout = 60000): Promise<UploadResult> {
  const url = requestPath('/asr')
  const t0 = Date.now()
  return new Promise((resolve, reject) => {
    // #ifdef APP-PLUS
    uni.uploadFile({
      url,
      filePath: nativeFilePath(filePath),
      name: 'file',
      header: authHeader(token),
      timeout,
      success: (res) => resolve({ status: res.statusCode, text: String(res.data ?? ''), ms: Date.now() - t0 }),
      fail: (e) => {
        logger.warn('sherpa.asr.upload.fail', { ms: Date.now() - t0, msg: errText(e) })
        reject(networkError())
      },
    })
    // #endif
    // #ifndef APP-PLUS
    const init: RequestInit = { method: 'POST', headers: authHeader(token) }
    fetch(filePath)
      .then((r) => r.blob())
      .then((blob) => {
        const form = new FormData()
        form.append('file', blob, blob.type.includes('wav') ? 'audio.wav' : 'audio.mp3')
        init.body = form
        return fetch(url, init)
      })
      .then(async (r) => resolve({ status: r.status, text: await r.text(), ms: Date.now() - t0 }))
      .catch((e) => {
        logger.warn('sherpa.asr.upload.fail', { ms: Date.now() - t0, msg: errText(e) })
        reject(networkError())
      })
    // #endif
  })
}

export async function requestAsr(filePath: string, o: { token?: string; timeoutMs?: number } = {}): Promise<SherpaAsrText> {
  if (!filePath) throw new CloudError('没有可识别的录音')
  const t0 = Date.now()
  const res = await withRetry(async () => {
    const r = await uploadOnce(filePath, o.token, o.timeoutMs ?? 60000)
    if (r.status >= 400) throw httpError(r.status, 'asr')
    return r
  }, { retries: 2 })
  let data: Partial<SherpaAsrText>
  try {
    data = JSON.parse(res.text) as Partial<SherpaAsrText>
  } catch (_) {
    throw new CloudError('识别结果不是合法 JSON，请检查服务版本', res.status, undefined, true)
  }
  if (typeof data.text !== 'string') throw new CloudError('识别结果缺少 text 字段', res.status)
  const out: SherpaAsrText = {
    text: data.text,
    duration: Number(data.duration) || 0,
    elapsed: Number(data.elapsed) || 0,
    rtf: Number(data.rtf) || 0,
    language: String(data.language || ''),
  }
  logger.info('sherpa.asr.ok', {
    chars: out.text.length, duration: out.duration, rtf: out.rtf, ms: Date.now() - t0,
  })
  return out
}

/* ---------------- WS /asr/ws ---------------- */

export interface SherpaStream {
  /** 发送一帧 PCM（16-bit 小端 / 16000 Hz / 单声道），建议 3200 字节 */
  sendFrame: (bytes: Uint8Array) => void
  /** 结束录音：服务端会补静音 flush 尾音并返回最后一个 final */
  sendEof: () => void
  close: () => void
}

export function openAsrStream(
  handlers: {
    onFrame: (frame: SherpaStreamFrame) => void
    onOpen?: () => void
    onError: (e: CloudError) => void
    onClose?: () => void
  },
  opts: { token?: string } = {},
): SherpaStream {
  const token = opts.token ?? sherpaToken()
  if (!token) {
    setTimeout(() => handlers.onError(new CloudError('未配置语音服务 Token，请检查 .env.local 后重新打包', -1)), 0)
    return { sendFrame: () => {}, sendEof: () => {}, close: () => {} }
  }
  // #ifndef APP-PLUS
  // 浏览器预览不做 WS 代理（需要额外升级链路），App 真机才测流式识别
  setTimeout(() => handlers.onError(new CloudError('浏览器预览不支持 WebSocket 识别，请在 APK 内测试', -1)), 0)
  return { sendFrame: () => {}, sendEof: () => {}, close: () => {} }
  // #endif
  // #ifdef APP-PLUS
  const url = sherpaStreamUrl(token)
  const path = safeUrl(url)
  const t0 = Date.now()
  let opened = false
  let settled = false
  let eofSent = false
  let sentFrames = 0
  let sentBytes = 0
  const queue: ArrayBuffer[] = []
  const socket = uni.connectSocket({
    url,
    method: 'GET',
    success: () => logger.debug('sherpa.ws.connecting', { path, ms: Date.now() - t0 }),
    fail: (e) => logger.warn('sherpa.ws.connect.fail', { path, ms: Date.now() - t0, msg: errText(e) }),
  })

  const connectTimer = setTimeout(() => {
    if (opened || settled) return
    settled = true
    try { socket.close({ code: 1000 }) } catch (_) { /* ignore */ }
    logger.warn('sherpa.ws.connect.timeout', { path, ms: Date.now() - t0 })
    handlers.onError(new CloudError('语音识别连接超时（10 秒），请检查网络后重试', 0, undefined, true))
  }, 10000)

  const sendBinary = (buf: ArrayBuffer) => {
    try {
      socket.send({ data: buf })
      sentFrames++
      sentBytes += buf.byteLength
    } catch (e) {
      logger.warn('sherpa.ws.send.fail', { path, msg: errText(e) })
    }
  }

  socket.onOpen(() => {
    clearTimeout(connectTimer)
    opened = true
    logger.info('sherpa.ws.open', { path, ms: Date.now() - t0, queued: queue.length })
    handlers.onOpen?.()
    while (queue.length) sendBinary(queue.shift() as ArrayBuffer)
  })

  socket.onMessage((res) => {
    if (settled) return
    const raw = res.data
    if (typeof raw !== 'string') return
    let frame: SherpaStreamFrame
    try {
      frame = JSON.parse(raw) as SherpaStreamFrame
    } catch (_) {
      logger.warn('sherpa.ws.bad-frame', { path, chars: raw.length })
      return
    }
    handlers.onFrame(frame)
  })

  socket.onError((e) => {
    if (settled) return
    settled = true
    clearTimeout(connectTimer)
    logger.warn('sherpa.ws.error', { path, ms: Date.now() - t0, msg: errText(e) })
    handlers.onError(new CloudError('语音识别连接失败，请检查网络后重试', 0, undefined, true))
  })

  socket.onClose((res) => {
    clearTimeout(connectTimer)
    const r = res as { code?: number; reason?: string } | undefined
    logger.debug('sherpa.ws.close', {
      path, ms: Date.now() - t0, opened, eofSent, frames: sentFrames, kb: kb(sentBytes),
      code: r?.code, reason: String(r?.reason || '').slice(0, 80),
    })
    if (!settled) {
      settled = true
      handlers.onClose?.()
    }
  })

  return {
    sendFrame: (bytes) => {
      if (settled) return
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      if (!opened) { queue.push(copy); return }
      sendBinary(copy)
    },
    sendEof: () => {
      if (settled || eofSent) return
      eofSent = true
      logger.debug('sherpa.ws.eof', { path, frames: sentFrames, kb: kb(sentBytes) })
      try { socket.send({ data: 'eof' }) } catch (e) { logger.warn('sherpa.ws.eof.fail', { msg: errText(e) }) }
    },
    close: () => {
      if (settled) return
      settled = true
      clearTimeout(connectTimer)
      try { socket.close({ code: 1000 }) } catch (_) { /* ignore */ }
    },
  }
  // #endif
}
