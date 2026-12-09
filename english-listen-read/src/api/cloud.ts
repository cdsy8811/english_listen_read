/**
 * 橙子英语云端 API 客户端（/api/v1）。
 *
 * - 地址是公开配置，不是密钥；默认 https://en.hcplus.cn/api/v1；
 * - 只走 uni.request（App 原生网络栈，不受 CORS 限制）；
 * - H5 开发预览走 vite 同源代理 /__dev/cloud，避免浏览器 CORS；
 * - 日志只记录路径 / 状态码，绝不打印 token 或 Authorization。
 */
import { logger, errText } from '../utils/log.ts'
import { publicConfig } from './runtime-config.ts'
import { expireSession, loadSession } from '../services/session.ts'

const FALLBACK_BASE = 'https://en.hcplus.cn/api/v1'

export class CloudApiError extends Error {
  readonly code: number
  readonly status: number
  readonly retryable: boolean
  /** 给排障看的原始错误（如 request:fail ...），只进日志 / 小字提示，不当主文案。 */
  readonly detail: string

  constructor(message: string, code = 1000, status = 0, retryable = false, detail = '') {
    super(message)
    this.name = 'CloudApiError'
    this.code = code
    this.status = status
    this.retryable = retryable
    this.detail = detail
  }
}

/** 排障用：取 CloudApiError 的原始 detail（errMsg / 服务端 msg），非云错误返回空串。 */
export function cloudErrorDetail(e: unknown): string {
  return e instanceof CloudApiError ? e.detail : ''
}

/**
 * 云端根地址。只有 **H5 开发预览** 才能用同源代理 `/__dev/cloud`；
 * App（含 app-harmony）、小程序等原生运行时必须拿绝对 http(s) 地址，
 * 否则原生网络层会收到相对路径并报 `URL error`（鸿蒙实机 2026-11-24 复现）。
 */
export function cloudBase(): string {
  // #ifdef H5
  if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) return '/__dev/cloud'
  // #endif
  const raw = (publicConfig('CLOUD_BASE_URL') || FALLBACK_BASE).trim()
  const base = /^https?:\/\//i.test(raw) ? raw : FALLBACK_BASE
  return base.replace(/\/+$/, '')
}

export interface CloudRequestOptions {
  method?: 'GET' | 'POST'
  data?: unknown
  timeout?: number
  /** 默认 true；登录 / 注册时也传 true 但不需要已有 token。 */
  auth?: boolean
}

interface UniResponse {
  statusCode: number
  data: unknown
  header: Record<string, string>
}

interface Envelope<T> {
  code: number
  msg: string
  data: T
  timestamp?: number
}

function requestOnce(url: string, o: Required<Pick<CloudRequestOptions, 'method' | 'timeout'>> & CloudRequestOptions, header: Record<string, string>): Promise<UniResponse> {
  return new Promise((resolve, reject) => {
    uni.request({
      url,
      method: o.method,
      data: o.data as never,
      header,
      timeout: o.timeout,
      dataType: 'json',
      success: (res) => resolve({
        statusCode: Number(res.statusCode) || 0,
        data: res.data,
        header: (res.header || {}) as Record<string, string>,
      }),
      fail: (err) => {
        const msg = (err as { errMsg?: string })?.errMsg || ''
        logger.warn('cloud.net.fail', { path: url.replace(/\?.*$/, ''), msg })
        reject(new CloudApiError('网络连接失败，请检查网络后重试', 0, 0, true, msg))
      },
    })
  })
}

/**
 * 调用云端接口，成功返回 data；失败抛 CloudApiError。
 * 401 / code=2000 会清登录态并广播 elr:auth-expired。
 */
export async function cloudRequest<T>(path: string, options: CloudRequestOptions = {}): Promise<T> {
  const method = options.method || 'GET'
  const timeout = options.timeout || 30000
  const url = `${cloudBase()}${path.startsWith('/') ? path : `/${path}`}`
  const header: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }

  if (options.auth !== false) {
    const session = loadSession()
    if (!session?.token) throw new CloudApiError('请先登录', 2000, 401, false)
    header.Authorization = `Bearer ${session.token}`
  }

  const t0 = Date.now()
  logger.debug('cloud.req', { method, path, timeout, base: cloudBase() })

  let res: UniResponse
  try {
    res = await requestOnce(url, { method, timeout, ...options }, header)
  } catch (e) {
    throw e instanceof CloudApiError ? e : new CloudApiError(errText(e), 0, 0, true)
  }

  let body: Envelope<T> | null = null
  if (typeof res.data === 'string') {
    try { body = JSON.parse(res.data) as Envelope<T> } catch (_) { body = null }
  } else if (res.data && typeof res.data === 'object') {
    body = res.data as Envelope<T>
  }

  const code = Number(body?.code ?? 0)
  const msg = String(body?.msg || '')
  logger.debug('cloud.res', { path, status: res.statusCode, code, ms: Date.now() - t0 })

  if (res.statusCode === 401 || code === 2000) {
    expireSession()
    throw new CloudApiError(msg || '登录已失效，请重新登录', 2000, 401, false)
  }
  if (!body || code !== 200) {
    const retryable = res.statusCode === 429 || res.statusCode >= 500 || res.statusCode === 0
    logger.warn('cloud.api.fail', { path, status: res.statusCode, code, msg })
    throw new CloudApiError(msg || `请求失败（${res.statusCode || '网络错误'}）`, code, res.statusCode, retryable, msg)
  }

  return body.data
}

export interface CloudMeta {
  name: string
  protocol_version: number
  server_time_ms: number
}

export function fetchMeta(): Promise<CloudMeta> {
  return cloudRequest<CloudMeta>('/meta', { auth: false, timeout: 10000 })
}

export interface CloudProbe {
  ok: boolean
  ms: number
  status?: number
  code?: number
  /** 失败原因：request:fail ... / HTTP 状态 / 业务 msg，用于真机排障。 */
  detail?: string
}

/**
 * 登录页的连通性自检：不需要登录态，只打一次 /meta。
 * 手机上排障时先看这一行，比"登录失败"有用得多；日志只记状态 / 耗时 / errMsg。
 */
export async function probeCloud(timeout = 8000): Promise<CloudProbe> {
  const t0 = Date.now()
  try {
    const meta = await cloudRequest<CloudMeta>('/meta', { auth: false, timeout })
    logger.info('cloud.probe.ok', { base: cloudBase(), ms: Date.now() - t0, server: String(meta?.name || '') })
    return { ok: true, ms: Date.now() - t0 }
  } catch (e) {
    const api = e instanceof CloudApiError ? e : null
    const probe: CloudProbe = {
      ok: false,
      ms: Date.now() - t0,
      status: api?.status,
      code: api?.code,
      detail: api?.detail || errText(e),
    }
    logger.warn('cloud.probe.fail', { base: cloudBase(), ...probe })
    return probe
  }
}
