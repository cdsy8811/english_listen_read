<template>
  <view class="page speech-page">
    <!-- 服务信息 -->
    <view class="card">
      <view class="group-head">
        <view class="dot orange" />
        <text class="title">自建语音服务</text>
        <text class="tag">Sherpa</text>
      </view>
      <text class="sub note">{{ base }}</text>
      <view class="status-row">
        <text class="status-chip" :class="ready ? 'ok' : 'warn'">
          {{ ready ? 'Token 已注入' : '未注入 Token' }}
        </text>
        <text v-if="health" class="status-chip" :class="health.status === 'ok' ? 'ok' : 'warn'">
          {{ health.status === 'ok' ? '服务在线' : `服务异常：${health.status}` }}
        </text>
        <text v-if="health" class="status-chip">本机缓存 {{ cacheText }}</text>
      </view>
      <text v-if="!ready" class="warn-box">
        没读到 SHERPA_TOKEN。请在 english-listen-read/.env.local 配好 SHERPA_BASE_URL / SHERPA_TOKEN，
        执行 npm run prepare:config 后重新云打包；源码与日志里不会出现 Token。
      </text>
      <text v-if="health" class="sub note">
        TTS 引擎：{{ (health.tts || []).join(' / ') || '—' }} ·
        ASR {{ health.asr ? '可用' : '不可用' }} ·
        流式 {{ health.streaming_asr ? '可用' : '不可用' }}
      </text>
      <text class="sub note">
        2026-12-09 起主流程朗读 / 识别已切到本服务：英文 US / UK 音色由
        SHERPA_TTS_VOICE_US / UK 指定；中文音色 SHERPA_TTS_VOICE_ZH 留空时自动用系统 TTS。
      </text>

      <view class="btn-row">
        <button class="btn btn-sm" :disabled="busy === 'probe'" @click="probe">
          {{ busy === 'probe' ? '检测中…' : '检测服务 / 音色' }}
        </button>
        <button class="btn btn-plain btn-sm" @click="checkMic">检查录音权限</button>
        <button class="btn btn-plain btn-sm" @click="onClearCache">清空本机缓存</button>
      </view>
    </view>

    <!-- TTS -->
    <view class="card">
      <view class="group-head">
        <view class="dot blue" />
        <text class="title">TTS 朗读</text>
        <text class="group-tag">{{ ttsText.length }}/{{ maxChars }}</text>
      </view>
      <view class="divider" />
      <textarea
        v-model="ttsText"
        class="input tts-input"
        maxlength="-1"
        placeholder="输入要合成的英文（≤2000 字符，长文本会按句切分逐段播放）"
      />

      <view class="set-row">
        <text class="set-label">音色（服务端下发）</text>
        <picker :range="voiceLabels" :value="voiceIndex" @change="onVoiceChange">
          <text class="set-value">{{ voiceLabel }} ›</text>
        </picker>
      </view>
      <view class="set-row">
        <text class="set-label">语速</text>
        <picker :range="speedLabels" :value="speedIndex" @change="onSpeedChange">
          <text class="set-value">{{ speedLabels[speedIndex] }} ›</text>
        </picker>
      </view>
      <view class="set-row">
        <text class="set-label">格式</text>
        <picker :range="['mp3', 'wav']" :value="formatIndex" @change="onFormatChange">
          <text class="set-value">{{ formatIndex === 0 ? 'mp3' : 'wav' }} ›</text>
        </picker>
      </view>

      <view class="btn-row">
        <button class="btn btn-sm" :disabled="busy === 'tts'" @click="ttsPlay">
          {{ busy === 'tts' ? '合成中…' : '合成并播放' }}
        </button>
        <button class="btn btn-ghost btn-sm" :disabled="busy === 'cache'" @click="ttsTwice">
          {{ busy === 'cache' ? '请求中…' : '连续两次（验缓存）' }}
        </button>
        <button class="btn btn-plain btn-sm" @click="stopTts">停止</button>
      </view>
      <text class="sub note">同一文本第二次请求应返回 X-Cache: hit；本地 24 小时缓存命中时不会发请求。</text>
    </view>

    <!-- ASR 整段 -->
    <view class="card">
      <view class="group-head">
        <view class="dot green" />
        <text class="title">ASR 整段识别</text>
        <text class="group-tag">POST /asr</text>
      </view>
      <view class="divider" />
      <RecorderButton
        :busy="asrBusy"
        label="按住说英文"
        hint="松开后上传整段录音（mp3），识别准确率最高"
        @recorded="onRecorded"
      />
      <view class="btn-row">
        <button class="btn btn-plain btn-sm" :disabled="!clip" @click="playClip">播放我的录音</button>
        <button class="btn btn-plain btn-sm" :disabled="!clip || asrBusy" @click="runAsr">重新识别</button>
      </view>

      <view v-if="asr" class="result-box">
        <text class="result-title">识别结果</text>
        <text class="result-main">{{ asr.text || '（空）' }}</text>
        <text class="sub">
          音频 {{ asr.duration.toFixed(2) }} s · 耗时 {{ asr.elapsed.toFixed(2) }} s ·
          RTF {{ asr.rtf.toFixed(2) }} · 语言 {{ asr.language || '—' }}
        </text>
      </view>

      <view class="divider" />
      <text class="set-label">手动输入兜底（ASR 失败时）</text>
      <textarea v-model="manualText" class="input manual-input" maxlength="-1" placeholder="听不清 / 识别失败时，手动输入听到的英文" />
      <button class="btn btn-plain btn-sm manual-btn" :disabled="!manualText.trim()" @click="useManual">
        采用手动文本
      </button>
    </view>

    <!-- 流式 ASR -->
    <view class="card">
      <view class="group-head">
        <view class="dot purple" />
        <text class="title">ASR 流式识别</text>
        <text class="group-tag">WS /asr/ws</text>
      </view>
      <view class="divider" />
      <text class="sub note">
        16 kHz 单声道 PCM16，每 100 ms 一帧（3200 字节）；结束发 eof，服务端补静音 flush 尾音。
        {{ liveSupported ? '本机支持边录边传。' : '本机不支持边录边传，将先录音再按帧上传（协议一致）。' }}
      </text>

      <view class="btn-row">
        <button
          v-if="streamMode === 'idle'"
          class="btn btn-sm"
          :disabled="!ready || streamBusy || !recordAvailable()"
          @click="startStream"
        >开始{{ liveSupported ? '边录边传' : '录音' }}</button>
        <button
          v-else
          class="btn btn-danger btn-sm"
          :disabled="streamBusy"
          @click="stopStream"
        >{{ streamMode === 'live' ? '结束并收尾' : '结束并识别' }}</button>
        <button v-if="streamMode === 'live'" class="btn btn-plain btn-sm" @click="abortStream">中断</button>
      </view>

      <text v-if="streamStatus" class="sub note">{{ streamStatus }}</text>
      <view class="stream-box">
        <text class="result-main">{{ streamText || '（还没有识别文本）' }}</text>
        <text class="sub">已确认 {{ streamState.finals.length }} 句 · 消息 {{ streamState.events }} 条 · 已发 {{ streamFrames }} 帧</text>
      </view>
      <view v-if="streamState.finals.length" class="finals">
        <text v-for="(f, i) in streamState.finals" :key="i" class="final-line">{{ i + 1 }}. {{ f }}</text>
      </view>
    </view>

    <!-- 异常分支 -->
    <view class="card">
      <view class="group-head">
        <view class="dot cyan" />
        <text class="title">异常自查</text>
      </view>
      <view class="divider" />
      <view class="btn-row">
        <button class="btn btn-plain btn-sm" :disabled="!ready || busy !== ''" @click="testAuthFail">
          模拟 Token 失效（401）
        </button>
        <button class="btn btn-plain btn-sm" @click="showErrorTable">错误提示对照</button>
      </view>
      <text class="sub note">
        401 直接提示「语音服务鉴权失败」且不重试；429 / 5xx 指数退避最多 2 次；
        400 / 413 提示文本或音频过长；503 提示服务未就绪。录音权限被拒会提示到系统设置开启。
      </text>
    </view>

    <!-- 结果输出 -->
    <view class="card">
      <view class="group-head">
        <view class="dot green" />
        <text class="title">最近结果</text>
        <text class="group-tag" @click="clearLines">清空</text>
      </view>
      <view class="divider" />
      <text v-for="(l, i) in lines" :key="i" class="log-line">{{ l }}</text>
      <text v-if="!lines.length" class="sub">上面的操作结果会显示在这里。</text>
    </view>

    <view class="version">语音服务联调页 · 只在本机使用</view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onUnload } from '@dcloudio/uni-app'
import RecorderButton from '@/components/RecorderButton.vue'
import { ensurePermission } from '@/utils/permission'
import { errText, logger } from '@/utils/log'
import { formatBytes } from '@/services/tts-cache'
import {
  clearSherpaCache,
  emptyStreamState,
  livePcmAvailable,
  pcmFromBase64,
  probeSherpa,
  recognizeSherpaFile,
  recordAvailable,
  sherpaCacheStats,
  sherpaHttpMessage,
  sherpaTarget,
  SHERPA_CACHE_LIMIT_BYTES,
  SHERPA_CACHE_TTL_MS,
  speakSherpa,
  startLiveSherpaStream,
  startRecording,
  stopRecording,
  stopSherpaPlayback,
  streamDisplay,
  streamSherpaPcm,
} from '@/services'
import type {
  LiveStreamController,
  RecordResult,
  SherpaAsrText,
  SherpaHealth,
  SherpaStreamState,
  SherpaVoice,
} from '@/services'

const target = sherpaTarget()
const ready = computed(() => target.ready)
const base = target.base
const maxChars = 2000

function toast(title: string) {
  uni.showToast({ title, icon: 'none', duration: 2600 })
}

function fail(e: unknown) {
  const msg = errText(e) || '操作失败'
  logger.warn('speech.page.fail', { msg })
  toast(msg)
  pushLine(`❌ ${msg}`)
}

const lines = ref<string[]>([])
function pushLine(line: string) {
  lines.value = [...lines.value.slice(-11), line]
}
function clearLines() { lines.value = [] }

/* ---------------- 服务探测 / 缓存 ---------------- */

const health = ref<SherpaHealth | null>(null)
const voices = ref<SherpaVoice[]>([])
const voiceId = ref('lessac')
const busy = ref<'' | 'probe' | 'tts' | 'cache'>('')
const cacheText = ref(`${Math.round(SHERPA_CACHE_LIMIT_BYTES / 1048576)} MB 上限`)

async function refreshCache() {
  const s = await sherpaCacheStats()
  cacheText.value = `${s.count} 条 / ${formatBytes(s.bytes)}`
}

const voiceIndex = computed(() => {
  const i = voices.value.findIndex((v) => v.id === voiceId.value)
  return i >= 0 ? i : 0
})
const voiceLabels = computed(() => (voices.value.length
  ? voices.value.map((v) => `${v.id} · ${v.name}`)
  : ['（请先检测服务获取音色）']))
const voiceLabel = computed(() => {
  const v = voices.value.find((x) => x.id === voiceId.value)
  return v ? `${v.id} · ${v.name}` : voiceId.value
})

function onVoiceChange(e: { detail: { value: number } }) {
  const v = voices.value[e.detail.value]
  if (v) voiceId.value = v.id
}

const speedOptions = [0.75, 0.85, 1, 1.25, 1.5]
const speedLabels = speedOptions.map((v) => `${v.toFixed(2)}×`)
const speedIndex = ref(2)
const speed = computed(() => speedOptions[speedIndex.value])
function onSpeedChange(e: { detail: { value: number } }) { speedIndex.value = e.detail.value }

const formatIndex = ref(0)
const fmt = computed<'mp3' | 'wav'>(() => (formatIndex.value === 1 ? 'wav' : 'mp3'))
function onFormatChange(e: { detail: { value: number } }) { formatIndex.value = e.detail.value }

async function probe() {
  if (!ready.value) { toast('未注入语音服务 Token，请先配置 .env.local'); return }
  busy.value = 'probe'
  try {
    const r = await probeSherpa()
    health.value = r.health
    voices.value = r.voices
    if (!r.voices.some((v) => v.id === voiceId.value) && r.voices[0]) voiceId.value = r.voices[0].id
    await refreshCache()
    pushLine(`✅ 服务正常 · 音色 ${r.voices.length} 个 · TTS ${(r.health.tts || []).join('/') || '—'} · 流式 ${r.health.streaming_asr ? '可用' : '不可用'}`)
  } catch (e) {
    fail(e)
  } finally {
    busy.value = ''
  }
}

function onClearCache() {
  uni.showModal({
    title: '清空语音测试缓存',
    content: '只删除本页合成的临时音频（24 小时 / 100 MB 上限），不影响词库朗读缓存。',
    success: async (r) => {
      if (!r.confirm) return
      try {
        const n = await clearSherpaCache()
        await refreshCache()
        pushLine(`已清空本机语音缓存 ${n} 条`)
      } catch (e) { fail(e) }
    },
  })
}

async function checkMic() {
  const ok = await ensurePermission('record')
  if (ok) {
    pushLine('✅ 麦克风权限已获得')
    return
  }
  pushLine('❌ 麦克风权限被拒绝')
  uni.showModal({
    title: '需要麦克风权限',
    content: '请到系统设置 → 应用权限 → 麦克风，允许「橙子英语」使用麦克风后重试。',
    showCancel: false,
  })
}

/* ---------------- TTS ---------------- */

const ttsText = ref('Hello, welcome to the app. This is a test of the self-hosted speech service.')

function cacheOf(r: { segments: Array<{ cache: string }> }): string {
  const hit = r.segments.filter((s) => s.cache === 'hit').length
  const miss = r.segments.filter((s) => s.cache === 'miss').length
  if (!hit && !miss) return '未知'
  return hit ? `hit ×${hit}` : `miss ×${miss}`
}

async function ttsPlay() {
  if (!ready.value) { toast('未注入语音服务 Token'); return }
  busy.value = 'tts'
  try {
    const r = await speakSherpa(ttsText.value, {
      voice: voiceId.value, speed: speed.value, format: fmt.value, volume: 100,
    })
    const local = r.segments.filter((s) => s.localHit).length
    pushLine(`✅ 朗读完成 · ${r.segments.length} 段 · ${(r.totalBytes / 1024).toFixed(1)} KB · ${r.elapsedMs} ms · 服务端 X-Cache ${cacheOf(r)} · 本地命中 ${local}/${r.segments.length}`)
  } catch (e) {
    fail(e)
  } finally {
    busy.value = ''
  }
}

async function ttsTwice() {
  if (!ready.value) { toast('未注入语音服务 Token'); return }
  busy.value = 'cache'
  const opts = {
    voice: voiceId.value, speed: speed.value, format: fmt.value,
    play: false, useLocalCache: false,
  } as const
  try {
    const a = await speakSherpa(ttsText.value, opts)
    const b = await speakSherpa(ttsText.value, opts)
    pushLine(`第 1 次：X-Cache ${cacheOf(a)} · ${a.elapsedMs} ms · ${(a.totalBytes / 1024).toFixed(1)} KB`)
    pushLine(`第 2 次：X-Cache ${cacheOf(b)} · ${b.elapsedMs} ms · ${(b.totalBytes / 1024).toFixed(1)} KB`)
    if (b.segments.some((s) => s.cache === 'hit')) {
      pushLine(`✅ 第 2 次命中服务端缓存，快 ${Math.max(0, a.elapsedMs - b.elapsedMs)} ms`)
    } else {
      pushLine('⚠️ 第 2 次未见 X-Cache: hit，请确认服务端缓存已开启')
    }
  } catch (e) {
    fail(e)
  } finally {
    busy.value = ''
  }
}

function stopTts() {
  stopSherpaPlayback()
  pushLine('已停止播放')
}

async function testAuthFail() {
  if (!ready.value) { toast('未注入语音服务 Token'); return }
  busy.value = 'tts'
  try {
    await speakSherpa('Hello.', {
      voice: voiceId.value, speed: 1, play: false, useLocalCache: false, token: 'invalid-token-for-test',
    })
    pushLine('⚠️ 预期 401，但请求成功了：请确认服务端鉴权是否开启')
  } catch (e) {
    pushLine(`401 分支：${errText(e) || '未知错误'}`)
  } finally {
    busy.value = ''
  }
}

function showErrorTable() {
  const rows = [
    [400, 'tts'], [413, 'asr'], [401, 'meta'], [429, 'meta'], [503, 'meta'],
  ] as const
  for (const [code, kind] of rows) pushLine(`HTTP ${code} → ${sherpaHttpMessage(code, kind)}`)
}

/* ---------------- ASR 整段 ---------------- */

const clip = ref<{ base64: string; path: string } | null>(null)
const asr = ref<SherpaAsrText | null>(null)
const manualText = ref('')
const asrBusy = ref(false)
let clipCtx: ReturnType<typeof uni.createInnerAudioContext> | null = null

function onRecorded(c: { base64: string; path: string }) {
  clip.value = c
  void runAsr()
}

async function runAsr() {
  if (!clip.value) return
  if (!ready.value) { toast('未注入语音服务 Token'); return }
  asrBusy.value = true
  try {
    const r = await recognizeSherpaFile(clip.value.path)
    asr.value = r
    pushLine(`✅ /asr "${r.text}" · ${r.duration.toFixed(2)}s · RTF ${r.rtf.toFixed(2)}`)
  } catch (e) {
    fail(e)
  } finally {
    asrBusy.value = false
  }
}

function playClip() {
  if (!clip.value) return
  try { clipCtx?.stop(); clipCtx?.destroy() } catch (_) { /* ignore */ }
  clipCtx = uni.createInnerAudioContext()
  clipCtx.src = clip.value.path
  clipCtx.play()
}

function useManual() {
  const text = manualText.value.trim()
  if (!text) return
  asr.value = { text, duration: 0, elapsed: 0, rtf: 0, language: 'manual' }
  pushLine(`已采用手动文本：${text}`)
}

/* ---------------- 流式 ASR ---------------- */

const liveSupported = livePcmAvailable()
const streamMode = ref<'idle' | 'live' | 'clip'>('idle')
const streamState = ref<SherpaStreamState>(emptyStreamState())
const streamStatus = ref('')
const streamFrames = ref(0)
const streamBusy = ref(false)
const streamText = computed(() => streamDisplay(streamState.value))
let liveCtrl: LiveStreamController | null = null
let framesTimer: ReturnType<typeof setInterval> | null = null
let clipTimer: ReturnType<typeof setTimeout> | null = null
let liveWatchdog: ReturnType<typeof setTimeout> | null = null

function updateState(s: SherpaStreamState) {
  streamState.value = { finals: [...s.finals], partial: s.partial, events: s.events }
}

const streamHandlers = {
  onState: updateState,
  onFinal: (s: SherpaStreamState) => {
    const last = s.finals[s.finals.length - 1]
    if (last) pushLine(`final：${last}`)
  },
  onStatus: (t: string) => { streamStatus.value = t },
}

function clearStreamTimers() {
  if (framesTimer) { clearInterval(framesTimer); framesTimer = null }
  if (clipTimer) { clearTimeout(clipTimer); clipTimer = null }
  if (liveWatchdog) { clearTimeout(liveWatchdog); liveWatchdog = null }
}

function startClipRecording() {
  try {
    startRecording({ format: 'PCM', durationMs: 60000 })
    streamMode.value = 'clip'
    streamStatus.value = '录音中…说完点「结束并识别」（最长 60 秒）'
    clipTimer = setTimeout(() => { void stopStream() }, 61000)
  } catch (e) {
    streamMode.value = 'idle'
    fail(e)
  }
}

async function startStream() {
  if (!ready.value) { toast('未注入语音服务 Token'); return }
  if (!recordAvailable()) {
    toast('当前环境不支持录音，请在 APK 真机测试')
    return
  }
  const ok = await ensurePermission('record')
  if (!ok) { await checkMic(); return }
  streamState.value = emptyStreamState()
  streamFrames.value = 0
  streamStatus.value = ''
  streamBusy.value = false
  clearStreamTimers()

  if (liveSupported) {
    try {
      liveCtrl = startLiveSherpaStream(streamHandlers)
      streamMode.value = 'live'
      framesTimer = setInterval(() => {
        if (!liveCtrl) return
        streamFrames.value = liveCtrl.frames()
        if (streamFrames.value > 0 && liveWatchdog) { clearTimeout(liveWatchdog); liveWatchdog = null }
      }, 500)
      // 保底：2.5 秒还没采到一帧，说明 Native.js AudioRecord 被 ROM 限制，自动退回录完再传
      liveWatchdog = setTimeout(() => {
        if (streamMode.value !== 'live' || !liveCtrl) return
        if (liveCtrl.frames() > 0) return
        pushLine('边录边传 2.5 秒没采到音频，自动改用录音后上传')
        liveCtrl.abort()
        liveCtrl = null
        clearStreamTimers()
        startClipRecording()
      }, 2500)
      return
    } catch (e) {
      liveCtrl = null
      pushLine(`边录边传不可用：${errText(e) || '未知原因'}，改用录音后上传`)
    }
  }

  startClipRecording()
}

async function stopStream() {
  clearStreamTimers()
  if (streamMode.value === 'live' && liveCtrl) {
    const ctrl = liveCtrl
    liveCtrl = null
    streamBusy.value = true
    streamStatus.value = '结束录音，等待服务端 flush 尾音…'
    try {
      const r = await ctrl.stop()
      updateState(r.state)
      streamFrames.value = r.frames
      pushLine(`✅ 流式完成 · ${r.state.finals.length} 句 · ${r.frames} 帧 · ${r.elapsedMs} ms`)
      streamStatus.value = '已完成'
    } catch (e) {
      fail(e)
      streamStatus.value = '已中断'
    } finally {
      streamBusy.value = false
      streamMode.value = 'idle'
    }
    return
  }

  if (streamMode.value !== 'clip') return
  streamMode.value = 'idle'
  streamBusy.value = true
  try {
    const rec: RecordResult = await stopRecording()
    const pcm = pcmFromBase64(rec.base64)
    streamStatus.value = `已录 ${(pcm.length / 1024).toFixed(0)} KB，按 100 ms 一帧上传…`
    const r = await streamSherpaPcm(pcm, streamHandlers)
    updateState(r.state)
    streamFrames.value = r.frames
    pushLine(`✅ 流式完成 · ${r.state.finals.length} 句 · ${r.frames} 帧 · ${r.elapsedMs} ms`)
    streamStatus.value = '已完成'
  } catch (e) {
    fail(e)
    streamStatus.value = '识别失败，可改用上面的整段识别'
  } finally {
    streamBusy.value = false
  }
}

function abortStream() {
  clearStreamTimers()
  if (liveCtrl) { liveCtrl.abort(); liveCtrl = null }
  streamMode.value = 'idle'
  streamStatus.value = '已中断'
  pushLine('已中断流式识别')
}

onUnload(() => {
  clearStreamTimers()
  if (liveCtrl) { liveCtrl.abort(); liveCtrl = null }
  stopSherpaPlayback()
  try { clipCtx?.stop(); clipCtx?.destroy() } catch (_) { /* ignore */ }
  clipCtx = null
  if (streamMode.value === 'clip') void stopRecording().catch(() => { /* 页面已离开，忽略 */ })
})

void refreshCache()
logger.debug('speech.page.open', { ready: ready.value, live: liveSupported, ttlH: Math.round(SHERPA_CACHE_TTL_MS / 3600000) })
</script>

<style scoped>
.speech-page { padding-bottom: 40rpx; }
.group-head { display: flex; align-items: center; gap: 14rpx; }
.dot { width: 14rpx; height: 14rpx; border-radius: 50%; }
.dot.blue { background: #f97316; }
.dot.green { background: #10b981; }
.dot.orange { background: #f59e0b; }
.dot.purple { background: #8b5cf6; }
.dot.cyan { background: #0ea5e9; }
.group-tag { margin-left: auto; font-size: 20rpx; color: var(--elr-muted); background: #f3f5fb; border-radius: 999rpx; padding: 3rpx 12rpx; }
.note { display: block; margin-top: 10rpx; line-height: 1.6; }

.status-row { display: flex; flex-wrap: wrap; gap: 12rpx; margin-top: 16rpx; }
.status-chip { font-size: 21rpx; border-radius: 999rpx; padding: 5rpx 16rpx; background: #f3f5fb; color: #5b6478; }
.status-chip.ok { background: #e9f9ef; color: #15803d; }
.status-chip.warn { background: #fef3c7; color: #b45309; }
.warn-box {
  display: block; margin-top: 16rpx; padding: 16rpx 20rpx; line-height: 1.65;
  background: #fff7e6; border: 1rpx solid #fde3b3; border-radius: 14rpx;
  font-size: 22rpx; color: #92400e;
}

.btn-row { display: flex; flex-wrap: wrap; gap: 16rpx; margin-top: 20rpx; }
.btn-row .btn { flex: 1; min-width: 200rpx; }
.btn[disabled] { opacity: .5; }

.set-row { display: flex; align-items: center; justify-content: space-between; min-height: 84rpx; gap: 20rpx; }
.set-label { font-size: 27rpx; }
.set-value { font-size: 25rpx; color: var(--elr-primary-dark); max-width: 420rpx; text-align: right; }
.tts-input { height: 200rpx; margin-top: 18rpx; }
.manual-input { height: 140rpx; margin-top: 12rpx; }
.manual-btn { margin-top: 16rpx; width: 100%; }

.result-box, .stream-box {
  margin-top: 20rpx; padding: 20rpx; background: #faf7f4; border-radius: 16rpx;
}
.result-title { display: block; font-size: 22rpx; color: var(--elr-muted); margin-bottom: 8rpx; }
.result-main { display: block; font-size: 27rpx; line-height: 1.7; color: var(--elr-text); word-break: break-word; }

.finals { margin-top: 16rpx; }
.final-line { display: block; font-size: 24rpx; line-height: 1.8; color: #475069; }
.log-line { display: block; font-size: 23rpx; line-height: 1.75; color: #475069; word-break: break-all; }
.version { text-align: center; font-size: 21rpx; color: #b3bacb; padding: 20rpx 0 10rpx; }
</style>
