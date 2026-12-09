/**
 * ASR 业务层：
 *   1) 整段识别 POST /asr（准确率最高，用于最终结果 / 打分）；
 *   2) 流式识别 WS /asr/ws（增量文本 + 多个 final，结束时发 eof 让服务端 flush 尾音）。
 *
 * 流式录音的现实约束见 `utils/pcm-capture.ts`：App 端 uni 的 RecorderManager 不支持
 * 帧回调，所以优先用 Android AudioRecord 边录边传；不可用时退回「录完 PCM 再按帧上传」，
 * 协议、final 拼接与 eof 收尾完全一致。
 */
import { openAsrStream, requestAsr } from '../api/sherpa.ts'
import { PCM_FRAME_BYTES, startLivePcm, type LivePcmSession } from '../utils/pcm-capture.ts'
import { base64Decode } from '../utils/crypto.ts'
import { CloudError, errText, kb, logger } from '../utils/log.ts'
import type { SherpaAsrText, SherpaStreamFrame, SherpaStream } from '../api/sherpa.ts'

export interface SherpaStreamState {
  /** 已确认的句子（服务端 final:true） */
  finals: string[]
  /** 当前句的增量文本（final:false） */
  partial: string
  /** 收到过多少条消息（页面显示用） */
  events: number
}

export function emptyStreamState(): SherpaStreamState {
  return { finals: [], partial: '', events: 0 }
}

/** 纯函数：把一条 WS 消息合并进状态。increment 覆盖当前句，final 落句并清空当前句。 */
export function applyStreamEvent(state: SherpaStreamState, frame: SherpaStreamFrame): SherpaStreamState {
  const text = typeof frame.text === 'string' ? frame.text : ''
  if (frame.final) {
    const sent = text.trim()
    return {
      finals: sent ? [...state.finals, sent] : state.finals,
      partial: '',
      events: state.events + 1,
    }
  }
  return { finals: state.finals, partial: text, events: state.events + 1 }
}

/** 页面上要展示的完整文本：已确认句子 + 当前句。 */
export function streamDisplay(state: SherpaStreamState): string {
  return [...state.finals, state.partial].filter((s) => s && s.trim()).join(' ')
}

/* ---------------- 录音文件 → PCM 字节 ---------------- */

/**
 * 录好的 PCM 文件去掉可能的 WAV 头（RIFF/WAVE 容器）后返回裸 PCM。
 * uni 的 PCM 录音在部分机型会带 44 字节头，直接送 WS 会把头当成噪声。
 */
export function stripWavHeader(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 12) return bytes
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3])
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return bytes
  let off = 12
  while (off + 8 <= bytes.length) {
    const id = tag(off)
    const size = bytes[off + 4] | (bytes[off + 5] << 8) | (bytes[off + 6] << 16) | (bytes[off + 7] << 24)
    if (id === 'data') {
      const start = off + 8
      const end = size > 0 ? Math.min(bytes.length, start + size) : bytes.length
      return bytes.subarray(start, end)
    }
    if (size < 0 || off + 8 + size > bytes.length) break
    off += 8 + size + (size % 2)
  }
  return bytes
}

/** 录音结果的 base64（recorder 返回）→ 裸 PCM。 */
export function pcmFromBase64(base64: string): Uint8Array {
  if (!base64) throw new CloudError('没有录到音频数据，请重试')
  return stripWavHeader(base64Decode(base64))
}

/* ---------------- 整段识别 ---------------- */

export async function recognizeSherpaFile(filePath: string, token?: string): Promise<SherpaAsrText> {
  const t0 = Date.now()
  const r = await requestAsr(filePath, { token })
  logger.info('sherpa.asr.file.ok', { chars: r.text.length, duration: r.duration, rtf: r.rtf, ms: Date.now() - t0 })
  return r
}

/* ---------------- 流式识别 ---------------- */

export interface SherpaStreamHandlers {
  onState?: (state: SherpaStreamState) => void
  onFinal?: (state: SherpaStreamState) => void
  onStatus?: (text: string) => void
  token?: string
}

export interface SherpaStreamResult {
  state: SherpaStreamState
  frames: number
  bytes: number
  elapsedMs: number
}

interface StreamCore {
  session: SherpaStream
  state: SherpaStreamState
  lastError: () => CloudError | null
  /** eof 之后才收到的 final 才算收尾完成（录音中途的 final 不能提前结束等待） */
  sendEof: () => void
  waitFinal: (ms: number) => Promise<void>
  close: () => void
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const cloneState = (s: SherpaStreamState): SherpaStreamState => ({ finals: [...s.finals], partial: s.partial, events: s.events })

function openCore(h: SherpaStreamHandlers): StreamCore {
  const state = emptyStreamState()
  let lastError: CloudError | null = null
  let resolveDone: (() => void) | null = null
  let eofSent = false
  let done = false
  const donePromise = new Promise<void>((res) => { resolveDone = res })
  const markDone = () => { if (!done) { done = true; resolveDone?.() } }

  const session = openAsrStream({
    onFrame: (frame) => {
      const next = applyStreamEvent(state, frame)
      state.finals = next.finals
      state.partial = next.partial
      state.events = next.events
      h.onState?.(cloneState(state))
      if (frame.final) {
        h.onFinal?.(cloneState(state))
        // 只在 eof 之后把 final 当成收尾信号；说话中间的 final 仍继续等
        if (eofSent) markDone()
      }
    },
    onError: (e) => {
      lastError = e
      logger.warn('sherpa.asr.stream.error', { msg: e.message, code: e.code })
      markDone()
    },
    onClose: markDone,
  }, { token: h.token })

  return {
    session,
    state,
    lastError: () => lastError,
    sendEof: () => {
      eofSent = true
      session.sendEof()
    },
    waitFinal: async (ms) => {
      await Promise.race([donePromise, sleep(ms)])
    },
    close: () => session.close(),
  }
}

/** 把整段 PCM 按 100 ms 一帧推给服务端，结束后 eof 收尾。 */
export async function streamSherpaPcm(
  pcm: Uint8Array,
  handlers: SherpaStreamHandlers,
  opts: { paceMs?: number; finalTimeoutMs?: number } = {},
): Promise<SherpaStreamResult> {
  if (!pcm.length) throw new CloudError('没有可识别的音频')
  const core = openCore(handlers)
  const t0 = Date.now()
  const pace = Math.max(0, opts.paceMs ?? 12)
  let frames = 0
  try {
    for (let off = 0; off < pcm.length; off += PCM_FRAME_BYTES) {
      let chunk = pcm.subarray(off, off + PCM_FRAME_BYTES)
      if (chunk.length % 2 === 1) {
        // PCM16 必须偶数长度，末尾补一个 0 采样
        const even = new Uint8Array(chunk.length + 1)
        even.set(chunk)
        chunk = even
      }
      core.session.sendFrame(chunk)
      frames++
      // 每 5 帧（0.5 s 音频）让出一次事件循环，避免长音频把 UI 卡住
      if (frames % 5 === 0) await sleep(pace)
    }
    handlers.onStatus?.(`已发送 ${frames} 帧（${Math.round(pcm.length / 1024)} KB），等待服务端收尾…`)
    core.sendEof()
    await core.waitFinal(opts.finalTimeoutMs ?? 6000)
  } finally {
    core.close()
  }
  const err = core.lastError()
  if (err) throw err
  const result: SherpaStreamResult = {
    state: cloneState(core.state), frames, bytes: pcm.length, elapsedMs: Date.now() - t0,
  }
  logger.info('sherpa.asr.stream.done', {
    frames, kb: kb(pcm.length), finals: result.state.finals.length, ms: result.elapsedMs,
  })
  return result
}

export interface LiveStreamController {
  /** 结束录音 → eof → 等最后一个 final（超时也会返回已累积文本） */
  stop: () => Promise<SherpaStreamResult>
  /** 立刻中断，不再等服务端 */
  abort: () => void
  /** 已发送的帧数（页面实时显示） */
  frames: () => number
}

/**
 * 边录边传：Android AudioRecord → 100 ms / 3200 字节一帧 → WS。
 * 初始化失败会直接抛出（例如 Native.js 被 ROM 限制），调用方应退回 `streamSherpaPcm`。
 */
export function startLiveSherpaStream(handlers: SherpaStreamHandlers): LiveStreamController {
  const core = openCore(handlers)
  let frames = 0
  let cap: LivePcmSession
  const t0 = Date.now()
  try {
    cap = startLivePcm((frame) => {
      core.session.sendFrame(frame)
      frames++
    })
  } catch (e) {
    core.close()
    logger.warn('sherpa.asr.live.unavailable', { msg: errText(e) })
    throw new CloudError('当前设备不支持边录边传，请改用「录音后上传」', -2)
  }
  handlers.onStatus?.('录音中：请连续说英文，停顿后会出现 final')
  logger.info('sherpa.asr.live.start', {})

  let finished = false
  return {
    frames: () => frames,
    abort: () => {
      if (finished) return
      finished = true
      cap.stop()
      core.close()
    },
    stop: async () => {
      if (finished) throw new CloudError('本次流式识别已经结束')
      finished = true
      cap.stop()
      handlers.onStatus?.('录音结束，等待服务端 flush 尾音…')
      try {
        core.sendEof()
        await core.waitFinal(6000)
      } finally {
        core.close()
      }
      const err = core.lastError()
      if (err) throw err
      const result: SherpaStreamResult = {
        state: cloneState(core.state), frames, bytes: frames * PCM_FRAME_BYTES, elapsedMs: Date.now() - t0,
      }
      logger.info('sherpa.asr.live.done', {
        frames, finals: result.state.finals.length, ms: result.elapsedMs,
      })
      return result
    },
  }
}
