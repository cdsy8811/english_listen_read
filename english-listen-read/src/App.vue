<script setup lang="ts">
import { onLaunch, onShow, onHide } from '@dcloudio/uni-app'
import { getDb, initDatabase } from '@/utils/db'
import { useSettingsStore } from '@/store/settings'
import { useAuthStore } from '@/store/auth'
import { checkClockOffset } from '@/utils/clock'
import { credentialsReady } from '@/api/runtime-config'
import { cloudBase } from '@/api/cloud'
import { errText, logger } from '@/utils/log'
import { getPlatformName, getAppVersion } from '@/services/session'
import { playQueue } from '@/services'
import { autoSync, syncNow } from '@/services/sync'
import { sweepOrphanAudio } from '@/services/tts-cache'

const auth = useAuthStore()

function currentRoute(): string {
  try {
    const pages = getCurrentPages()
    return String(pages[pages.length - 1]?.route || '')
  } catch (_) {
    return ''
  }
}

/** 必须登录：没有 token 时统一回登录页（已在登录页则不动，避免循环）。 */
function requireLogin(): void {
  if (currentRoute() === 'pages/login/login') return
  uni.reLaunch({ url: '/pages/login/login' })
}

onLaunch(async () => {
  // 本地库先行：断网时首页、词条、错词本、设置必须可用
  try {
    await initDatabase()
    await useSettingsStore().load()
    // 启动阶段清一次音频缓存孤儿（写文件成功但没写成索引的 mp3），播放中不跑
    void sweepOrphanAudio()
  } catch (e) {
    console.warn('[boot] 本地库初始化失败（仅记录类型，不输出内容）', (e as Error).name)
    logger.warn('boot.db.fail', { name: (e as Error)?.name, msg: errText(e) })
  }

  auth.load()
  // 真机排障只看这一行：云端地址 + 平台 + 是否已登录（不含 token）
  logger.info('boot.cloud', {
    base: cloudBase(), platform: getPlatformName(), appVersion: getAppVersion(), loggedIn: auth.loggedIn,
  })
  if (!auth.loggedIn) requireLogin()
  else void autoSync('launch')

  // token 失效（401）时登录态已清，统一回登录页
  uni.$on('elr:auth-expired', () => {
    auth.load()
    requireLogin()
  })

  if (!credentialsReady()) {
    console.warn('[boot] 未注入凭据，云能力不可用；本地功能仍可用')
  }
  // 服务端签名容差 ±300s，偏差 >120s 提示校准（不阻塞启动）
  void checkClockOffset()
})

onShow(() => {
  auth.load()
  if (!auth.loggedIn) {
    requireLogin()
  } else {
    void autoSync('show')
  }
  // 从后台切回时，若时间被手动调整过，重新检测一次
  void checkClockOffset()
})

/** App 切到后台（home 键 / 切应用）时立刻停播，并尽量把成绩推上云。 */
onHide(() => {
  playQueue.stop()
  getDb().flushNow?.()
  void syncNow('hide')
})
</script>

<style>
page {
  --elr-primary: #f97316;
  --elr-primary-dark: #c2410c;
  --elr-bg: #fdf7f2;
  --elr-card: #ffffff;
  --elr-text: #1b2130;
  --elr-muted: #8a93a6;
  --elr-ok: #22c55e;
  --elr-warn: #f59e0b;
  --elr-err: #ef4444;
  --elr-line: #f4ece4;
  background: var(--elr-bg);
  color: var(--elr-text);
  font-size: 30rpx;
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
}
view, text, input, textarea, button { box-sizing: border-box; }
.page { min-height: 100vh; padding: 28rpx 28rpx calc(40rpx + env(safe-area-inset-bottom)); }
.card { background: var(--elr-card); border-radius: 28rpx; padding: 30rpx; margin-bottom: 24rpx; box-shadow: 0 8rpx 30rpx rgba(27,33,48,.06); }
.row { display: flex; align-items: center; justify-content: space-between; }
.row-start { display: flex; align-items: center; gap: 16rpx; }
.title { font-size: 34rpx; font-weight: 600; }
.sub { font-size: 26rpx; color: var(--elr-muted); }
.muted { color: var(--elr-muted); }
.section-head { display: flex; align-items: center; justify-content: space-between; margin: 12rpx 8rpx 20rpx; }
.section-title { font-size: 32rpx; font-weight: 600; letter-spacing: .5rpx; }
.section-more { font-size: 24rpx; color: var(--elr-muted); }
.chevron { color: #c3c9d8; font-size: 36rpx; line-height: 1; }
.btn { background: var(--elr-primary); color: #fff; border-radius: 999rpx; padding: 20rpx 32rpx; font-size: 28rpx; line-height: 1.3; text-align: center; border: none; }
.btn::after { border: none; }
.btn-ghost { background: #fff1e3; color: var(--elr-primary-dark); }
.btn-plain { background: #fff; color: var(--elr-text); border: 1rpx solid var(--elr-line); }
.btn-danger { background: #fdeceb; color: var(--elr-err); }
.btn-sm { padding: 12rpx 22rpx; font-size: 24rpx; }
.btn:active { opacity: .82; }
.tag { font-size: 22rpx; color: var(--elr-primary-dark); background: #fff1e3; border-radius: 999rpx; padding: 4rpx 14rpx; }
.divider { height: 1rpx; background: var(--elr-line); margin: 20rpx 0; }
.pill { display: inline-flex; align-items: center; gap: 8rpx; font-size: 24rpx; color: var(--elr-primary-dark); background: #fff1e3; border-radius: 999rpx; padding: 8rpx 20rpx; }
/* 输入框：uni-app H5 把 <input> 包成 uni-input 自定义元素，默认高度为 auto 且是 flex 容器，
   只给 padding 会让内部真实 input 被压到 ~2px（文字只露出一点）。这里显式给宿主高度并撑开内部节点。 */
.input {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  width: 100%;
  height: 88rpx;
  min-height: 88rpx;
  padding: 16rpx 20rpx;
  font-size: 28rpx;
  line-height: 1.5;
  color: var(--elr-text);
  background: #faf5f0;
  border: 1rpx solid var(--elr-line);
  border-radius: 12rpx;
}
uni-input.input > .uni-input-wrapper,
uni-input.input > .uni-input-wrapper > .uni-input-input,
uni-input.input input {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-height: 48rpx;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: inherit;
  line-height: inherit;
}
/* 多行框：内联 style 的 height 仍可覆盖；display 改回 block，避免内部 textarea 被 flex 压缩 */
textarea.input,
uni-textarea.input {
  display: block;
  align-items: stretch;
  height: 320rpx;
  line-height: 1.6;
  padding: 18rpx 20rpx;
}
uni-textarea.input textarea,
uni-textarea.input .uni-textarea-textarea {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-height: 120rpx;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: inherit;
  line-height: inherit;
}
/* uni.showModal({ editable: true }) 的可编辑文本框默认只有 48px，长名称会被裁掉 */
body .uni-modal__textarea {
  box-sizing: border-box !important;
  display: block !important;
  width: 100% !important;
  height: 160rpx !important;
  min-height: 160rpx !important;
  padding: 16rpx 20rpx !important;
  font-size: 28rpx !important;
  line-height: 1.5 !important;
  color: var(--elr-text) !important;
  background: #faf5f0 !important;
  border: 1rpx solid var(--elr-line) !important;
  border-radius: 12rpx !important;
}
.empty { text-align: center; color: var(--elr-muted); padding: 120rpx 40rpx; font-size: 28rpx; }
</style>
