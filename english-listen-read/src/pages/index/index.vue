<template>
  <view class="page">
    <!-- 顶部学习概览 -->
    <view class="hero">
      <view class="glow glow-a" />
      <view class="glow glow-b" />
      <view class="hero-top">
        <view class="hero-copy">
          <text class="hero-title">橙子英语</text>
        </view>
        <image class="hero-mark" src="/static/brand/mark.png" mode="aspectFit" />
      </view>
      <view class="stats">
        <view class="stat">
          <text class="stat-num">{{ library.units.length }}</text>
          <text class="stat-label">学习单元</text>
        </view>
        <view class="stat-line" />
        <view class="stat">
          <text class="stat-num">{{ totalWords }}</text>
          <text class="stat-label">词条</text>
        </view>
        <view class="stat-line" />
        <view class="stat">
          <text class="stat-num">{{ wrongCount }}</text>
          <text class="stat-label">待复习</text>
        </view>
      </view>
    </view>

    <!-- 当前课本：点击进入课本选择页 -->
    <view class="book-banner" @click="goTextbooks">
      <view class="book-cover">{{ currentBook ? currentBook.publisher.slice(0, 1) || '课' : '课' }}</view>
      <view class="book-main">
        <text class="book-label">当前课本</text>
        <text class="book-title">{{ currentBook?.title || '还没有选择课本' }}</text>
        <text class="book-sub">{{ bookSub }}</text>
      </view>
      <text class="book-go">{{ currentBook ? '切换' : '选择' }} ›</text>
    </view>

    <!-- 我的记录：最近一次单词练习 / 短文跟读，点击继续 -->
    <view class="section-head">
      <text class="section-title">我的记录</text>
      <text v-if="sessions.length" class="section-more link" @click="goRecords">全部记录 ›</text>
    </view>

    <view v-if="sessions.length" class="record-groups">
      <view v-for="g in groups" :key="g.key" class="record-group">
        <text class="record-group-title">{{ g.label }}</text>
        <view class="record-list">
          <view v-for="s in g.items" :key="s.id" class="record-card" @click="continueSession(s)">
            <view class="record-icon" :class="s.kind === 'read' ? 'icon-read' : 'icon-word'">
              {{ s.kind === 'read' ? '读' : '词' }}
            </view>
            <view class="record-main">
              <view class="record-line">
                <text class="record-title">{{ s.title || '未命名' }}</text>
                <text class="record-tag" :class="tagClass(s)">{{ labelOf(s) }}</text>
              </view>
              <text class="record-sub">{{ subOf(s) }}</text>
              <text class="record-time">{{ whenText(s.started_at) }}</text>
            </view>
            <text class="record-go">继续 ›</text>
          </view>
        </view>
      </view>
    </view>

    <view v-else class="card empty-card">
      <view class="empty-mark">Aa</view>
      <text class="empty-title">还没有学习记录</text>
      <text class="sub">去词库练一组单词，或读一段短文；这里会记下最近的练习，点一下就能继续。</text>
      <button class="btn empty-btn" @click="goLibrary">去词库练习</button>
      <button class="btn btn-plain empty-btn" @click="goRead">去短文跟读</button>
    </view>

    <view class="footer-note">离线可用 · 数据只保存在本机</view>
  </view>
</template>

<script setup lang="ts">
import { onShow, onPullDownRefresh } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import { useLibraryStore } from '@/store/library'
import { getArticle, getUnit, listStudySessions, listWords, listWrongWords } from '@/services/storage'
import {
  getCurrentTextbook, gradeLabel, refreshTextbookCatalog, stageLabel, type Textbook,
} from '@/services/textbook'
import { ensurePrivacyNotice } from '@/utils/privacy'
import { autoSync } from '@/services/sync'
import { logger } from '@/utils/log'
import type { StudySession } from '@/services/types'

const library = useLibraryStore()
const counts = ref<Record<string, number>>({})
const wrongCount = ref(0)
const sessions = ref<StudySession[]>([])
const currentBook = ref<Textbook | null>(null)

const groups = computed(() => [
  { key: 'practice', label: '单词练习', items: sessions.value.filter((s) => s.kind !== 'read').slice(0, 3) },
  { key: 'read', label: '短文跟读', items: sessions.value.filter((s) => s.kind === 'read').slice(0, 3) },
].filter((g) => g.items.length))

const totalWords = computed(() =>
  library.units.reduce((sum, u) => sum + (counts.value[u.id] || 0), 0),
)

const bookSub = computed(() => {
  const b = currentBook.value
  if (!b) return '点这里选择正在学的课本'
  return [stageLabel(b.stage), gradeLabel(b.grade), b.semester].filter(Boolean).join(' · ')
})

async function refresh() {
  await library.refreshUnits()
  const entries = await Promise.all(
    library.units.map(async (u) => [u.id, (await listWords(u.id)).length] as const),
  )
  counts.value = Object.fromEntries(entries)
  wrongCount.value = (await listWrongWords()).length
  sessions.value = await listStudySessions(40)
  currentBook.value = getCurrentTextbook()
}

onShow(async () => {
  void ensurePrivacyNotice()
  await refresh()
  // 课本目录后台可能更新：静默刷新缓存（10 分钟内只拉一次）
  void refreshTextbookCatalog().then((list) => {
    if (list.length) currentBook.value = getCurrentTextbook()
  })
  // 首次注册后内置词库才写入，回首页时补一次同步（内部有 60 秒节流）。
  void autoSync('index')
})

onPullDownRefresh(async () => {
  await refresh()
  void refreshTextbookCatalog(true)
  uni.stopPullDownRefresh()
})

function goTextbooks() { uni.navigateTo({ url: '/pages/textbook/select' }) }
function goRecords() { uni.navigateTo({ url: '/pages/records/records' }) }
function goLibrary() { uni.switchTab({ url: '/pages/library/library' }) }
function goRead() { uni.switchTab({ url: '/pages/read/read' }) }

/** 继续上一次任务：单词练习回「选择练习模式」，跟读回对应文章。 */
async function continueSession(s: StudySession) {
  if (s.kind === 'read') {
    const article = await getArticle(s.unit_id)
    if (!article) {
      uni.showToast({ title: '这篇短文已被删除', icon: 'none' })
      return
    }
    uni.navigateTo({ url: `/pages/read/study?articleId=${encodeURIComponent(s.unit_id)}` })
    return
  }

  const ids = String(s.unit_id || '').split(',').map((x) => x.trim()).filter(Boolean)
  const existing: string[] = []
  for (const id of ids) if (await getUnit(id)) existing.push(id)
  if (!existing.length) {
    uni.showToast({ title: '这个学习单元已被删除', icon: 'none' })
    return
  }
  logger.info('page.index.continue', { kind: s.kind, units: existing.length })
  uni.navigateTo({ url: `/pages/mode/mode?unitIds=${encodeURIComponent(existing.join(','))}` })
}

function labelOf(s: StudySession): string {
  if (s.kind === 'read') return '跟读'
  if (s.mode === 'dictation') return '默写'
  return s.mode === '2.1' ? '共读' : s.mode === '2.2' ? '中英' : '英中'
}

function tagClass(s: StudySession): string {
  if (s.kind === 'read') return 'tag-read'
  if (s.mode === 'dictation') return 'tag-dict'
  return s.mode === '2.1' ? 'tag-read' : 'tag-practice'
}

function subOf(s: StudySession): string {
  const head = s.kind === 'read'
    ? `${s.answered} 句检查`
    : `${s.answered} 次作答 / ${s.total} 词`
  const score = s.answered ? ` · 平均 ${s.avg_score} 分` : ''
  return `${head}${score} · ${fmtDuration(s.duration_sec)}`
}

function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec} 秒`
  if (sec < 3600) return `${Math.round(sec / 60)} 分钟`
  const h = Math.floor(sec / 3600)
  const m = Math.round((sec % 3600) / 60)
  return `${h} 小时${m ? ` ${m} 分` : ''}`
}

function whenText(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  const now = new Date()
  const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
  const yest = new Date(now.getTime() - 86400000)
  const yesterday = `${yest.getFullYear()}-${p(yest.getMonth() + 1)}-${p(yest.getDate())}`
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`
  if (day === today) return `今天 ${time}`
  if (day === yesterday) return `昨天 ${time}`
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${time}`
}
</script>

<style scoped>
.hero {
  position: relative;
  overflow: hidden;
  background: linear-gradient(140deg, #fb923c 0%, #f97316 55%, #ea580c 100%);
  border-radius: 36rpx;
  padding: 38rpx 34rpx 30rpx;
  color: #fff;
  box-shadow: 0 18rpx 44rpx rgba(249, 115, 22, .28);
}
.glow { position: absolute; border-radius: 50%; background: rgba(255, 255, 255, .14); }
.glow-a { width: 300rpx; height: 300rpx; right: -90rpx; top: -120rpx; }
.glow-b { width: 180rpx; height: 180rpx; left: -70rpx; bottom: -90rpx; background: rgba(255, 255, 255, .09); }
.hero-top { position: relative; display: flex; justify-content: space-between; align-items: flex-start; }
.hero-copy { display: flex; flex-direction: column; }
.hero-title { font-size: 46rpx; font-weight: 700; letter-spacing: 1rpx; }
.hero-mark { width: 104rpx; height: 104rpx; flex-shrink: 0; }
.stats { position: relative; display: flex; align-items: center; margin-top: 34rpx; }
.stat { flex: 1; display: flex; flex-direction: column; align-items: center; }
.stat-num { font-size: 40rpx; font-weight: 700; line-height: 1.2; }
.stat-label { font-size: 22rpx; color: rgba(255, 255, 255, .74); margin-top: 4rpx; }
.stat-line { width: 1rpx; height: 48rpx; background: rgba(255, 255, 255, .25); }

.book-banner {
  display: flex; align-items: center; gap: 20rpx;
  background: linear-gradient(135deg, #fff1e3, #ffe6cd);
  border: 2rpx solid #ffe0c2;
  border-radius: 26rpx; padding: 22rpx 24rpx; margin-top: 18rpx;
}
.book-banner:active { opacity: .85; }
.book-cover {
  width: 76rpx; height: 76rpx; border-radius: 22rpx; flex-shrink: 0;
  background: linear-gradient(135deg, #fdba74, #f97316); color: #fff;
  display: flex; align-items: center; justify-content: center;
  font-size: 28rpx; font-weight: 700; line-height: 1;
}
.book-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.book-label { font-size: 20rpx; letter-spacing: 2rpx; color: var(--elr-primary-dark); }
.book-title { font-size: 28rpx; font-weight: 600; margin-top: 4rpx; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.book-sub { font-size: 21rpx; color: #6a7287; margin-top: 4rpx; }
.book-go { flex-shrink: 0; font-size: 24rpx; color: var(--elr-primary-dark); font-weight: 600; }

.section-more.link {
  color: var(--elr-primary-dark); background: #fff1e3;
  border-radius: 999rpx; padding: 6rpx 20rpx; font-size: 23rpx;
}

.record-groups { display: flex; flex-direction: column; gap: 22rpx; }
.record-group-title { display: block; font-size: 23rpx; color: var(--elr-muted); margin: 0 8rpx 12rpx; }
.record-list { display: flex; flex-direction: column; gap: 16rpx; }
.record-card {
  display: flex; align-items: center; gap: 20rpx;
  background: #fff; border-radius: 28rpx; padding: 22rpx 24rpx;
  box-shadow: 0 8rpx 26rpx rgba(27, 33, 48, .05);
}
.record-card:active { background: #fffdfb; }
.record-icon {
  width: 76rpx; height: 76rpx; border-radius: 22rpx; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  color: #fff; font-size: 27rpx; font-weight: 600;
}
.icon-word { background: linear-gradient(135deg, #fdba74, #f97316); }
.icon-read { background: linear-gradient(135deg, #a78bfa, #7c5cf0); }
.record-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.record-line { display: flex; align-items: center; gap: 12rpx; }
.record-title { font-size: 29rpx; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.record-tag { flex-shrink: 0; font-size: 20rpx; border-radius: 8rpx; padding: 2rpx 10rpx; }
.tag-dict { color: #b45309; background: #fff4e5; }
.tag-practice { color: var(--elr-primary-dark); background: #fff1e3; }
.tag-read { color: #7c5cf0; background: #f2eeff; }
.record-sub { font-size: 22rpx; color: var(--elr-muted); margin-top: 8rpx; }
.record-time { font-size: 20rpx; color: #b3bacb; margin-top: 4rpx; }
.record-go { flex-shrink: 0; font-size: 23rpx; color: var(--elr-primary-dark); font-weight: 600; }

.empty-card { display: flex; flex-direction: column; align-items: center; padding: 56rpx 40rpx; }
.empty-mark {
  width: 120rpx; height: 120rpx; border-radius: 36rpx;
  background: linear-gradient(135deg, #fff1e3, #ffe0c2);
  color: var(--elr-primary-dark); font-size: 44rpx; font-weight: 700; font-style: italic;
  display: flex; align-items: center; justify-content: center;
}
.empty-title { font-size: 32rpx; font-weight: 600; margin: 24rpx 0 10rpx; }
.empty-card .sub { text-align: center; line-height: 1.6; }
.empty-btn { width: 100%; margin-top: 22rpx; }
.footer-note { text-align: center; font-size: 22rpx; color: #b3bacb; padding: 30rpx 0 10rpx; }
</style>
