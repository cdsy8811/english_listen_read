import test from 'node:test'
import assert from 'node:assert/strict'
import { splitForTts } from '../src/services/sherpa-tts.ts'
import {
  applyStreamEvent, emptyStreamState, pcmFromBase64, streamDisplay, stripWavHeader,
} from '../src/services/sherpa-asr.ts'
import {
  pickSherpaPrune, sherpaCacheKey, SHERPA_CACHE_LIMIT_BYTES, SHERPA_CACHE_TTL_MS,
  type SherpaCacheEntry,
} from '../src/services/sherpa-cache.ts'
import { pcmToWav, sherpaHttpMessage, sherpaStreamUrl } from '../src/api/sherpa.ts'
import { pickVoice, ttsSpeed } from '../src/api/tts.ts'
import { effectiveVoiceId, voicesForLang } from '../src/services/voice-catalog.ts'
import { base64Encode } from '../src/utils/crypto.ts'

const VOICES = { zh: '', us: 'af_bella', uk: 'bf_emma' }

test('主朗读音色映射：用户选中优先，未选时英文按口音回退、中文未配置为空（退回原生 TTS）', () => {
  assert.equal(pickVoice('en', 'US', VOICES), 'af_bella')
  assert.equal(pickVoice('en', undefined, VOICES), 'af_bella')
  assert.equal(pickVoice('en', 'UK', VOICES), 'bf_emma')
  assert.equal(pickVoice('en', 'UK', VOICES, 'am_adam'), 'am_adam')
  assert.equal(pickVoice('zh', 'UK', VOICES), '')
  assert.equal(pickVoice('zh', undefined, { ...VOICES, zh: 'zf_xiaobei' }), 'zf_xiaobei')
})

test('语速倍率裁剪到 0.5–2.0 并保留两位小数（缓存键稳定）', () => {
  assert.equal(ttsSpeed(1.0), 1)
  assert.equal(ttsSpeed(0.5), 0.5)
  assert.equal(ttsSpeed(2), 2)
  assert.equal(ttsSpeed(9), 2)
  assert.equal(ttsSpeed(0.854), 0.85)
  assert.equal(ttsSpeed(0), 1)
})

test('裸 PCM 套 WAV 头：RIFF/WAVE/fmt/data 与长度字段正确', () => {
  const pcm = new Uint8Array([0, 1, 2, 3, 4, 5])
  const wav = pcmToWav(pcm)
  assert.equal(wav.length, 44 + pcm.length)
  const tag = (o: number) => String.fromCharCode(wav[o], wav[o + 1], wav[o + 2], wav[o + 3])
  assert.equal(tag(0), 'RIFF')
  assert.equal(tag(8), 'WAVE')
  assert.equal(tag(12), 'fmt ')
  assert.equal(tag(36), 'data')
  const view = new DataView(wav.buffer)
  assert.equal(view.getUint32(4, true), 36 + pcm.length)
  assert.equal(view.getUint16(22, true), 1)      // 单声道
  assert.equal(view.getUint32(24, true), 16000)  // 采样率
  assert.equal(view.getUint16(34, true), 16)     // 位深
  assert.equal(view.getUint32(40, true), pcm.length)
  assert.deepEqual([...wav.slice(44)], [...pcm])
})

/* ---------------- TTS 切分 ---------------- */

test('切分：短文本原样返回，空文本返回空数组', () => {
  assert.deepEqual(splitForTts('Hello, welcome.'), ['Hello, welcome.'])
  assert.deepEqual(splitForTts('   '), [])
  assert.deepEqual(splitForTts('a\u3000b   c'), ['a b c'])
})

test('切分：按句末标点打包，每段不超过上限且不丢内容', () => {
  const text = 'First sentence. Second sentence! Third sentence? Fourth one here.'
  const parts = splitForTts(text, 35)
  assert.ok(parts.length > 1)
  for (const p of parts) assert.ok(p.length <= 35, p)
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), text)
})

test('切分：超长单句按空格继续切，超长单词硬切', () => {
  const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ')
  const parts = splitForTts(words, 40)
  assert.ok(parts.length > 1)
  for (const p of parts) assert.ok(p.length <= 40)

  const long = 'x'.repeat(95)
  const bits = splitForTts(long, 40)
  assert.deepEqual(bits.map((b) => b.length), [40, 40, 15])
  assert.equal(bits.join(''), long)
})

test('切分：上限过小时抬到 20，避免把单词切碎', () => {
  const parts = splitForTts('one two three four five six', 5)
  for (const p of parts) assert.ok(p.length <= 20)
})

/* ---------------- 录音 / PCM ---------------- */

test('PCM：带 RIFF/WAVE 头时只取 data 段', () => {
  const pcm = new Uint8Array([1, 0, 2, 0, 3, 0])
  const wav = new Uint8Array(44 + pcm.length)
  const enc = (o: number, s: string) => { for (let i = 0; i < s.length; i++) wav[o + i] = s.charCodeAt(i) }
  enc(0, 'RIFF')
  wav[4] = (36 + pcm.length) & 0xff
  enc(8, 'WAVE')
  enc(12, 'fmt ')
  wav[16] = 16
  enc(36, 'data')
  wav[40] = pcm.length & 0xff
  wav.set(pcm, 44)
  assert.deepEqual(Array.from(stripWavHeader(wav)), [1, 0, 2, 0, 3, 0])
  // 裸 PCM 原样返回
  assert.deepEqual(Array.from(stripWavHeader(pcm)), [1, 0, 2, 0, 3, 0])
})

test('PCM：base64 解码到裸字节，空 base64 抛错', () => {
  const raw = new Uint8Array([0, 1, 0, 2, 0, 3])
  assert.deepEqual(Array.from(pcmFromBase64(base64Encode(raw))), [0, 1, 0, 2, 0, 3])
  assert.throws(() => pcmFromBase64(''), /没有录到音频/)
})

/* ---------------- WS 增量拼接 ---------------- */

test('流式：增量覆盖当前句，final 落句后继续拼下一句', () => {
  let s = emptyStreamState()
  s = applyStreamEvent(s, { final: false, text: 'Hello wel' })
  assert.equal(streamDisplay(s), 'Hello wel')
  s = applyStreamEvent(s, { final: false, text: 'Hello, welcome.' })
  assert.equal(s.finals.length, 0)
  assert.equal(streamDisplay(s), 'Hello, welcome.')

  s = applyStreamEvent(s, { final: true, text: 'Hello, welcome.', endpoint: true })
  assert.deepEqual(s.finals, ['Hello, welcome.'])
  assert.equal(s.partial, '')
  assert.equal(streamDisplay(s), 'Hello, welcome.')

  s = applyStreamEvent(s, { final: false, text: 'How are' })
  assert.equal(streamDisplay(s), 'Hello, welcome. How are')
  s = applyStreamEvent(s, { final: true, text: 'How are you?' })
  assert.equal(streamDisplay(s), 'Hello, welcome. How are you?')
  assert.equal(s.events, 5)
})

test('流式：空 final 不产生空句子', () => {
  let s = emptyStreamState()
  s = applyStreamEvent(s, { final: true, text: '   ' })
  assert.deepEqual(s.finals, [])
  assert.equal(streamDisplay(s), '')
})

/* ---------------- 错误提示 ---------------- */

test('错误映射：401 不重试文案固定；400/413/429/503 各有明确提示', () => {
  assert.equal(sherpaHttpMessage(401, 'tts'), '语音服务鉴权失败')
  assert.equal(sherpaHttpMessage(403, 'meta'), '语音服务鉴权失败')
  assert.match(sherpaHttpMessage(400, 'tts'), /文本过长/)
  assert.match(sherpaHttpMessage(413, 'asr'), /音频过长/)
  assert.match(sherpaHttpMessage(400, 'asr'), /音频格式/)
  assert.match(sherpaHttpMessage(429, 'meta'), /稍后重试/)
  assert.match(sherpaHttpMessage(503, 'tts'), /未就绪/)
  assert.match(sherpaHttpMessage(502, 'asr'), /未就绪/)
  assert.match(sherpaHttpMessage(404, 'meta'), /Base URL/)
  assert.match(sherpaHttpMessage(418, 'meta'), /HTTP 418/)
})

test('WS 地址：token 只在 query 且做 URL 编码', () => {
  const url = sherpaStreamUrl('a b&c')
  assert.match(url, /^wss:\/\/.+\/asr\/ws\?token=a%20b%26c$/)
})

/* ---------------- 本地缓存淘汰 ---------------- */

function entry(hash: string, bytes: number, at: number): SherpaCacheEntry {
  return { hash, path: `_doc/sherpa/${hash}.mp3`, bytes, at, format: 'mp3' }
}

test('缓存：键区分音色 / 语速 / 格式，空白差异归一', () => {
  const a = sherpaCacheKey('Hello  world.', 'lessac', 1, 'mp3')
  assert.equal(a, sherpaCacheKey(' Hello world. ', 'lessac', 1, 'mp3'))
  assert.notEqual(a, sherpaCacheKey('Hello world.', 'af_bella', 1, 'mp3'))
  assert.notEqual(a, sherpaCacheKey('Hello world.', 'lessac', 0.85, 'mp3'))
  assert.notEqual(a, sherpaCacheKey('Hello world.', 'lessac', 1, 'wav'))
})

test('缓存：超过 24 小时一律删', () => {
  const now = 10 * SHERPA_CACHE_TTL_MS
  const list = [entry('old', 100, now - SHERPA_CACHE_TTL_MS - 1), entry('fresh', 100, now - 1000)]
  const r = pickSherpaPrune(list, now)
  assert.deepEqual(r.drop.map((e) => e.hash), ['old'])
  assert.deepEqual(r.keep.map((e) => e.hash), ['fresh'])
})

test('缓存：总量超 100 MB 时按最久未用删到 80%', () => {
  const now = 1_000_000
  const each = 20 * 1024 * 1024
  const list = [
    entry('a', each, now - 5000),
    entry('b', each, now - 4000),
    entry('c', each, now - 3000),
    entry('d', each, now - 2000),
    entry('e', each, now - 1000),
    entry('f', each, now - 500),
  ]
  assert.equal(list.reduce((n, e) => n + e.bytes, 0), 120 * 1024 * 1024)
  const r = pickSherpaPrune(list, now)
  const remain = r.keep.reduce((n, e) => n + e.bytes, 0)
  assert.ok(remain <= SHERPA_CACHE_LIMIT_BYTES * 0.8)
  // 最久未用的先删
  assert.deepEqual(r.drop.map((e) => e.hash), ['a', 'b'])
})

test('缓存：未超限且没过期时一条都不删', () => {
  const now = 1_000_000
  const list = [entry('a', 1024, now - 1), entry('b', 2048, now - 2)]
  const r = pickSherpaPrune(list, now)
  assert.equal(r.drop.length, 0)
  assert.equal(r.keep.length, 2)
})

/* ---------------- 设置页音色目录 ---------------- */

const CATALOG = [
  { id: 'lessac', name: 'Lessac', engine: 'piper', lang: 'en-US', gender: 'female', sample_rate: 22050 },
  { id: 'af_bella', name: 'Bella', engine: 'kokoro', lang: 'en-US', gender: 'female', sample_rate: 24000 },
  { id: 'bf_emma', name: 'Emma', engine: 'kokoro', lang: 'en-GB', gender: 'female', sample_rate: 24000 },
  { id: 'zf_xiaobei', name: '小北', engine: 'kokoro', lang: 'zh-CN', gender: 'female', sample_rate: 24000 },
]

test('音色目录：按语言过滤，选择器只给对应语种的音色', () => {
  assert.deepEqual(voicesForLang(CATALOG, 'en').map((v) => v.id), ['lessac', 'af_bella', 'bf_emma'])
  assert.deepEqual(voicesForLang(CATALOG, 'zh').map((v) => v.id), ['zf_xiaobei'])
  assert.deepEqual(voicesForLang([], 'en'), [])
})

test('音色目录：已选音色优先；未选时英文按口音取 en-US / en-GB，中文取第一个', () => {
  assert.equal(effectiveVoiceId(CATALOG, 'en', 'lessac', 'UK'), 'lessac')
  assert.equal(effectiveVoiceId(CATALOG, 'en', '', 'US'), 'lessac')
  assert.equal(effectiveVoiceId(CATALOG, 'en', '', 'UK'), 'bf_emma')
  // 服务端已下线的旧 id 不生效，退回口音默认
  assert.equal(effectiveVoiceId(CATALOG, 'en', 'ghost', 'UK'), 'bf_emma')
  assert.equal(effectiveVoiceId(CATALOG, 'zh', '', 'US'), 'zf_xiaobei')
  // 没有对应口音的英文音色时退回第一个
  const usOnly = CATALOG.filter((v) => v.lang.startsWith('en-US'))
  assert.equal(effectiveVoiceId(usOnly, 'en', '', 'UK'), 'lessac')
  assert.equal(effectiveVoiceId([], 'en', '', 'US'), '')
})
