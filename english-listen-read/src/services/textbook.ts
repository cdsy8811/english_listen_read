/**
 * 课本目录：后台维护、App 只读。
 *
 * - 联网时拉 `/api/v1/textbooks` 并写入本地缓存，断网用缓存；
 * - 从未联网（或缓存损坏）时用内置骨架，保证选择页可用；
 * - 当前课本是设备偏好，只存本地 Storage，不进同步（换设备重新选一次）。
 */
import { cloudRequest } from '@/api/cloud'
import { errText, logger } from '@/utils/log'

export type TextbookStage = 'primary' | 'junior' | 'senior'

export interface Textbook {
  id: string
  stage: TextbookStage
  stage_label: string
  grade: number
  grade_label: string
  publisher: string
  title: string
  semester: string
  cover: string
  sort: number
  book_key: string
  page_count: number
  published: number
  has_content: boolean
  cover_url: string
  pdf_url: string
  synced_at: string
}

export interface TextbookPage {
  page_no: number
  url: string
  width: number
  height: number
  bytes: number
}

export interface TextbookDetail {
  textbook: Textbook
  page_count: number
  pages: TextbookPage[]
}

export const TEXTBOOK_STAGES: Array<{ value: TextbookStage; label: string; grades: number[] }> = [
  { value: 'primary', label: '小学', grades: [3, 4, 5, 6] },
  { value: 'junior', label: '初中', grades: [7, 8, 9] },
  { value: 'senior', label: '高中', grades: [10, 11, 12] },
]

export const GRADE_LABELS: Record<number, string> = {
  3: '三年级', 4: '四年级', 5: '五年级', 6: '六年级',
  7: '七年级', 8: '八年级', 9: '九年级',
  10: '高一', 11: '高二', 12: '高三',
}

export function gradeLabel(grade: number): string {
  return GRADE_LABELS[grade] || `第${grade}年级`
}

export function stageLabel(stage: string): string {
  return TEXTBOOK_STAGES.find((s) => s.value === stage)?.label || '未分组'
}

const CACHE_KEY = 'elr-textbooks-cache-v1'
const CURRENT_KEY = 'elr-current-textbook-v1'
const FETCH_INTERVAL = 10 * 60 * 1000

let lastFetchAt = 0

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const httpUrl = (v: unknown): string => {
  const s = str(v, 500)
  return /^https?:\/\//i.test(s) ? s : ''
}

function sanitize(raw: unknown): Textbook | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const stage = str(r.stage, 16) as TextbookStage
  if (!TEXTBOOK_STAGES.some((s) => s.value === stage)) return null
  const grade = Number(r.grade)
  if (!Number.isInteger(grade) || grade < 3 || grade > 12) return null
  const title = str(r.title, 128)
  if (!title) return null
  const coverUrl = httpUrl(r.cover_url) || httpUrl(r.cover)
  const pageCount = Math.max(0, Math.floor(Number(r.page_count) || 0))
  return {
    id: String(r.id ?? `${stage}-${grade}-${str(r.semester, 16)}`),
    stage,
    stage_label: stageLabel(stage),
    grade,
    grade_label: str(r.grade_label, 32) || gradeLabel(grade),
    publisher: str(r.publisher, 64),
    title,
    semester: str(r.semester, 16),
    cover: coverUrl,
    sort: Number.isFinite(Number(r.sort)) ? Math.floor(Number(r.sort)) : 0,
    book_key: str(r.book_key, 64),
    page_count: pageCount,
    published: Number(r.published) === 1 ? 1 : 0,
    has_content: Boolean(r.has_content) || (Number(r.published) === 1 && pageCount > 0),
    cover_url: coverUrl,
    pdf_url: httpUrl(r.pdf_url),
    synced_at: str(r.synced_at, 32),
  }
}

function sortBooks(list: Textbook[]): Textbook[] {
  const order: Record<string, number> = { primary: 1, junior: 2, senior: 3 }
  return [...list].sort((a, b) =>
    (order[a.stage] || 9) - (order[b.stage] || 9)
    || a.grade - b.grade
    || a.sort - b.sort
    || a.title.localeCompare(b.title),
  )
}

function readCache(): Textbook[] | null {
  try {
    const raw = uni.getStorageSync(CACHE_KEY)
    if (raw === '' || raw === null || raw === undefined) return null
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!Array.isArray(arr)) return null
    return arr.map(sanitize).filter((x): x is Textbook => !!x)
  } catch (_) {
    return null
  }
}

function writeCache(list: Textbook[]): void {
  try {
    uni.setStorageSync(CACHE_KEY, JSON.stringify(list))
  } catch (_) { /* 存储满 / 隐私模式忽略 */ }
}

/** 内置骨架：与后台 TextbookSeeder 的常用出版社保持一致，离线也能选。 */
export function fallbackTextbooks(): Textbook[] {
  const books: Textbook[] = []
  const catalogs: Array<{ publisher: string; grades: number[] }> = [
    { publisher: '人教版', grades: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
    { publisher: '外研版', grades: [3, 4, 5, 6, 7, 8, 9] },
  ]
  for (const { publisher, grades } of catalogs) {
    for (const grade of grades) {
      const stage: TextbookStage = grade <= 6 ? 'primary' : grade <= 9 ? 'junior' : 'senior'
      ;['上册', '下册'].forEach((semester, index) => {
        const title = `${publisher} ${gradeLabel(grade)}${semester}`
        books.push({
          id: `builtin-${publisher}-${grade}-${semester}`,
          stage,
          stage_label: stageLabel(stage),
          grade,
          grade_label: gradeLabel(grade),
          publisher,
          title,
          semester,
          cover: '',
          sort: grade * 10 + index,
          book_key: '',
          page_count: 0,
          published: 0,
          has_content: false,
          cover_url: '',
          pdf_url: '',
          synced_at: '',
        })
      })
    }
  }
  return sortBooks(books)
}

/** 同步读取：有缓存（包括服务端返回的空目录）用缓存，从未拉取过则用内置骨架。 */
export function getTextbookCatalog(): Textbook[] {
  const cached = readCache()
  return cached === null ? fallbackTextbooks() : sortBooks(cached)
}

/** 拉取云端目录并更新缓存；失败返回本地目录（不抛错，页面不必处理网络异常）。 */
export async function refreshTextbookCatalog(force = false): Promise<Textbook[]> {
  if (!force && Date.now() - lastFetchAt < FETCH_INTERVAL) return getTextbookCatalog()
  lastFetchAt = Date.now()
  try {
    const data = await cloudRequest<{ list?: unknown[] }>('/textbooks', { timeout: 15000 })
    const list = sortBooks((data?.list || []).map(sanitize).filter((x): x is Textbook => !!x))
    // 空目录也要写缓存：否则后台清空后会一直显示内置骨架
    writeCache(list)
    refreshCurrentFrom(list)
    logger.info('textbook.catalog.ok', { count: list.length })
    return list
  } catch (e) {
    logger.warn('textbook.catalog.fail', { msg: errText(e) })
  }
  return getTextbookCatalog()
}

export function getCurrentTextbook(): Textbook | null {
  try {
    const raw = uni.getStorageSync(CURRENT_KEY)
    if (!raw) return null
    return sanitize(typeof raw === 'string' ? JSON.parse(raw) : raw)
  } catch (_) {
    return null
  }
}

export function setCurrentTextbook(book: Textbook | null): void {
  try {
    if (!book) uni.removeStorageSync(CURRENT_KEY)
    else uni.setStorageSync(CURRENT_KEY, JSON.stringify(book))
  } catch (_) { /* ignore */ }
}

export function sameTextbook(a: Textbook | null, b: Textbook | null): boolean {
  if (!a || !b) return false
  if (a.id === b.id) return true
  // 内置骨架 id 与后台数字 id 不同，用教材身份兜底
  return a.stage === b.stage && a.grade === b.grade
    && a.publisher === b.publisher && a.semester === b.semester
}

/** 后台改名 / 改排序后，把手里的当前课本换成服务端版本（身份匹配即可）。 */
function refreshCurrentFrom(list: Textbook[]): void {
  const current = getCurrentTextbook()
  if (!current) return
  const match = list.find((b) => sameTextbook(current, b))
  if (!match) return
  if (match.id !== current.id || match.title !== current.title
    || match.publisher !== current.publisher || match.semester !== current.semester) {
    setCurrentTextbook(match)
  }
}

/* ---------------- 课本正文（逐页图） ---------------- */

const DETAIL_KEY = (id: string) => `elr-textbook-detail-v1-${id}`

/** 后台下发的数字 id；内置骨架 id 是 builtin-...，没有正文可拉。 */
export function isServerTextbookId(id: string): boolean {
  return /^\d+$/.test(String(id || ''))
}

function sanitizePage(raw: unknown): TextbookPage | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const pageNo = Math.floor(Number(r.page_no) || 0)
  const url = httpUrl(r.url)
  if (pageNo < 1 || !url) return null
  return {
    page_no: pageNo,
    url,
    width: Math.max(0, Math.floor(Number(r.width) || 0)),
    height: Math.max(0, Math.floor(Number(r.height) || 0)),
    bytes: Math.max(0, Math.floor(Number(r.bytes) || 0)),
  }
}

function sanitizeDetail(raw: unknown): TextbookDetail | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const textbook = sanitize(r.textbook)
  if (!textbook) return null
  const pages = (Array.isArray(r.pages) ? r.pages : [])
    .map(sanitizePage)
    .filter((p): p is TextbookPage => !!p)
    .sort((a, b) => a.page_no - b.page_no)
  return {
    textbook,
    page_count: pages.length || Math.max(0, Math.floor(Number(r.page_count) || 0)),
    pages,
  }
}

export function getCachedTextbookDetail(id: string): TextbookDetail | null {
  try {
    const raw = uni.getStorageSync(DETAIL_KEY(id))
    if (!raw) return null
    return sanitizeDetail(typeof raw === 'string' ? JSON.parse(raw) : raw)
  } catch (_) {
    return null
  }
}

/**
 * 打开一本书：`GET /textbooks/{id}` 一次取回元信息 + 逐页 URL。
 * 网络失败时回退到上次缓存；缓存也没有则抛错，由页面提示重试。
 */
export async function loadTextbookDetail(id: string): Promise<TextbookDetail> {
  if (!isServerTextbookId(id)) {
    throw new Error('这本课本还没有正文，请从课本列表选择后台导入的课本')
  }
  try {
    const data = await cloudRequest<unknown>(`/textbooks/${encodeURIComponent(id)}`, { timeout: 20000 })
    const detail = sanitizeDetail(data)
    if (!detail) throw new Error('课本详情格式不正确')
    try {
      uni.setStorageSync(DETAIL_KEY(id), JSON.stringify(detail))
    } catch (_) { /* 存储满忽略 */ }
    const current = getCurrentTextbook()
    if (current && (current.id === detail.textbook.id || sameTextbook(current, detail.textbook))) {
      setCurrentTextbook(detail.textbook)
    }
    logger.info('textbook.detail.ok', { id, pages: detail.pages.length })
    return detail
  } catch (e) {
    const cached = getCachedTextbookDetail(id)
    if (cached) {
      logger.warn('textbook.detail.fallback', { id, msg: errText(e) })
      return cached
    }
    throw e
  }
}
