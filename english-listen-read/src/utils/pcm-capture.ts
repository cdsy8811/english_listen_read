/**
 * 实时 PCM 采集（Android / Native.js AudioRecord）。
 *
 * 为什么不用 `uni.getRecorderManager()`：App 端不支持 `onFrameRecorded`，
 * `format: 'PCM'` 也只能在 stop 后一次性拿到整段文件，做不到「边说边传」。
 * 这里用 Android AudioRecord 非阻塞读取（READ_NON_BLOCKING）每 100 ms 取 3200 字节，
 * 直接交给 WS 帧发送。初始化任何一步失败都会抛出，由上层退回「录完再按帧上传」。
 *
 * 只在 APP-PLUS + Android 分支编译；H5 / iOS 返回空实现。
 */
import { errText, logger } from '../utils/log.ts'

export const PCM_SAMPLE_RATE = 16000
/** 100 ms × 16000 Hz × 16 bit 单声道 = 3200 字节 */
export const PCM_FRAME_BYTES = 3200

interface AndroidBridge {
  importClass: (cls: string) => any
  invoke: (obj: any, method: string, ...args: any[]) => any
  getAttribute: (obj: any, name: string) => any
  autoCollection?: (obj: any) => void
}

export interface LivePcmSession {
  stop: () => void
  readonly bytes: () => number
}

/** 是否有条件尝试实时采集（只判断平台；能否真正跑起来由 startLivePcm 决定）。 */
export function livePcmAvailable(): boolean {
  // #ifdef APP-PLUS
  return typeof plus !== 'undefined' && plus.os.name === 'Android'
  // #endif
  // #ifndef APP-PLUS
  return false
  // #endif
}

function androidBridge(): AndroidBridge {
  if (typeof plus === 'undefined') throw new Error('当前环境没有 Native.js')
  const bridge = (plus as unknown as { android?: AndroidBridge }).android
  if (!bridge) throw new Error('当前环境没有 Native.js')
  return bridge
}

/** Java String → 原始字节：ISO-8859-1 保证 0–255 一一对应。 */
function latin1ToBytes(s: string, max: number): Uint8Array {
  const len = Math.min(max, s.length)
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b
  if (!b.length) return a
  const out = new Uint8Array(a.length + b.length)
  out.set(a); out.set(b, a.length)
  return out
}

/**
 * 开始实时采集。`onFrame` 只会收到完整的 100 ms（3200 字节）帧。
 * 调用方需先确保已获得麦克风权限，并在结束时调用 `stop()`。
 */
export function startLivePcm(onFrame: (frame: Uint8Array) => void): LivePcmSession {
  const android = androidBridge()
  const AudioFormat = android.importClass('android.media.AudioFormat')
  const AudioRecord = android.importClass('android.media.AudioRecord')
  const MediaRecorder = android.importClass('android.media.MediaRecorder')
  if (!AudioFormat || !AudioRecord || !MediaRecorder) throw new Error('AudioRecord 不可用')

  const channel = Number(AudioFormat.CHANNEL_IN_MONO ?? 16)
  const encoding = Number(AudioFormat.ENCODING_PCM_16BIT ?? 2)
  const source = Number(MediaRecorder.AudioSource?.MIC ?? 1)
  const minBuf = Number(android.invoke(AudioRecord, 'getMinBufferSize', PCM_SAMPLE_RATE, channel, encoding))
  if (!minBuf || minBuf <= 0) throw new Error('麦克风不支持 16 kHz 单声道录音')
  const bufferSize = Math.max(minBuf * 2, PCM_FRAME_BYTES * 4)

  // 用 Class 对象建 Java byte[]：Native.js 不能直接 new 数组
  const ArrayCls = android.importClass('java.lang.reflect.Array')
  const ByteCls = android.importClass('java.lang.Byte')
  const JString = android.importClass('java.lang.String')
  const byteType = android.getAttribute(ByteCls, 'TYPE')
  if (!ArrayCls || !byteType || !JString) throw new Error('Native.js 数组桥不可用')
  const buffer = android.invoke(ArrayCls, 'newInstance', byteType, PCM_FRAME_BYTES)
  if (!buffer) throw new Error('创建 PCM 缓冲区失败')

  const record = new (AudioRecord as any)(source, PCM_SAMPLE_RATE, channel, encoding, bufferSize)
  if (!record) throw new Error('创建 AudioRecord 失败')
  let state = 0
  try { state = Number(android.invoke(record, 'getState')) } catch (_) { state = 0 }
  if (state !== 1) {
    try { android.invoke(record, 'release') } catch (_) { /* ignore */ }
    throw new Error('AudioRecord 未初始化（检查麦克风权限）')
  }
  try {
    android.invoke(record, 'startRecording')
  } catch (e) {
    try { android.invoke(record, 'release') } catch (_) { /* ignore */ }
    throw new Error('启动实时录音失败：' + errText(e))
  }

  let stopped = false
  let total = 0
  let leftover = new Uint8Array(0)
  let warned = false
  let badReads = 0

  const readOnce = (): { data: Uint8Array; invalid: boolean } => {
    // READ_NON_BLOCKING = 1：没有数据立刻返回，避免阻塞 JS 线程
    const n = Number(android.invoke(record, 'read', buffer, 0, PCM_FRAME_BYTES, 1))
    if (!Number.isFinite(n) || n < 0) return { data: new Uint8Array(0), invalid: true }
    if (n === 0) return { data: new Uint8Array(0), invalid: false }
    const size = Math.min(n, PCM_FRAME_BYTES)
    // 数组 → String（ISO-8859-1）→ JS 字符串：只跨一次桥，比逐字节取快得多
    const raw = new (JString as any)(buffer, 'ISO-8859-1')
    return { data: latin1ToBytes(String(raw), size), invalid: false }
  }

  const timer = setInterval(() => {
    if (stopped) return
    let chunk: { data: Uint8Array; invalid: boolean }
    const t0 = Date.now()
    try {
      chunk = readOnce()
    } catch (e) {
      if (!warned) { warned = true; logger.warn('pcm.read.fail', { msg: errText(e) }) }
      return
    }
    const ms = Date.now() - t0
    if (ms > 300) logger.warn('pcm.read.slow', { ms })
    if (chunk.invalid) {
      // 少数 ROM / 低版本 Android 不支持非阻塞 read 重载，连续失败就停掉，由页面退回录音后上传
      badReads++
      if (badReads >= 10) {
        stopped = true
        clearInterval(timer)
        try { android.invoke(record, 'stop') } catch (_) { /* ignore */ }
        try { android.invoke(record, 'release') } catch (_) { /* ignore */ }
        logger.error('pcm.read.unsupported', { badReads })
      }
      return
    }
    badReads = 0
    if (!chunk.data.length) return
    const merged = concat(leftover, chunk.data)
    let off = 0
    while (merged.length - off >= PCM_FRAME_BYTES) {
      onFrame(merged.slice(off, off + PCM_FRAME_BYTES))
      off += PCM_FRAME_BYTES
      total += PCM_FRAME_BYTES
    }
    leftover = merged.slice(off)
  }, 100)

  logger.info('pcm.start', { sampleRate: PCM_SAMPLE_RATE, frameBytes: PCM_FRAME_BYTES, bufferSize })

  return {
    stop: () => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      try { android.invoke(record, 'stop') } catch (_) { /* ignore */ }
      try { android.invoke(record, 'release') } catch (_) { /* ignore */ }
      logger.info('pcm.stop', { kb: Math.round(total / 1024) })
    },
    bytes: () => total,
  }
}
