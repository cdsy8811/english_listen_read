/**
 * 登录态与设备标识：只读写本地 Storage，不发网络请求。
 * token 不打印、不写日志；换设备登录时服务端会吊销同设备旧 token。
 */
export interface CloudUser {
  id: number
  uuid: string
  username: string
  nickname: string
  status: number
  last_login_at?: string
  created_at?: string
}

export interface CloudSession {
  token: string
  user: CloudUser
  deviceId: string
}

const SESSION_KEY = 'elr-cloud-session'
const DEVICE_KEY = 'elr-device-id'

function storageGet(key: string): string {
  try {
    // #ifndef APP-PLUS
    if (typeof localStorage !== 'undefined') return String(localStorage.getItem(key) || '')
    // #endif
    return String(uni.getStorageSync(key) || '')
  } catch (_) {
    return ''
  }
}

function storageSet(key: string, value: string): void {
  try {
    // #ifndef APP-PLUS
    if (typeof localStorage !== 'undefined') { localStorage.setItem(key, value); return }
    // #endif
    uni.setStorageSync(key, value)
  } catch (_) { /* 预览 / 隐私模式忽略 */ }
}

function storageRemove(key: string): void {
  try {
    // #ifndef APP-PLUS
    if (typeof localStorage !== 'undefined') { localStorage.removeItem(key); return }
    // #endif
    uni.removeStorageSync(key)
  } catch (_) { /* ignore */ }
}

export function loadSession(): CloudSession | null {
  const raw = storageGet(SESSION_KEY)
  if (!raw) return null
  try {
    const s = JSON.parse(raw) as CloudSession
    if (!s?.token || !s?.user?.uuid) return null
    return { token: s.token, user: s.user, deviceId: s.deviceId || getDeviceId() }
  } catch (_) {
    return null
  }
}

export function saveSession(session: CloudSession): void {
  storageSet(SESSION_KEY, JSON.stringify(session))
}

export function clearSession(): void {
  storageRemove(SESSION_KEY)
}

/** 本机固定设备 id：登录时上报，用于服务端吊销同设备旧 token。 */
export function getDeviceId(): string {
  const saved = storageGet(DEVICE_KEY)
  if (saved) return saved
  const id = `and_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  storageSet(DEVICE_KEY, id)
  return id
}

export function getDeviceName(): string {
  try {
    const info = uni.getSystemInfoSync()
    return [info.brand, info.model].filter(Boolean).join(' ').slice(0, 64) || 'Android 设备'
  } catch (_) {
    return 'Android 设备'
  }
}

export function getPlatformName(): string {
  try {
    const info = uni.getSystemInfoSync()
    return String(info.platform || 'android').slice(0, 32)
  } catch (_) {
    return 'android'
  }
}

export function getAppVersion(): string {
  try {
    const info = uni.getSystemInfoSync()
    return String(info.appVersion || '1.0.0').slice(0, 32)
  } catch (_) {
    return '1.0.0'
  }
}

/** token 失效：只清登录态，不删本地数据；下次登录同一账号仍可继续用。 */
export function expireSession(): void {
  clearSession()
  try {
    if (typeof uni !== 'undefined') uni.$emit('elr:auth-expired')
  } catch (_) { /* ignore */ }
}
