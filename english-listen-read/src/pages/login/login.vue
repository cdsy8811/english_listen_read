<template>
  <view class="page login-page">
    <view class="brand">
      <view class="brand-mark">Aa</view>
      <view class="brand-copy">
        <text class="brand-title">橙子英语</text>
        <text class="brand-sub">登录后成绩自动备份到云端</text>
      </view>
    </view>

    <view class="card form-card">
      <view class="tabs">
        <view class="tab" :class="{ active: mode === 'login' }" @click="switchMode('login')">登录</view>
        <view class="tab" :class="{ active: mode === 'register' }" @click="switchMode('register')">注册</view>
      </view>

      <view class="field">
        <text class="label">账号</text>
        <input
          v-model="username"
          class="input"
          placeholder="2-64 位字母、数字或 _ . -"
          :maxlength="64"
          :disabled="auth.busy"
        />
      </view>

      <view class="field">
        <text class="label">密码</text>
        <input
          v-model="password"
          class="input"
          password
          placeholder="至少 8 位"
          :maxlength="64"
          :disabled="auth.busy"
        />
      </view>

      <view v-if="prefilled" class="prefill">
        <text class="prefill-text">已预填测试账号，可直接点登录</text>
        <text class="prefill-clear" @click="clearPrefill">清空</text>
      </view>

      <template v-if="mode === 'register'">
        <view class="field">
          <text class="label">昵称（可选）</text>
          <input
            v-model="nickname"
            class="input"
            placeholder="显示在「我的」页"
            :maxlength="64"
            :disabled="auth.busy"
          />
        </view>
        <view class="field">
          <text class="label">邀请码（服务端未开启可留空）</text>
          <input
            v-model="inviteCode"
            class="input"
            placeholder="填写管理员提供的邀请码"
            :maxlength="64"
            :disabled="auth.busy"
          />
        </view>
      </template>

      <text v-if="error" class="error">{{ error }}</text>
      <text v-if="errorDetail" class="error-detail">{{ errorDetail }}</text>

      <button class="btn submit" :disabled="auth.busy || !canSubmit" @click="submit">
        {{ auth.busy ? '请稍候…' : (mode === 'login' ? '登录并同步' : '注册并登录') }}
      </button>

      <text class="hint">
        {{ mode === 'login'
          ? '首次使用请先注册；账号仅用于同步你自己的学习数据。'
          : '注册成功会自动登录，并把本机已有学习记录合并到该账号。' }}
      </text>
    </view>

    <view class="server" @click="runProbe">
      <text class="server-dot" :class="probeClass" />
      <text class="server-text">{{ serverText }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import { useAuthStore } from '@/store/auth'
import { cloudBase, cloudErrorDetail, probeCloud, type CloudProbe } from '@/api/cloud'
import { logger } from '@/utils/log'
import { TEST_ACCOUNT_SUGGESTION } from '@/utils/test-account'
import { ensurePrivacyNotice } from '@/utils/privacy'

type Mode = 'login' | 'register'

const auth = useAuthStore()
const mode = ref<Mode>('login')
const username = ref(TEST_ACCOUNT_SUGGESTION?.username || '')
const password = ref(TEST_ACCOUNT_SUGGESTION?.password || '')
const prefilled = ref(Boolean(TEST_ACCOUNT_SUGGESTION))
const nickname = ref('')
const inviteCode = ref('')
const error = ref('')
const errorDetail = ref('')
const probe = ref<CloudProbe | null>(null)
const probing = ref(false)

onLoad(() => {
  auth.load()
  if (auth.loggedIn) {
    uni.reLaunch({ url: '/pages/index/index' })
    return
  }
  // 注册 / 登录会把账号与学习数据发到自建服务器，先展示一次隐私说明。
  void ensurePrivacyNotice()
  // 先把「能不能连上云端」测出来，失败时直接显示原因，不用等点登录。
  void runProbe()
})

const serverLabel = computed(() => {
  const base = cloudBase()
  return /^https?:/i.test(base) ? base.replace(/^https?:\/\//, '').replace(/\/api\/v1$/, '') : 'en.hcplus.cn'
})

const probeClass = computed(() => {
  if (probing.value) return 'idle'
  if (!probe.value) return 'idle'
  return probe.value.ok ? 'ok' : 'bad'
})

const serverText = computed(() => {
  const host = serverLabel.value
  if (probing.value) return `云端：${host} · 检测中…`
  const p = probe.value
  if (!p) return `云端：${host} · 点此重试`
  if (p.ok) return `云端：${host} · 连通 ${p.ms}ms`
  const why = (p.detail || '').slice(0, 60)
  return `云端：${host} · 不通${why ? `（${why}）` : ''}，点此重试`
})

async function runProbe() {
  if (probing.value) return
  probing.value = true
  try {
    probe.value = await probeCloud()
  } finally {
    probing.value = false
  }
}

const canSubmit = computed(() => {
  if (username.value.trim().length < 2) return false
  if (password.value.length < 8) return false
  return true
})

function switchMode(next: Mode) {
  mode.value = next
  error.value = ''
}

function clearPrefill() {
  username.value = ''
  password.value = ''
  prefilled.value = false
}

async function submit() {
  if (!canSubmit.value || auth.busy) return
  error.value = ''
  errorDetail.value = ''
  logger.info('auth.submit', { mode: mode.value, username: username.value.trim() })
  try {
    if (mode.value === 'login') {
      await auth.login(username.value, password.value)
      uni.showToast({ title: '登录成功', icon: 'success' })
    } else {
      await auth.register({
        username: username.value,
        password: password.value,
        nickname: nickname.value,
        inviteCode: inviteCode.value,
      })
      uni.showToast({ title: '注册成功', icon: 'success' })
    }
    setTimeout(() => {
      uni.reLaunch({ url: '/pages/index/index' })
    }, 300)
  } catch (e) {
    error.value = (e as Error)?.message || '操作失败，请重试'
    const detail = cloudErrorDetail(e)
    errorDetail.value = detail && detail !== error.value ? detail : ''
    logger.warn('auth.fail', { mode: mode.value, msg: error.value, detail })
  }
}
</script>

<style scoped>
.login-page {
  min-height: 100vh;
  padding: 80rpx 40rpx calc(40rpx + env(safe-area-inset-bottom));
  background: linear-gradient(170deg, #fff7ed 0%, #fdf7f2 46%, #ffffff 100%);
  display: flex;
  flex-direction: column;
}

.brand { display: flex; align-items: center; gap: 24rpx; margin: 40rpx 8rpx 56rpx; }
.brand-mark {
  width: 108rpx; height: 108rpx; border-radius: 32rpx;
  background: linear-gradient(140deg, #fb923c, #f97316 60%, #ea580c);
  color: #fff; font-size: 40rpx; font-weight: 700; font-style: italic;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 16rpx 36rpx rgba(249, 115, 22, .28);
}
.brand-copy { display: flex; flex-direction: column; }
.brand-title { font-size: 44rpx; font-weight: 700; color: var(--elr-text); }
.brand-sub { font-size: 24rpx; color: var(--elr-muted); margin-top: 8rpx; }

.form-card { padding: 12rpx 34rpx 34rpx; }

.tabs { display: flex; gap: 12rpx; padding: 16rpx 0 28rpx; }
.tab {
  flex: 1; text-align: center; padding: 18rpx 0; border-radius: 999rpx;
  font-size: 28rpx; color: var(--elr-muted); background: #faf4ee;
}
.tab.active { color: #fff; background: var(--elr-primary); font-weight: 600; }

.field { margin-bottom: 26rpx; }
.label { display: block; font-size: 24rpx; color: var(--elr-muted); margin: 0 4rpx 10rpx; }
.input {
  width: 100%; height: 88rpx; padding: 0 26rpx; border-radius: 20rpx;
  background: #faf7f4; border: 1rpx solid #f0e6db; font-size: 30rpx;
}
.input:focus { border-color: var(--elr-primary); }

.error { display: block; color: var(--elr-err); font-size: 24rpx; margin: 4rpx 4rpx 18rpx; }
.error-detail { display: block; color: #9aa3b2; font-size: 20rpx; line-height: 1.5; margin: -10rpx 4rpx 18rpx; word-break: break-all; }

.prefill {
  display: flex; align-items: center; justify-content: space-between; gap: 16rpx;
  margin: -8rpx 4rpx 22rpx; padding: 14rpx 20rpx; border-radius: 16rpx;
  background: #fff7ed; border: 1rpx solid #fed7aa;
}
.prefill-text { flex: 1; font-size: 22rpx; line-height: 1.5; color: #c2410c; }
.prefill-clear { font-size: 22rpx; color: var(--elr-primary); text-decoration: underline; }

.submit { width: 100%; height: 92rpx; font-size: 31rpx; margin-top: 10rpx; }
.submit[disabled] { opacity: .5; }

.hint { display: block; margin-top: 22rpx; font-size: 22rpx; line-height: 1.6; color: var(--elr-muted); text-align: center; }

.server { margin-top: auto; padding: 50rpx 24rpx 0; display: flex; align-items: center; justify-content: center; gap: 10rpx; }
.server-dot { flex: none; width: 12rpx; height: 12rpx; border-radius: 50%; background: #cbd5e1; }
.server-dot.ok { background: #22c55e; }
.server-dot.bad { background: #ef4444; }
.server-text { font-size: 22rpx; color: #b3bacb; text-align: center; line-height: 1.5; word-break: break-all; }
</style>
