/**
 * 音色目录：`GET /voices` 的结果缓存。
 *
 * 设置页的音色列表完全由服务端返回（id / name / lang / gender），不在前端写死 US / UK；
 * 列表按语言过滤后给英文、中文各一个选择器。缓存放 uni Storage，断网 / 服务暂不可用时
 * 仍能显示上次拉到的列表和已选音色。
 */
import { fetchVoices } from '../api/sherpa.ts'
import { sherpaReady } from '../api/runtime-config.ts'
import { errText } from '../utils/log.ts'
import type { SherpaVoice } from '../api/sherpa.ts'

const STORAGE_KEY = 'sherpa_voices_v1'

export interface VoiceCatalogResult {
  voices: SherpaVoice[]
  /** true = 用的是本地缓存 */
  fromCache: boolean
  /** 非空表示本次刷新失败的原因（有缓存时仍可继续用） */
  error: string
}

/** 读上次缓存的音色列表；损坏 / 没有都返回空数组。 */
export function cachedVoices(): SherpaVoice[] {
  try {
    const raw = uni.getStorageSync(STORAGE_KEY)
    if (!raw) return []
    const list = JSON.parse(String(raw)) as SherpaVoice[]
    return Array.isArray(list) ? list.filter((v) => v && typeof v.id === 'string') : []
  } catch (_) {
    return []
  }
}

/** 按语种过滤：中文看 zh，其它按英文处理。 */
export function voicesForLang(voices: SherpaVoice[], lang: 'zh' | 'en'): SherpaVoice[] {
  const re = lang === 'zh' ? /^zh/i : /^en/i
  return voices.filter((v) => re.test(String(v.lang || '')))
}

/**
 * 当前实际生效的音色 id：用户选过就用用户的；否则中文取第一个中文音色，
 * 英文按口音取 en-US / en-GB（都没有再退回列表第一个）。
 */
export function effectiveVoiceId(
  voices: SherpaVoice[], lang: 'zh' | 'en', chosen: string, accent?: 'US' | 'UK',
): string {
  const picked = String(chosen || '').trim()
  const list = voicesForLang(voices, lang)
  // 没有列表（离线 / 首次启动）时保留已保存的选择；有列表时只接受列表里存在的 id
  if (picked && (!list.length || list.some((v) => v.id === picked))) return picked
  if (!list.length) return picked
  if (lang === 'zh') return list[0].id
  const want = accent === 'UK' ? 'en-gb' : 'en-us'
  const byAccent = list.find((v) => String(v.lang || '').toLowerCase().startsWith(want))
  return (byAccent || list[0]).id
}

/** 设置页展示用：名称 + 语言 + 性别 + 引擎。 */
export function voiceLabel(v: SherpaVoice): string {
  const sex = v.gender === 'female' ? '女' : v.gender === 'male' ? '男' : ''
  const bits = [v.name || v.id, v.lang, sex, v.engine].filter((x) => !!x)
  return bits.join(' · ')
}

/**
 * 拉取音色列表：优先网络，失败退回缓存。需要 Token；没 Token 时直接用缓存。
 * 绝不把 Token 或完整响应写进日志。
 */
export async function loadVoiceCatalog(): Promise<VoiceCatalogResult> {
  const cached = cachedVoices()
  if (!sherpaReady()) {
    return { voices: cached, fromCache: cached.length > 0, error: '未注入语音服务 Token' }
  }
  try {
    const list = await fetchVoices()
    if (list.length) {
      try { uni.setStorageSync(STORAGE_KEY, JSON.stringify(list)) } catch (_) { /* 缓存失败不影响本次显示 */ }
      return { voices: list, fromCache: false, error: '' }
    }
    return { voices: cached, fromCache: true, error: '服务未返回音色列表' }
  } catch (e) {
    return { voices: cached, fromCache: cached.length > 0, error: errText(e) || '读取音色列表失败' }
  }
}
