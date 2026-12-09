<template>
  <view class="page mine-page">
    <view class="mine-hero">
      <view class="glow" />
      <view class="mine-avatar">{{ avatarText }}</view>
      <view class="mine-copy">
        <text class="mine-title">{{ auth.displayName || '我的' }}</text>
        <text class="mine-sub">{{ auth.user?.username ? '@' + auth.user.username : '未登录' }}</text>
      </view>
    </view>

    <view class="card sync-card">
      <view class="sync-row">
        <view class="sync-main">
          <text class="sync-title">云端同步</text>
          <text class="sync-sub">{{ syncText }}</text>
        </view>
        <button class="btn btn-sm btn-ghost" :disabled="syncing" @click="doSync">
          {{ syncing ? '同步中…' : '立即同步' }}
        </button>
      </view>
      <text class="sync-note">成绩、词库、跟读与设置会增量同步到 en.hcplus.cn，断网时先存本机。</text>
    </view>

    <view class="card menu-card">
      <view class="menu-item" @click="goRecords">
        <view class="menu-icon icon-brand">习</view>
        <view class="menu-main">
          <text class="menu-title">学习记录</text>
          <text class="menu-sub">每次练习 / 跟读的时长与成绩概况</text>
        </view>
        <text class="menu-arrow">›</text>
      </view>

      <view class="menu-item" @click="goDict">
        <view class="menu-icon icon-blue">词</view>
        <view class="menu-main">
          <text class="menu-title">电子词典</text>
          <text class="menu-sub">中英互查 · 音标例句 · 生词本</text>
        </view>
        <text class="menu-arrow">›</text>
      </view>

      <view class="menu-item" @click="goSettings">
        <view class="menu-icon icon-green">设</view>
        <view class="menu-main">
          <text class="menu-title">设置</text>
          <text class="menu-sub">语速、发音、推进与朗读缓存</text>
        </view>
        <text class="menu-arrow">›</text>
      </view>

      <view class="menu-item" @click="goAbout">
        <view class="menu-icon icon-violet">i</view>
        <view class="menu-main">
          <text class="menu-title">关于</text>
          <text class="menu-sub">版本与使用说明</text>
        </view>
        <text class="menu-arrow">›</text>
      </view>

      <view class="menu-item" @click="onLogout">
        <view class="menu-icon icon-rose">退</view>
        <view class="menu-main">
          <text class="menu-title">退出登录</text>
          <text class="menu-sub">清空本机该账号数据，下次登录从云端恢复</text>
        </view>
        <text class="menu-arrow">›</text>
      </view>

      <!-- iOS 不允许 App 自行退出，苹果审核也禁止，iOS 上不展示这一项 -->
      <view v-if="!isIos" class="menu-item" @click="onQuit">
        <view class="menu-icon icon-gray">关</view>
        <view class="menu-main">
          <text class="menu-title">关闭应用</text>
          <text class="menu-sub">不影响已保存的数据</text>
        </view>
        <text class="menu-arrow">›</text>
      </view>
    </view>

    <view class="footer-note">橙子英语 · v{{ version }}</view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { useAuthStore } from '@/store/auth'
import { autoSync, lastSyncedAt, syncNow } from '@/services/sync'
import { pendingCount } from '@/services/sync-store'

const auth = useAuthStore()
const version = ref('1.0.0')
const syncing = ref(false)
const lastAt = ref(0)
const pending = ref(0)

let isIos = false
try {
  const info = uni.getSystemInfoSync()
  if (info.appVersion) version.value = info.appVersion
  isIos = String(info.platform || '').toLowerCase() === 'ios'
} catch (_) { /* 预览环境忽略 */ }

const avatarText = computed(() => {
  const name = auth.displayName.trim()
  if (!name) return 'Aa'
  return name.slice(0, 2)
})

const syncText = computed(() => {
  const queued = pending.value
  if (syncing.value) return '正在与云端同步…'
  if (!lastAt.value && !queued) return '尚未同步'
  const when = lastAt.value ? formatTime(lastAt.value) : '—'
  return queued ? `上次 ${when} · 待上传 ${queued} 条` : `上次同步 ${when}`
})

function formatTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function refreshStatus() {
  const [at, p] = await Promise.all([lastSyncedAt(), pendingCount()])
  lastAt.value = at
  pending.value = p.queued + p.tombstones
}

async function doSync() {
  if (syncing.value) return
  syncing.value = true
  try {
    const r = await syncNow('mine')
    if (r.ok) {
      uni.showToast({ title: '同步完成', icon: 'success' })
    } else {
      uni.showToast({ title: r.reason || '同步失败', icon: 'none' })
    }
  } finally {
    syncing.value = false
    await refreshStatus()
  }
}

onShow(async () => {
  auth.load()
  if (!auth.loggedIn) {
    uni.reLaunch({ url: '/pages/login/login' })
    return
  }
  await refreshStatus()
  void autoSync('mine').then(refreshStatus)
})

function goRecords() { uni.navigateTo({ url: '/pages/records/records' }) }
function goDict() { uni.navigateTo({ url: '/pages/dict/dict' }) }
function goSettings() { uni.navigateTo({ url: '/pages/settings/settings' }) }
function goAbout() { uni.navigateTo({ url: '/pages/about/about' }) }

function onLogout() {
  const extra = pending.value
    ? `本机还有 ${pending.value} 条未同步，退出会丢失这些数据。`
    : '退出后会清空本机该账号的数据，下次登录会从云端恢复。'
  uni.showModal({
    title: '退出登录',
    content: extra,
    confirmText: '退出',
    confirmColor: '#dc2626',
    success: async (r) => {
      if (!r.confirm) return
      uni.showLoading({ title: '正在退出…' })
      try {
        await auth.logout({ sync: true })
        uni.hideLoading()
        uni.reLaunch({ url: '/pages/login/login' })
      } catch (e) {
        uni.hideLoading()
        uni.showToast({ title: (e as Error)?.message || '退出失败', icon: 'none' })
      }
    },
  })
}

function onQuit() {
  uni.showModal({
    title: '关闭应用',
    content: '确定要关闭「橙子英语」吗？已保存的数据不会丢失。',
    confirmText: '关闭',
    confirmColor: '#dc2626',
    success: (r) => {
      if (!r.confirm) return
      // #ifdef APP-PLUS
      plus.runtime.quit()
      // #endif
      // #ifndef APP-PLUS
      uni.showToast({ title: '浏览器预览无法退出，请直接关闭标签页', icon: 'none' })
      // #endif
    },
  })
}
</script>

<style scoped>
.mine-page { padding-top: 24rpx; }

.mine-hero {
  position: relative; overflow: hidden;
  display: flex; align-items: center; gap: 24rpx;
  background: linear-gradient(140deg, #fb923c 0%, #f97316 55%, #ea580c 100%);
  border-radius: 34rpx; padding: 38rpx 32rpx;
  color: #fff; box-shadow: 0 18rpx 44rpx rgba(249, 115, 22, .28);
}
.glow { position: absolute; width: 260rpx; height: 260rpx; border-radius: 50%; right: -80rpx; top: -110rpx; background: rgba(255, 255, 255, .14); }
.mine-avatar {
  position: relative; flex-shrink: 0;
  width: 104rpx; height: 104rpx; border-radius: 32rpx;
  background: rgba(255, 255, 255, .2); border: 2rpx solid rgba(255, 255, 255, .3);
  display: flex; align-items: center; justify-content: center;
  font-size: 34rpx; font-weight: 700;
}
.mine-copy { position: relative; display: flex; flex-direction: column; min-width: 0; }
.mine-title { font-size: 42rpx; font-weight: 700; }
.mine-sub { font-size: 22rpx; color: rgba(255, 255, 255, .8); margin-top: 8rpx; }

.sync-card { margin-top: 24rpx; padding: 26rpx 28rpx; }
.sync-row { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; }
.sync-main { display: flex; flex-direction: column; min-width: 0; }
.sync-title { font-size: 29rpx; font-weight: 600; }
.sync-sub { font-size: 22rpx; color: var(--elr-muted); margin-top: 8rpx; }
.sync-note { display: block; margin-top: 16rpx; font-size: 21rpx; line-height: 1.6; color: #a3abba; }

.menu-card { margin-top: 24rpx; padding: 6rpx 28rpx; }
.menu-item {
  display: flex; align-items: center; gap: 20rpx;
  padding: 26rpx 0; border-bottom: 1rpx solid var(--elr-line);
}
.menu-item:last-child { border-bottom: none; }
.menu-item:active { opacity: .75; }
.menu-icon {
  width: 68rpx; height: 68rpx; border-radius: 22rpx; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  font-size: 27rpx; font-weight: 600; color: #fff;
}
.icon-brand { background: linear-gradient(135deg, #fdba74, #f97316); }
.icon-blue { background: linear-gradient(135deg, #38bdf8, #0ea5e9); }
.icon-green { background: linear-gradient(135deg, #34d399, #10b981); }
.icon-violet { background: linear-gradient(135deg, #a78bfa, #7c5cf0); }
.icon-rose { background: linear-gradient(135deg, #fb7185, #f43f5e); }
.icon-gray { background: linear-gradient(135deg, #c3c9d8, #8a93a6); }
.menu-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.menu-title { font-size: 30rpx; font-weight: 600; }
.menu-sub { font-size: 21rpx; color: var(--elr-muted); margin-top: 6rpx; }
.menu-arrow { color: #c3c9d8; font-size: 36rpx; }

.footer-note { text-align: center; font-size: 21rpx; color: #b3bacb; padding: 34rpx 0 12rpx; }
</style>
