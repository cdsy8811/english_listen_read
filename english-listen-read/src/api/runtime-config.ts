/**
 * 运行时配置入口：上层只通过这里拿配置，永远接触不到密钥明文。
 * 真实值来自构建期生成的 src/api/generated/credentials.ts（本地、gitignore、分片混淆）。
 */
import {
  CREDENTIALS_READY, MISSING_KEYS, PUBLIC_CONFIG, SHERPA_MISSING_KEYS, SHERPA_READY, reveal,
} from './generated/credentials.ts'

export type PublicKey = keyof typeof PUBLIC_CONFIG

export function credentialsReady(): boolean {
  return CREDENTIALS_READY
}

export function missingKeys(): string[] {
  return MISSING_KEYS
}

export function publicConfig(key: string): string {
  return PUBLIC_CONFIG[key] || ''
}

/** 敏感值按需取、用完即弃；不要长期保存在全局变量或打印。 */
export function secret(key: string): string {
  return reveal(key)
}

/* ---------------- 自建 Sherpa 语音服务（TTS / ASR） ---------------- */

/** 构建期是否注入了 SHERPA_TOKEN（与讯飞凭据相互独立，互不阻塞）。 */
export function sherpaReady(): boolean {
  // H5 开发预览：Token 只在 Node 侧，REST 走 /__dev/sherpa 同源代理
  // #ifdef H5
  return SHERPA_READY || Boolean(import.meta.env.DEV)
  // #endif
  // #ifndef H5
  return SHERPA_READY
  // #endif
}

export function sherpaMissingKeys(): string[] {
  return [...SHERPA_MISSING_KEYS]
}

/** 服务根地址，去掉结尾斜杠；产物里为空时退回官方默认地址（请求会因无 Token 直接提示）。 */
export function sherpaBase(): string {
  return (publicConfig('SHERPA_BASE_URL') || 'https://www.gxbgsx.com/sherpa').replace(/\/+$/, '')
}

/** Bearer Token：只在发请求时取一次，不常驻全局、不打印。 */
export function sherpaToken(): string {
  return secret('SHERPA_TOKEN')
}

/**
 * 登录页测试账号预填（可选）：值只来自 .env.local，构建期分片注入；
 * 未配置时返回 null，登录页保持空白。仓库里不出现账号密码明文。
 */
export function testAccountSuggestion(): { username: string; password: string } | null {
  const username = secret('TEST_ACCOUNT_USER')
  const password = secret('TEST_ACCOUNT_PASSWORD')
  return username && password ? { username, password } : null
}

export const ENDPOINTS = {
  maasBase: publicConfig('XFYUN_MAAS_BASE_URL'),
  maasModel: publicConfig('XFYUN_MAAS_MODEL') || 'spark-x2.6',
  ocrUrl: publicConfig('XFYUN_OCR_URL'),
  ocrSignHost: publicConfig('XFYUN_OCR_SIGN_HOST'),
}

/* ---------------- 自建 Sherpa 语音服务：主朗读 / 主识别 ---------------- */

/**
 * 音色映射。id 来自服务端 GET /voices；英文按设置里的口音开关选择，
 * 中文音色未配置时返回空串 —— 上层退回系统原生 TTS，而不是拿英文音色读中文。
 */
export function sherpaVoices(): { zh: string; us: string; uk: string } {
  return {
    zh: publicConfig('SHERPA_TTS_VOICE_ZH'),
    us: publicConfig('SHERPA_TTS_VOICE_US') || 'af_bella',
    uk: publicConfig('SHERPA_TTS_VOICE_UK') || 'bf_emma',
  }
}

export function appId(): string {
  return secret('XFYUN_APPID')
}
export function apiKey(): string {
  return secret('XFYUN_API_KEY')
}
export function apiSecret(): string {
  return secret('XFYUN_API_SECRET')
}
export function maasApiKey(): string {
  return secret('XFYUN_MAAS_API_KEY')
}

/** 给界面用的状态摘要（绝不含任何密钥值）。 */
export function configSummary(): { ready: boolean; missing: string[] } {
  return { ready: CREDENTIALS_READY, missing: [...MISSING_KEYS] }
}

/**
 * H5 开发预览是否可用本机代理跑云能力。
 * 浏览器包里没有任何密钥，识别 / 抽取由 `npm run dev:h5` 的 vite 中间件签名转发。
 */
export function devProxyAvailable(): boolean {
  // #ifdef APP-PLUS
  return false
  // #endif
  // #ifndef APP-PLUS
  return Boolean(import.meta.env.DEV)
  // #endif
}

/** 云能力是否可用（App 凭据就绪，或 H5 开发预览走了本机代理）。 */
export function cloudAvailable(): boolean {
  return CREDENTIALS_READY || devProxyAvailable()
}
