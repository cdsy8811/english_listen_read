<template>
  <view class="tb-head" :class="{ empty: !book }" @click="openSelect">
    <view class="tb-mark" :class="book?.stage">{{ book ? (book.publisher.slice(0, 2) || '课') : '课' }}</view>
    <view class="tb-copy">
      <text class="tb-label">当前课本</text>
      <text class="tb-title">{{ book?.title || '还没有选择课本' }}</text>
      <text class="tb-sub">{{ sub }}</text>
    </view>
    <text class="tb-go">{{ book ? '切换' : '选择' }} ›</text>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { gradeLabel, stageLabel, type Textbook } from '@/services/textbook'

const props = defineProps<{ book: Textbook | null }>()

const sub = computed(() => {
  const b = props.book
  if (!b) return '点这里选择，词库 / 跟读 / 课本共用'
  return [stageLabel(b.stage), gradeLabel(b.grade), b.semester, b.has_content ? `${b.page_count} 页` : '暂无正文']
    .filter(Boolean).join(' · ')
})

function openSelect() {
  uni.navigateTo({ url: '/pages/textbook/select' })
}
</script>

<style scoped>
.tb-head {
  display: flex; align-items: center; gap: 18rpx;
  background: #fff; border: 1rpx solid var(--elr-line);
  border-radius: 24rpx; padding: 18rpx 22rpx; margin-bottom: 20rpx;
  box-shadow: 0 8rpx 24rpx rgba(27, 33, 48, .04);
}
.tb-head:active { background: #fffdfb; }
.tb-head.empty { background: #fffaf5; border-color: #ffe8d2; }
.tb-mark {
  width: 68rpx; height: 68rpx; border-radius: 20rpx; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  color: #fff; font-size: 24rpx; font-weight: 700;
  background: linear-gradient(135deg, #fdba74, #f97316);
}
.tb-mark.junior { background: linear-gradient(135deg, #34d399, #10b981); }
.tb-mark.senior { background: linear-gradient(135deg, #a78bfa, #7c5cf0); }
.tb-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.tb-label { font-size: 19rpx; letter-spacing: 2rpx; color: var(--elr-primary-dark); }
.tb-title {
  font-size: 27rpx; font-weight: 600; margin-top: 3rpx;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tb-sub { font-size: 20rpx; color: var(--elr-muted); margin-top: 4rpx; }
.tb-go { flex-shrink: 0; font-size: 23rpx; color: var(--elr-primary-dark); font-weight: 600; }
</style>
