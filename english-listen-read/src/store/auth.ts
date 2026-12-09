/**
 * 登录态：token / 用户信息 / 设备标识。
 * 只负责账号，不直接操作业务数据；首次登录的历史数据认领在 services/sync.ts。
 */
import { defineStore } from 'pinia'
import { cloudRequest } from '@/api/cloud'
import { clearUserData } from '@/utils/db'
import { errText, logger } from '@/utils/log'
import {
  clearSession, getAppVersion, getDeviceId, getDeviceName, getPlatformName,
  loadSession, saveSession, type CloudSession, type CloudUser,
} from '@/services/session'
import { claimLocalData, syncNow } from '@/services/sync'
import { useSettingsStore } from './settings'

interface AuthPayload {
  access_token: string
  token_type: string
  user: CloudUser
  sync?: { protocol_version?: number; cursor?: number }
  registered?: boolean
}

/** 账号切换后设置是账号数据，必须重新按当前库加载，不能沿用内存里的旧值。 */
async function reloadSettings(): Promise<void> {
  const settings = useSettingsStore()
  settings.loaded = false
  await settings.load()
}

function devicePayload(): Record<string, string> {
  return {
    device_id: getDeviceId(),
    device_name: getDeviceName(),
    platform: getPlatformName(),
    app_version: getAppVersion(),
  }
}

export const useAuthStore = defineStore('auth', {
  state: () => ({
    session: loadSession() as CloudSession | null,
    ready: false,
    busy: false,
  }),

  getters: {
    loggedIn: (s): boolean => Boolean(s.session?.token),
    user: (s): CloudUser | null => s.session?.user || null,
    displayName: (s): string => s.session?.user?.nickname || s.session?.user?.username || '',
    token: (s): string => s.session?.token || '',
  },

  actions: {
    load() {
      this.session = loadSession()
      this.ready = true
    },

    async accept(payload: AuthPayload): Promise<void> {
      if (!payload?.access_token || !payload.user?.uuid) {
        throw new Error('登录响应缺少 token')
      }
      // 换账号时清掉上一账号的本地业务数据；首次登录保留本机历史并登记待同步。
      await claimLocalData(payload.user.uuid)
      const session: CloudSession = {
        token: payload.access_token,
        user: payload.user,
        deviceId: getDeviceId(),
      }
      saveSession(session)
      this.session = session
      this.ready = true
      await reloadSettings()
    },

    async login(username: string, password: string): Promise<void> {
      this.busy = true
      logger.info('auth.login.start', {
        username: username.trim(),
        device: getDeviceId(),
        platform: getPlatformName(),
        appVersion: getAppVersion(),
      })
      try {
        const payload = await cloudRequest<AuthPayload>('/auth/login', {
          method: 'POST',
          auth: false,
          timeout: 20000,
          data: {
            username: username.trim(),
            password,
            ...devicePayload(),
          },
        })
        await this.accept(payload)
        logger.info('auth.login.ok', { username: payload.user.username, uuid: payload.user.uuid })
        void syncNow('login')
      } catch (e) {
        const api = e as { status?: number; code?: number }
        logger.warn('auth.login.fail', {
          username: username.trim(), msg: errText(e), status: api?.status, code: api?.code,
        })
        throw e
      } finally {
        this.busy = false
      }
    },

    async register(input: {
      username: string
      password: string
      nickname?: string
      inviteCode?: string
    }): Promise<void> {
      this.busy = true
      try {
        const payload = await cloudRequest<AuthPayload>('/auth/register', {
          method: 'POST',
          auth: false,
          timeout: 20000,
          data: {
            username: input.username.trim(),
            password: input.password,
            nickname: (input.nickname || '').trim(),
            invite_code: (input.inviteCode || '').trim(),
            ...devicePayload(),
          },
        })
        await this.accept(payload)
        void syncNow('register')
      } finally {
        this.busy = false
      }
    },

    async refresh(): Promise<void> {
      if (!this.loggedIn) return
      const data = await cloudRequest<{ user: CloudUser }>('/auth/me', { timeout: 15000 })
      if (!data?.user || !this.session) return
      this.session = { ...this.session, user: data.user }
      saveSession(this.session)
    },

    /**
     * 退出登录：先尽力同步一次，再清本机账号数据。
     * 网络失败也允许退出，但调用方应先提示「未同步数据会丢失」。
     */
    async logout(options: { sync?: boolean } = {}): Promise<void> {
      if (options.sync !== false) {
        try { await syncNow('logout') } catch (_) { /* 网络失败继续退出 */ }
      }
      try {
        if (this.loggedIn) await cloudRequest('/auth/logout', { method: 'POST', timeout: 10000 })
      } catch (_) { /* token 已失效也继续本地清理 */ }
      clearSession()
      await clearUserData()
      this.session = null
      await reloadSettings()
    },
  },
})
