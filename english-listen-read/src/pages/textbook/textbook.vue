<template>
  <view class="page reader-page">
    <!-- 当前课本：与词库 / 跟读共用同一个全局选择 -->
    <view class="book-head" @click="goSelect">
      <view class="book-cover" :class="book?.stage">
        <image v-if="cover" class="cover-img" :src="cover" mode="aspectFill" />
        <text v-else class="cover-text">{{ book ? (book.publisher.slice(0, 2) || '课') : '课' }}</text>
      </view>
      <view class="book-copy">
        <text class="book-label">当前课本</text>
        <text class="book-title">{{ book?.title || '还没有选择课本' }}</text>
        <text class="book-sub">{{ bookSub }}</text>
      </view>
      <text class="book-switch">{{ book ? '切换' : '选择' }} ›</text>
    </view>

    <view v-if="!book" class="card empty-card">
      <view class="empty-mark">Aa</view>
      <text class="empty-title">还没有选择课本</text>
      <text class="sub">在首页点「当前课本」选择一本；词库、跟读、课本都会使用同一本。</text>
      <button class="btn empty-btn" @click="goHome">回首页选择</button>
      <button class="btn btn-plain empty-btn" @click="goSelect">直接选择课本</button>
    </view>

    <view v-else-if="loading" class="card state-card">
      <view class="spinner" />
      <text class="state-title">正在打开《{{ book.title }}》</text>
      <text class="state-sub">第一次打开会拉取逐页目录，之后可离线复看目录</text>
    </view>

    <view v-else-if="error" class="card state-card">
      <text class="state-title">课本打不开</text>
      <text class="state-sub">{{ error }}</text>
      <button class="btn btn-ghost empty-btn" @click="open(true)">重试</button>
    </view>

    <view v-else-if="!pages.length" class="card empty-card">
      <view class="empty-mark">Aa</view>
      <text class="empty-title">这本课本还没有正文</text>
      <text class="sub">后台导入页面图后就能在这里阅读；也可以先切换一本有正文的课本。</text>
      <button class="btn empty-btn" @click="goSelect">切换课本</button>
    </view>

    <view v-else class="reader">
      <!-- 翻页工具条 -->
      <view class="reader-bar">
        <view class="nav-btn" :class="{ disabled: pageNo <= 1 }" @click="step(-1)">上一页</view>
        <view class="slider-wrap">
          <slider
            class="page-slider"
            :min="1"
            :max="pages.length"
            :value="pageNo"
            block-size="16"
            activeColor="#f97316"
            backgroundColor="#f4ece4"
            @changing="onSlide"
            @change="onSlide"
          />
          <text class="page-now">{{ pageNo }} / {{ pages.length }}</text>
        </view>
        <view class="nav-btn" :class="{ disabled: pageNo >= pages.length }" @click="step(1)">下一页</view>
      </view>

      <view class="page-stage" @touchstart="onTouchStart" @touchend="onTouchEnd">
        <image
          v-if="currentPage && !imgError"
          :key="`${pageNo}-${imgVersion}`"
          class="page-img"
          :src="currentPage.url"
          mode="widthFix"
          :show-menu-by-longpress="false"
          @load="imgLoading = false"
          @error="onImgError"
        />
        <view v-if="imgLoading && !imgError" class="img-state">
          <view class="spinner" />
          <text class="img-state-text">加载第 {{ pageNo }} 页…</text>
        </view>
        <view v-if="imgError" class="img-state">
          <text class="img-state-text">第 {{ pageNo }} 页加载失败</text>
          <text class="img-state-sub">检查网络后重试；左右滑动可换页</text>
          <button class="btn btn-sm btn-ghost" @click="reloadImage">重试</button>
        </view>
      </view>

      <view class="page-foot">
        <text class="foot-hint">左右滑动 / 拖动滑块翻页</text>
        <text v-if="pdfUrl" class="pdf-link" @click="openPdf">打开整本 PDF</text>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import {
  getCurrentTextbook, gradeLabel, isServerTextbookId, loadTextbookDetail, refreshTextbookCatalog,
  sameTextbook, setCurrentTextbook, stageLabel,
  type Textbook, type TextbookDetail, type TextbookPage,
} from '@/services/textbook'
import { errText, logger } from '@/utils/log'

const book = ref<Textbook | null>(null)
const detail = ref<TextbookDetail | null>(null)
const loading = ref(false)
const error = ref('')
const pageNo = ref(1)
const imgLoading = ref(true)
const imgError = ref(false)
const imgVersion = ref(0)
/** 已加载的书 id，避免每次切 tab 都重复拉详情 */
let loadedId = ''

const pages = computed<TextbookPage[]>(() => detail.value?.pages || [])
const currentPage = computed<TextbookPage | null>(() => pages.value[pageNo.value - 1] || pages.value[0] || null)
const cover = computed(() => book.value?.cover_url || book.value?.cover || '')
const pdfUrl = computed(() => detail.value?.textbook.pdf_url || book.value?.pdf_url || '')

const bookSub = computed(() => {
  const b = book.value
  if (!b) return '点这里选择课本'
  const count = pages.value.length || b.page_count
  return [
    stageLabel(b.stage), gradeLabel(b.grade), b.semester,
    count > 0 ? `${count} 页` : '暂无正文',
  ].filter(Boolean).join(' · ')
})

onShow(() => { void open(false) })

async function open(force: boolean) {
  const cur = getCurrentTextbook()
  book.value = cur
  if (!cur) {
    detail.value = null
    loadedId = ''
    error.value = ''
    loading.value = false
    return
  }
  if (!force && loadedId === cur.id && detail.value) return

  loading.value = true
  error.value = ''
  try {
    let target = cur
    // 内置骨架 / 旧缓存不是后台 id：先刷新目录，按教材身份换成后台条目
    if (!isServerTextbookId(target.id)) {
      const list = await refreshTextbookCatalog(true)
      const match = list.find((b) => sameTextbook(cur, b))
      if (match) {
        setCurrentTextbook(match)
        target = match
        book.value = match
      }
    }
    if (!isServerTextbookId(target.id)) {
      detail.value = null
      loadedId = target.id
      return
    }

    const d = await loadTextbookDetail(target.id)
    const newBook = loadedId !== d.textbook.id
    detail.value = d
    book.value = d.textbook
    setCurrentTextbook(d.textbook)
    loadedId = d.textbook.id
    if (newBook) pageNo.value = 1
    else if (pageNo.value > d.pages.length) pageNo.value = Math.max(1, d.pages.length)
    resetImageState()
    logger.info('page.textbook.open', { id: d.textbook.id, pages: d.pages.length })
  } catch (e) {
    detail.value = null
    loadedId = ''
    error.value = errText(e) || '课本加载失败，请检查网络后重试'
    logger.warn('page.textbook.open.fail', { msg: errText(e) })
  } finally {
    loading.value = false
  }
}

function resetImageState() {
  imgLoading.value = true
  imgError.value = false
  imgVersion.value++
}

function step(delta: number) {
  const next = Math.min(Math.max(1, pageNo.value + delta), pages.value.length)
  if (next === pageNo.value) return
  pageNo.value = next
  resetImageState()
}

function onSlide(e: { detail: { value: number } }) {
  const next = Math.min(Math.max(1, Number(e.detail.value) || 1), pages.value.length)
  if (next === pageNo.value) return
  pageNo.value = next
  resetImageState()
}

function reloadImage() {
  resetImageState()
}

function onImgError() {
  imgLoading.value = false
  imgError.value = true
  logger.warn('page.textbook.image.fail', { page: pageNo.value })
}

/* 左右滑动翻页：只在横向位移明显大于纵向时触发，不影响上下滚动 */
let touchX = 0
let touchY = 0
function onTouchStart(e: TouchEvent) {
  const t = e.touches?.[0]
  if (!t) return
  touchX = t.clientX
  touchY = t.clientY
}

function onTouchEnd(e: TouchEvent) {
  const t = e.changedTouches?.[0]
  if (!t) return
  const dx = t.clientX - touchX
  const dy = t.clientY - touchY
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1)
}

function goSelect() { uni.navigateTo({ url: '/pages/textbook/select' }) }
function goHome() { uni.switchTab({ url: '/pages/index/index' }) }

function openPdf() {
  const url = pdfUrl.value
  if (!url) return
  // #ifdef H5
  window.open(url, '_blank')
  return
  // #endif
  // #ifndef H5
  uni.showLoading({ title: '正在下载 PDF…' })
  uni.downloadFile({
    url,
    success: (res) => {
      uni.hideLoading()
      if (res.statusCode !== 200) {
        uni.showToast({ title: 'PDF 下载失败', icon: 'none' })
        return
      }
      uni.openDocument({
        filePath: res.tempFilePath,
        fileType: 'pdf',
        showMenu: true,
        fail: () => uni.showToast({ title: '没有可打开 PDF 的应用', icon: 'none' }),
      })
    },
    fail: () => {
      uni.hideLoading()
      uni.showToast({ title: 'PDF 下载失败，请检查网络', icon: 'none' })
    },
  })
  // #endif
}
</script>

<style scoped>
.reader-page { padding-top: 24rpx; }

.book-head {
  display: flex; align-items: center; gap: 20rpx;
  background: #fff; border-radius: 28rpx; padding: 22rpx 24rpx;
  box-shadow: 0 8rpx 26rpx rgba(27, 33, 48, .05);
}
.book-head:active { background: #fffdfb; }
.book-cover {
  width: 86rpx; height: 86rpx; border-radius: 22rpx; flex-shrink: 0; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  color: #fff; font-size: 26rpx; font-weight: 700;
  background: linear-gradient(135deg, #fdba74, #f97316);
}
.book-cover.junior { background: linear-gradient(135deg, #34d399, #10b981); }
.book-cover.senior { background: linear-gradient(135deg, #a78bfa, #7c5cf0); }
.cover-img { width: 100%; height: 100%; }
.cover-text { letter-spacing: 1rpx; }
.book-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.book-label { font-size: 19rpx; letter-spacing: 2rpx; color: var(--elr-primary-dark); }
.book-title { font-size: 30rpx; font-weight: 600; margin-top: 4rpx; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.book-sub { font-size: 21rpx; color: var(--elr-muted); margin-top: 6rpx; }
.book-switch { flex-shrink: 0; font-size: 24rpx; color: var(--elr-primary-dark); font-weight: 600; }

.reader { margin-top: 20rpx; }
.reader-bar {
  display: flex; align-items: center; gap: 16rpx;
  background: #fff; border-radius: 22rpx; padding: 14rpx 18rpx;
  box-shadow: 0 8rpx 24rpx rgba(27, 33, 48, .05);
}
.nav-btn {
  flex-shrink: 0; font-size: 24rpx; font-weight: 600; color: var(--elr-primary-dark);
  background: #fff1e3; border-radius: 999rpx; padding: 12rpx 22rpx;
}
.nav-btn:active { opacity: .75; }
.nav-btn.disabled { color: #c3c9d8; background: #f7f5f2; }
.slider-wrap { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: center; }
.page-slider { width: 100%; margin: 0; }
.page-now { font-size: 20rpx; color: var(--elr-muted); margin-top: -4rpx; }

.page-stage {
  position: relative;
  margin-top: 18rpx; padding: 18rpx;
  background: #e9e4dd; border-radius: 24rpx;
  min-height: 600rpx;
}
.page-img { display: block; width: 100%; border-radius: 12rpx; background: #fff; }
.img-state {
  position: absolute; left: 18rpx; right: 18rpx; top: 18rpx; bottom: 18rpx;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14rpx;
  color: #6a7287; background: rgba(255, 255, 255, .72); border-radius: 12rpx;
}
.img-state-text { font-size: 26rpx; font-weight: 600; }
.img-state-sub { font-size: 22rpx; color: var(--elr-muted); }

.page-foot { display: flex; align-items: center; justify-content: space-between; padding: 20rpx 8rpx 0; }
.foot-hint { font-size: 21rpx; color: #b3bacb; }
.pdf-link { font-size: 23rpx; color: var(--elr-primary-dark); }

.card { background: #fff; border-radius: 28rpx; padding: 30rpx; margin-bottom: 24rpx; box-shadow: 0 8rpx 30rpx rgba(27, 33, 48, .06); }
.empty-card { display: flex; flex-direction: column; align-items: center; padding: 56rpx 40rpx; margin-top: 24rpx; }
.empty-mark {
  width: 120rpx; height: 120rpx; border-radius: 36rpx;
  background: linear-gradient(135deg, #fff1e3, #ffe0c2);
  color: var(--elr-primary-dark); font-size: 44rpx; font-weight: 700; font-style: italic;
  display: flex; align-items: center; justify-content: center;
}
.empty-title { font-size: 32rpx; font-weight: 600; margin: 24rpx 0 10rpx; }
.empty-card .sub { text-align: center; line-height: 1.6; }
.empty-btn { width: 100%; margin-top: 22rpx; }

.state-card { display: flex; flex-direction: column; align-items: center; padding: 56rpx 40rpx; margin-top: 24rpx; }
.state-title { font-size: 30rpx; font-weight: 600; margin-top: 20rpx; }
.state-sub { font-size: 22rpx; color: var(--elr-muted); margin-top: 10rpx; text-align: center; line-height: 1.6; }

.spinner {
  width: 44rpx; height: 44rpx; border-radius: 50%;
  border: 5rpx solid #ffe2cc; border-top-color: var(--elr-primary);
  animation: spin .8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
</style>
