<template>
  <view class="page book-page">
    <view class="book-hero">
      <view class="glow" />
      <text class="hero-label">SELECT · 选择课本</text>
      <text class="hero-title">{{ current ? current.title : '还没有选择课本' }}</text>
      <text class="hero-sub">{{ current ? '词库 / 跟读 / 课本共用这一本' : '选择你正在学的课本，三个页面都会使用它' }}</text>
    </view>

    <!-- 学段 -->
    <view class="stage-tabs">
      <view
        v-for="s in TEXTBOOK_STAGES" :key="s.value"
        class="stage-tab"
        :class="{ active: stage === s.value }"
        @click="onStage(s.value)"
      >
        {{ s.label }}
      </view>
    </view>

    <!-- 年级 -->
    <scroll-view scroll-x class="grade-scroll" :show-scrollbar="false">
      <view class="grade-row">
        <view
          v-for="g in grades" :key="g"
          class="grade-chip"
          :class="{ active: grade === g }"
          @click="grade = g"
        >
          {{ gradeLabel(g) }}
        </view>
      </view>
    </scroll-view>

    <view class="list-head">
      <text class="list-title">{{ stageLabel(stage) }} · {{ gradeLabel(grade) }}</text>
      <text class="list-count">{{ filtered.length }} 本</text>
    </view>

    <view v-if="filtered.length" class="book-list">
      <view
        v-for="b in filtered" :key="b.id"
        class="book-item"
        :class="{ picked: sameTextbook(current, b) }"
        @click="choose(b)"
      >
        <view class="book-cover" :class="b.stage">
          <image v-if="b.cover_url || b.cover" class="book-cover-img" :src="b.cover_url || b.cover" mode="aspectFill" />
          <text v-else class="book-cover-text">{{ b.publisher.slice(0, 2) || '课' }}</text>
        </view>
        <view class="book-main">
          <text class="book-title">{{ b.title }}</text>
          <text class="book-sub">{{ bookSub(b) }}</text>
        </view>
        <view class="book-check" :class="{ on: sameTextbook(current, b) }">
          <text v-if="sameTextbook(current, b)" class="book-check-mark">✓</text>
        </view>
      </view>
    </view>

    <view v-else class="card empty-card">
      <view class="empty-mark">Aa</view>
      <text class="empty-title">这个年级还没有课本</text>
      <text class="sub">后台「课本」页添加后会通过同步下发；下拉可重试。</text>
    </view>

    <view v-if="current" class="clear-row">
      <text class="clear-link" @click="onClear">取消当前课本</text>
    </view>

    <text class="foot">课本目录由后台维护；断网时显示上次缓存的列表，从未联网则使用内置骨架。选择只影响首页展示，不会改动词库。</text>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import {
  TEXTBOOK_STAGES, getCurrentTextbook, getTextbookCatalog, gradeLabel, refreshTextbookCatalog,
  sameTextbook, setCurrentTextbook, stageLabel, type Textbook, type TextbookStage,
} from '@/services/textbook'
import { logger } from '@/utils/log'

const all = ref<Textbook[]>(getTextbookCatalog())
const current = ref<Textbook | null>(getCurrentTextbook())
const stage = ref<TextbookStage>(current.value?.stage || 'primary')
const grade = ref<number>(current.value?.grade || TEXTBOOK_STAGES[0].grades[0])

const grades = computed(() =>
  TEXTBOOK_STAGES.find((s) => s.value === stage.value)?.grades || [],
)

const filtered = computed(() =>
  all.value.filter((b) => b.stage === stage.value && b.grade === grade.value),
)

onLoad(() => { void load(false) })

onShow(() => {
  // 从后台/别的页面回来时同步当前选择（选择页本身不会改，但设备可能被其它入口改过）
  current.value = getCurrentTextbook()
})

onPullDownRefresh(async () => {
  await load(true)
  uni.stopPullDownRefresh()
})

async function load(force: boolean) {
  all.value = await refreshTextbookCatalog(force)
  current.value = getCurrentTextbook()
  // 当前课本所在学段 / 年级优先；没有则保持默认
  if (current.value) {
    stage.value = current.value.stage
    grade.value = current.value.grade
  }
  logger.info('page.textbook.load', { count: all.value.length, stage: stage.value, grade: grade.value })
}

function onStage(value: TextbookStage) {
  if (stage.value === value) return
  stage.value = value
  const list = TEXTBOOK_STAGES.find((s) => s.value === value)?.grades || []
  if (!list.includes(grade.value)) grade.value = list[0]
}

function choose(book: Textbook) {
  if (sameTextbook(current.value, book)) {
    uni.navigateBack()
    return
  }
  setCurrentTextbook(book)
  current.value = book
  uni.showToast({
    title: book.has_content ? `已选择 ${book.title}` : `已选择 ${book.title}（暂无正文）`,
    icon: 'none',
  })
  logger.info('page.textbook.pick', {
    stage: book.stage, grade: book.grade, publisher: book.publisher, content: book.has_content,
  })
  setTimeout(() => uni.navigateBack(), 260)
}

function bookSub(b: Textbook): string {
  return [
    b.publisher, b.semester, b.grade_label,
    b.has_content ? `${b.page_count} 页` : '暂无正文',
  ].filter(Boolean).join(' · ')
}

function onClear() {
  uni.showModal({
    title: '取消当前课本',
    content: '首页、词库、跟读、课本都会显示「还没有选择课本」，随时可以再选。',
    confirmText: '取消选择',
    success: (r) => {
      if (!r.confirm) return
      setCurrentTextbook(null)
      current.value = null
      uni.showToast({ title: '已取消', icon: 'none' })
    },
  })
}
</script>

<style scoped>
.book-page { padding-top: 24rpx; }

.book-hero {
  position: relative; overflow: hidden;
  background: linear-gradient(140deg, #fb923c 0%, #f97316 55%, #ea580c 100%);
  border-radius: 34rpx; padding: 32rpx 30rpx 28rpx; color: #fff;
  box-shadow: 0 18rpx 44rpx rgba(249, 115, 22, .28);
}
.glow { position: absolute; width: 260rpx; height: 260rpx; border-radius: 50%; right: -80rpx; top: -110rpx; background: rgba(255, 255, 255, .14); }
.hero-label { position: relative; font-size: 20rpx; letter-spacing: 3rpx; color: rgba(255, 255, 255, .72); }
.hero-title { position: relative; display: block; font-size: 40rpx; font-weight: 700; margin-top: 8rpx; }
.hero-sub { position: relative; display: block; font-size: 22rpx; color: rgba(255, 255, 255, .8); margin-top: 8rpx; }

.stage-tabs {
  display: flex; gap: 12rpx; margin: 26rpx 0 16rpx;
  background: #fff; border-radius: 999rpx; padding: 8rpx;
  box-shadow: 0 8rpx 24rpx rgba(27, 33, 48, .05);
}
.stage-tab {
  flex: 1; text-align: center; font-size: 27rpx; font-weight: 600; color: var(--elr-muted);
  padding: 16rpx 0; border-radius: 999rpx;
}
.stage-tab.active { color: #fff; background: var(--elr-primary); }

.grade-scroll { width: 100%; white-space: nowrap; }
.grade-row { display: flex; gap: 14rpx; padding: 4rpx 2rpx 6rpx; }
.grade-chip {
  flex-shrink: 0; font-size: 25rpx; color: #5b6478;
  background: #fff; border: 1rpx solid var(--elr-line); border-radius: 999rpx;
  padding: 12rpx 26rpx;
}
.grade-chip.active { color: var(--elr-primary-dark); background: #fff1e3; border-color: #fed7aa; font-weight: 600; }

.list-head { display: flex; align-items: center; justify-content: space-between; margin: 22rpx 8rpx 14rpx; }
.list-title { font-size: 28rpx; font-weight: 600; }
.list-count { font-size: 23rpx; color: var(--elr-muted); }

.book-list { display: flex; flex-direction: column; gap: 16rpx; }
.book-item {
  display: flex; align-items: center; gap: 22rpx;
  background: #fff; border-radius: 28rpx; padding: 22rpx 26rpx;
  border: 2rpx solid transparent; box-shadow: 0 8rpx 26rpx rgba(27, 33, 48, .05);
}
.book-item:active { background: #fffdfb; }
.book-item.picked { border-color: var(--elr-primary-dark); background: #fffaf5; }
.book-cover {
  width: 94rpx; height: 94rpx; border-radius: 24rpx; flex-shrink: 0; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  color: #fff; font-size: 28rpx; font-weight: 700;
  background: linear-gradient(135deg, #fdba74, #f97316);
}
.book-cover.junior { background: linear-gradient(135deg, #34d399, #10b981); }
.book-cover.senior { background: linear-gradient(135deg, #a78bfa, #7c5cf0); }
.book-cover-img { width: 100%; height: 100%; }
.book-cover-text { letter-spacing: 1rpx; }
.book-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.book-title { font-size: 30rpx; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.book-sub { font-size: 22rpx; color: var(--elr-muted); margin-top: 8rpx; }
.book-check {
  width: 44rpx; height: 44rpx; border-radius: 50%; flex-shrink: 0;
  border: 2rpx solid #d3d9e6; background: #fff;
  display: flex; align-items: center; justify-content: center;
}
.book-check.on { background: var(--elr-primary); border-color: var(--elr-primary-dark); }
.book-check-mark { color: #fff; font-size: 24rpx; font-weight: 700; line-height: 1; }

.empty-card { display: flex; flex-direction: column; align-items: center; padding: 50rpx 40rpx; }
.empty-mark {
  width: 110rpx; height: 110rpx; border-radius: 34rpx;
  background: linear-gradient(135deg, #fff1e3, #ffe0c2);
  color: var(--elr-primary-dark); font-size: 42rpx; font-weight: 700; font-style: italic;
  display: flex; align-items: center; justify-content: center;
}
.empty-title { font-size: 30rpx; font-weight: 600; margin: 22rpx 0 10rpx; }
.empty-card .sub { text-align: center; line-height: 1.6; }

.clear-row { text-align: center; padding: 28rpx 0 4rpx; }
.clear-link { font-size: 24rpx; color: var(--elr-muted); }
.foot { display: block; text-align: center; font-size: 20rpx; color: #b3bacb; line-height: 1.7; padding: 26rpx 20rpx 10rpx; }
</style>
