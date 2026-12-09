/**
 * 能力层门面（唯一入口）。
 * 页面 / store 只 import 本文件，不得直接引用 src/api/ 下的讯飞地址、模型名、发音人或签名逻辑。
 * 日后迁云函数（方案 B）只改 src/api/ 实现，本文件与 UI 不动。
 *
 * 各能力按里程碑接入：P2 拍照识别 / 抽取，P3 合成播放，P4 录音转写与评价。
 * 上层只依赖本文件；底层换成云函数时 UI 不动。
 */
import { recognizeRaw } from '../api/xfyun-ocr.ts'
import { chatJson } from '../api/xfyun-maas.ts'
import { extractMessages, normalizeDrafts, parseExtraction } from './parser.ts'
import {
  buildPassageMessages, fallbackTitle, markdownToSentences, normalizePassageResult,
} from './passage.ts'
import { localPassageEvaluate } from './passage-eval.ts'
import { synthesize, speakNative } from '../api/tts.ts'
import { base64Decode } from '../utils/crypto.ts'
import { stripWavHeader, recognizeSherpaFile } from './sherpa-asr.ts'
import { pcmToWav } from '../api/sherpa.ts'
import { absolutePath, writeBytes } from '../utils/plus-io.ts'
import { semanticEvaluate, semanticPassageEvaluate } from '../api/xfyun-eval.ts'
import { localEvaluate } from './evaluator.ts'
import { CloudError, kb, logger } from '../utils/log.ts'
import * as recorder from './recorder.ts'
import type { EvalInput, EvalResult, PassageEval, WordDraft } from './types.ts'

/** 拍照 OCR → 返回 document[].value 的 markdown（不是整包 JSON）。 */
export async function recognize(imageBase64: string, encoding = 'jpg'): Promise<string> {
  const t0 = Date.now()
  logger.debug('cap.recognize.req', { kb: kb(imageBase64.length), encoding })
  const markdown = await recognizeRaw(imageBase64, encoding)
  logger.debug('cap.recognize.ok', { chars: markdown.length, ms: Date.now() - t0 })
  return markdown
}

/** markdown → 可编辑词条草稿；音标由模型按单词重生成，OCR 音标一律丢弃。 */
export async function extractWords(markdown: string): Promise<WordDraft[]> {
  if (!markdown.trim()) throw new CloudError('没有可抽取的文本，请重新拍照')
  const t0 = Date.now()
  logger.debug('cap.extract.req', { chars: markdown.length })
  try {
    // chatJson 直接拿结构化对象，避免二次解析。
    // thinking=disabled：X2.6 默认先输出思考过程并占用 max_tokens，关掉才不会出现空 content。
    const obj = await chatJson<{ items?: unknown[] }>(extractMessages(markdown), { maxTokens: 4096, thinking: 'disabled' })
    if (!Array.isArray(obj.items)) throw new Error('缺少 items')
    const drafts = normalizeDrafts(obj.items)
    if (!drafts.length) throw new Error('没有识别到词条')
    logger.debug('cap.extract.ok', { drafts: drafts.length, ms: Date.now() - t0 })
    return drafts
  } catch (e) {
    // H5 / 真机的平台限制直接透传，别再重试、也别换成笼统文案
    if ((e as CloudError).code === -1) throw e
    logger.warn('cap.extract.retry', { code: (e as CloudError).code, ms: Date.now() - t0 })
    // 兼容模型把 JSON 当字符串返回、或思考未被关闭的情况：加大额度再试一次
    try {
      const retry = await chatJson<{ items?: unknown[]; content?: string }>(extractMessages(markdown), {
        maxTokens: 8192, thinking: 'disabled',
      })
      const drafts = Array.isArray(retry.items)
        ? normalizeDrafts(retry.items)
        : parseExtraction(String(retry.content ?? ''))
      if (drafts.length) {
        logger.debug('cap.extract.ok', { drafts: drafts.length, retried: true, ms: Date.now() - t0 })
        return drafts
      }
    } catch (_) { /* fallthrough */ }
    logger.error('cap.extract.fail', { ms: Date.now() - t0 })
    throw new CloudError('词条抽取失败，请重试或手动添加', 0, undefined, true)
  }
}

/** 离线自检用：只做本地清洗，不联网（校对页导入纯文本时也复用）。 */
export function parseDraftsLocally(raw: string): WordDraft[] {
  return parseExtraction(raw)
}

/* ---------------- 跟读：图片 → 英文短文 ---------------- */

/**
 * OCR markdown → 可跟读的英文句子。
 * 云端 X2.6 负责去中文注解 / 页码、修断行、按句切分；云失败时本地兜底，
 * 断网也能开始跟读（本地不做改写，只清洗）。
 */
export async function extractPassage(markdown: string): Promise<{ title: string; sentences: string[] }> {
  if (!markdown.trim()) throw new CloudError('没有可抽取的文本，请重新拍照')
  const t0 = Date.now()
  logger.debug('cap.passage.req', { chars: markdown.length })
  try {
    const obj = await chatJson<{ title?: string; sentences?: unknown[] }>(
      buildPassageMessages(markdown), { maxTokens: 4096, thinking: 'disabled' },
    )
    const passage = normalizePassageResult(obj)
    logger.debug('cap.passage.ok', { sentences: passage.sentences.length, ms: Date.now() - t0 })
    return passage
  } catch (e) {
    // 平台限制（H5 无云能力）直接透传；其余错误走本地兜底
    if ((e as CloudError).code === -1) throw e
    const sentences = markdownToSentences(markdown)
    if (!sentences.length) {
      logger.error('cap.passage.fail', { chars: markdown.length, ms: Date.now() - t0 })
      throw new CloudError('没有识别到英文短文，请换一张更清晰的图片', 0, undefined, true)
    }
    logger.warn('cap.passage.local', { sentences: sentences.length, ms: Date.now() - t0 })
    return { title: fallbackTitle(sentences), sentences }
  }
}

/** 跟读句子评分：本地逐词对齐，模糊区间再用 X2.6 语义兜底（无网时只有本地分）。 */
export async function evaluatePassage(expected: string, asrText: string): Promise<PassageEval> {
  const local = localPassageEvaluate(expected, asrText)
  // #ifdef APP-PLUS
  const result = await semanticPassageEvaluate(expected, local)
  logger.debug('cap.passage.eval', { score: result.score, semantic: result.semantic })
  return result
  // #endif
  // #ifndef APP-PLUS
  logger.debug('cap.passage.eval', { score: local.score, semantic: false })
  return local
  // #endif
}

/* ---------------- P3 合成 / 播放 ---------------- */

/** 文本 → 本地音频路径；空路径表示已降级安卓原生 TTS。 */
export async function speak(text: string, opts: { lang: 'zh' | 'en'; speed: number; volume: number; voice?: string }): Promise<string> {
  const t0 = Date.now()
  logger.debug('cap.speak.req', { lang: opts.lang, chars: text.length, speed: opts.speed })
  const path = await synthesize(text, opts)
  logger.debug('cap.speak.ok', { lang: opts.lang, native: !path, ms: Date.now() - t0 })
  return path
}

/** 原生 TTS 降级播放（由能力层决定是否启用）。 */
export async function speakFallback(text: string, opts: { lang: 'zh' | 'en'; speed: number; volume: number }): Promise<void> {
  await speakNative(text, opts)
}

export { PlayQueue, playQueue, buildReadSegments, buildPromptSegment } from './player.ts'
export type { Segment, PlayOptions } from './player.ts'

/* ---------------- P4 录音 / 听写 / 评价 ---------------- */

/**
 * 录音 → 转写文本（自建 Sherpa `POST /asr`，2026-12-09 起取代讯飞听写）。
 *
 * - 安卓录音是 mp3，直接把录音临时文件 multipart 上传；
 * - iOS 录的是裸 PCM，先套 44 字节 WAV 头再上传（服务端只收容器格式）；
 * - 服务端当前只装了英文 Whisper 时，返回的 `language` 不是 zh，这里明确报错，
 *   由练习页退回输入框作答，而不是拿错误文本去打一个 0 分。
 */
export async function transcribe(audioBase64: string, lang: 'zh' | 'en', filePath?: string): Promise<string> {
  const t0 = Date.now()
  const format = recorder.recordFormat()
  const path = await audioFileForAsr(audioBase64, filePath, format)
  logger.debug('cap.transcribe.req', { lang, format, hasFile: !!filePath, kb: kb(audioBase64.length) })
  const r = await recognizeSherpaFile(path)
  if (lang === 'zh' && r.language && !/^zh/i.test(r.language)) {
    throw new CloudError(`语音服务只加载了英文识别模型（language=${r.language}），中文请先用输入框作答`, -1)
  }
  logger.debug('cap.transcribe.ok', { lang, chars: r.text.length, language: r.language, ms: Date.now() - t0 })
  return r.text
}

/** 把录音转成可上传的文件：mp3 直接复用临时文件，PCM 套 WAV 头写盘。 */
async function audioFileForAsr(
  audioBase64: string, filePath: string | undefined, format: 'mp3' | 'PCM',
): Promise<string> {
  if (format !== 'PCM' && filePath) return filePath
  if (!audioBase64) throw new CloudError('没有录到音频数据，请重试')
  const bytes = base64Decode(audioBase64)
  if (format === 'PCM') {
    const wav = pcmToWav(stripWavHeader(bytes))
    return absolutePath(await writeBytes(`asr-${Date.now()}.wav`, wav, 'tmp'))
  }
  return absolutePath(await writeBytes(`asr-${Date.now()}.mp3`, bytes, 'tmp'))
}

export const startRecording = recorder.startRecording
export const stopRecording = recorder.stopRecording
export const recordAvailable = recorder.recordAvailable
export type { RecordResult } from './recorder.ts'

/** 内容正确度评价：先本地比对，模糊区间再用 X2.6 语义兜底（无网时只有本地分）。 */
export async function evaluate(input: EvalInput): Promise<EvalResult> {
  const local = localEvaluate(input)
  // #ifdef APP-PLUS
  const result = await semanticEvaluate(input, local)
  logger.debug('cap.evaluate.ok', { mode: input.mode, score: result.score, semantic: result.semantic })
  return result
  // #endif
  // #ifndef APP-PLUS
  // H5 预览只用本地文本比对：不发云端语义判分，练习闭环仍可完整体验
  logger.debug('cap.evaluate.ok', { mode: input.mode, score: local.score, semantic: local.semantic })
  return local
  // #endif
}

/* ---------------- 自建 Sherpa 语音服务（主朗读 / 主识别） ---------------- */

export { activeVoiceId } from '../api/tts.ts'
export {
  cachedVoices, effectiveVoiceId, loadVoiceCatalog, voiceLabel, voicesForLang,
} from './voice-catalog.ts'
export type { VoiceCatalogResult } from './voice-catalog.ts'

export { probeSherpa, sherpaTarget, speakSherpa, stopSherpaPlayback, splitForTts } from './sherpa-tts.ts'
export type { SherpaSpeakResult, SherpaSegmentInfo, SpeakSherpaOptions } from './sherpa-tts.ts'
export {
  applyStreamEvent, emptyStreamState, pcmFromBase64, recognizeSherpaFile,
  startLiveSherpaStream, streamDisplay, streamSherpaPcm, stripWavHeader,
} from './sherpa-asr.ts'
export type {
  LiveStreamController, SherpaStreamHandlers, SherpaStreamResult, SherpaStreamState,
} from './sherpa-asr.ts'
export { livePcmAvailable } from '../utils/pcm-capture.ts'
export { clearSherpaCache, sherpaCacheStats, SHERPA_CACHE_LIMIT_BYTES, SHERPA_CACHE_TTL_MS } from './sherpa-cache.ts'
export { sherpaHttpMessage, SHERPA_TTS_MAX_CHARS, pcmToWav } from '../api/sherpa.ts'
export type { SherpaAsrText, SherpaHealth, SherpaVoice } from '../api/sherpa.ts'
