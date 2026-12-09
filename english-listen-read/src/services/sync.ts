/**
 * 云端增量同步：本地 SQLite 是主库，登录后把 dirty 队列 push 上去，再按游标 pull 回来。
 *
 * - 业务写入永不等待网络：写本地 + 入队即返回；
 * - push 先于 pull，避免刚做完的题被服务端旧数据覆盖；
 * - 拉取时若本地有更新的 dirty 记录，跳过该条，留给下一轮 push；
 * - 冲突策略与服务端一致：client_updated_at_ms 大者胜。
 */
import { cloudRequest, CloudApiError } from '../api/cloud.ts'
import { clearUserData, getDb } from '../utils/db.ts'
import { errText, logger } from '../utils/log.ts'
import { parseSentences, parseTranslations } from './passage.ts'
import { loadSession, expireSession } from './session.ts'
import { loadSettings } from './storage.ts'
import {
  clearDirty, clearTombstone, getCursor, getDirty, getMeta, listOutbox, listTombstones,
  META_LAST_SYNC, markDirty, pendingCount, setCursor, setMeta,
  type SyncEntity,
} from './sync-store.ts'

export interface SyncResult {
  ok: boolean
  pushed: number
  pulled: number
  /** 未登录 / 并发同步 / 网络失败等原因 */
  reason?: string
}

interface RemoteChange {
  entity: SyncEntity
  op: 'upsert' | 'delete'
  id: string
  seq?: number
  updated_at_ms?: number
  data?: Record<string, unknown>
}

interface PullResponse {
  changes: RemoteChange[]
  next_cursor: number
  has_more: boolean
  server_time_ms?: number
}

interface PushResponse {
  results: Array<{
    entity: SyncEntity
    id: string
    op: 'upsert' | 'delete'
    status: 'applied' | 'stale' | 'invalid'
    message?: string
    seq?: number | null
  }>
  next_cursor?: number
}

const MAX_BATCH = 500
const MAX_PUSH_ROUNDS = 20
const MAX_PULL_ROUNDS = 200

const str = (v: unknown, max = 100000): string => (typeof v === 'string' ? v.slice(0, max) : '')
const int = (v: unknown): number => (Number.isFinite(Number(v)) ? Math.floor(Number(v)) : 0)
/** 本机绝对路径跨设备无效；只接受可下载的 http(s) 地址。 */
const remotePath = (v: unknown): string => {
  const s = str(v, 500)
  return /^https?:\/\//i.test(s) ? s : ''
}

/** 本地行 → 服务端 data（字段名与 admin/docs/API.md 对齐）。 */
export function toRemoteData(
  entity: SyncEntity,
  row: Record<string, unknown>,
): Record<string, unknown> | null {
  switch (entity) {
    case 'unit':
      return {
        title: str(row.title, 255),
        source_img: remotePath(row.source_img),
        created_at: int(row.created_at),
      }
    case 'word':
      return {
        unit_id: str(row.unit_id, 64),
        word: str(row.word, 128),
        phonetic_uk: str(row.phonetic_uk, 128),
        phonetic_us: str(row.phonetic_us, 128),
        pos: str(row.pos, 64),
        translation: str(row.translation, 20000),
        example: str(row.example, 20000),
        // 音频按文本重新合成，不上传本机路径
        audio_path: '',
        sort: int(row.sort),
        wrong: int(row.wrong) ? 1 : 0,
        wrong_count: Math.max(0, int(row.wrong_count)),
      }
    case 'practice_record':
      return {
        word_id: str(row.word_id, 64),
        mode: str(row.mode, 16),
        input_type: str(row.input_type, 16),
        raw_text: str(row.raw_text, 20000),
        asr_text: str(row.asr_text, 20000),
        score: int(row.score),
        detail_json: str(row.detail_json, 200000),
        created_at: int(row.created_at),
      }
    case 'read_article':
      return {
        title: str(row.title, 255),
        source_img: remotePath(row.source_img),
        sentences: parseSentences(str(row.content, 200000)),
        translations: parseTranslations(str(row.translations, 200000)),
        created_at: int(row.created_at),
      }
    case 'read_record':
      return {
        article_id: str(row.article_id, 64),
        sentence_index: Math.max(0, int(row.sentence_index)),
        asr_text: str(row.asr_text, 20000),
        score: int(row.score),
        detail_json: str(row.detail_json, 200000),
        created_at: int(row.created_at),
      }
    case 'study_session':
      return {
        kind: str(row.kind, 16),
        mode: str(row.mode, 16),
        unit_id: str(row.unit_id, 64),
        title: str(row.title, 255),
        started_at: int(row.started_at),
        ended_at: int(row.ended_at),
        duration_sec: Math.max(0, int(row.duration_sec)),
        total: Math.max(0, int(row.total)),
        answered: Math.max(0, int(row.answered)),
        passed: Math.max(0, int(row.passed)),
        avg_score: int(row.avg_score),
        created_at: int(row.created_at),
      }
    default:
      return null
  }
}

/** 远端拉回的 data → 本地 SQL（绕过 storage.ts，避免再次入队）。 */
export async function applyRemoteChange(change: RemoteChange): Promise<'applied' | 'skipped'> {
  const db = getDb()
  const { entity, id } = change

  if (change.op === 'delete') {
    switch (entity) {
      case 'unit':
        await db.exec('DELETE FROM word WHERE unit_id = ?', [id])
        await db.exec('DELETE FROM unit WHERE id = ?', [id])
        break
      case 'read_article':
        await db.exec('DELETE FROM read_record WHERE article_id = ?', [id])
        await db.exec('DELETE FROM read_article WHERE id = ?', [id])
        break
      case 'word':
        await db.exec('DELETE FROM word WHERE id = ?', [id])
        break
      case 'practice_record':
        await db.exec('DELETE FROM practice_record WHERE id = ?', [id])
        break
      case 'read_record':
        await db.exec('DELETE FROM read_record WHERE id = ?', [id])
        break
      case 'study_session':
        await db.exec('DELETE FROM study_session WHERE id = ?', [id])
        break
      case 'setting':
        break
    }
    await clearDirty(id)
    await clearTombstone(id)
    return 'applied'
  }

  const data = change.data || {}
  const remoteTs = int(change.updated_at_ms)

  // 本地有更新的修改尚未推送：保留本地，下一轮 push 覆盖服务端。
  const dirty = await getDirty(entity, id)
  if (dirty && dirty.updated_at_ms > remoteTs) return 'skipped'

  switch (entity) {
    case 'unit': {
      const remoteImg = remotePath(data.source_img)
      const localImg = remoteImg ? '' : await localString('unit', id, 'source_img')
      await db.exec(
        'INSERT OR REPLACE INTO unit (id, title, source_img, created_at) VALUES (?, ?, ?, ?)',
        [id, str(data.title, 255), remoteImg || localImg, int(data.created_at)],
      )
      break
    }
    case 'word': {
      const remoteAudio = remotePath(data.audio_path)
      const localAudio = remoteAudio ? '' : await localString('word', id, 'audio_path')
      await db.exec(
        `INSERT OR REPLACE INTO word
          (id, unit_id, word, phonetic_uk, phonetic_us, pos, translation, example, audio_path, sort, wrong, wrong_count)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, str(data.unit_id, 64), str(data.word, 128), str(data.phonetic_uk, 128),
          str(data.phonetic_us, 128), str(data.pos, 64), str(data.translation, 20000),
          str(data.example, 20000), remoteAudio || localAudio, int(data.sort),
          int(data.wrong) ? 1 : 0, Math.max(0, int(data.wrong_count)),
        ],
      )
      break
    }
    case 'practice_record':
      await db.exec(
        `INSERT OR REPLACE INTO practice_record
          (id, word_id, mode, input_type, raw_text, asr_text, score, detail_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, str(data.word_id, 64), str(data.mode, 16), str(data.input_type, 16),
          str(data.raw_text, 20000), str(data.asr_text, 20000), int(data.score),
          str(data.detail_json, 200000), int(data.created_at),
        ],
      )
      break
    case 'read_article': {
      const sentences = Array.isArray(data.sentences) ? data.sentences.map((s) => str(s, 2000)) : []
      const translations = Array.isArray(data.translations)
        ? data.translations.map((s) => str(s, 300))
        : []
      const remoteImg = remotePath(data.source_img)
      const localImg = remoteImg ? '' : await localString('read_article', id, 'source_img')
      await db.exec(
        `INSERT OR REPLACE INTO read_article (id, title, source_img, content, translations, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
        [
          id, str(data.title, 255), remoteImg || localImg,
          JSON.stringify(sentences), JSON.stringify(translations), int(data.created_at),
        ],
      )
      break
    }
    case 'read_record':
      await db.exec(
        `INSERT OR REPLACE INTO read_record
          (id, article_id, sentence_index, asr_text, score, detail_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          id, str(data.article_id, 64), Math.max(0, int(data.sentence_index)),
          str(data.asr_text, 20000), int(data.score), str(data.detail_json, 200000),
          int(data.created_at),
        ],
      )
      break
    case 'study_session':
      await db.exec(
        `INSERT OR REPLACE INTO study_session
          (id, kind, mode, unit_id, title, started_at, ended_at, duration_sec, total, answered, passed, avg_score, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, str(data.kind, 16), str(data.mode, 16), str(data.unit_id, 64), str(data.title, 255),
          int(data.started_at), int(data.ended_at), Math.max(0, int(data.duration_sec)),
          Math.max(0, int(data.total)), Math.max(0, int(data.answered)),
          Math.max(0, int(data.passed)), int(data.avg_score), int(data.created_at),
        ],
      )
      break
    case 'setting': {
      const payload = (data.payload && typeof data.payload === 'object')
        ? data.payload as Record<string, unknown>
        : {}
      for (const [key, value] of Object.entries(payload)) {
        await db.exec('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, JSON.stringify(value)])
      }
      break
    }
    default:
      return 'skipped'
  }

  await clearDirty(id)
  await clearTombstone(id)
  return 'applied'
}

/** 本机路径不参与同步，但拉取时不能把本地已有的封面 / 音频路径清空。 */
async function localString(table: string, id: string, column: string): Promise<string> {
  const rows = await getDb().all<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [id])
  return rows[0] ? String(rows[0][column] ?? '') : ''
}

async function localRow(entity: SyncEntity, id: string): Promise<Record<string, unknown> | null> {
  const db = getDb()
  const table = entity === 'setting' ? 'settings' : entity
  if (entity === 'setting') return { payload: await loadSettings() }
  const rows = await db.all<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [id])
  return rows[0] || null
}

async function pushOnce(): Promise<{ sent: number; applied: number; stale: number; invalid: number }> {
  const outbox = await listOutbox(MAX_BATCH)
  const tombstones = await listTombstones(Math.max(0, MAX_BATCH - outbox.length))
  const changes: Array<Record<string, unknown>> = []

  for (const row of outbox) {
    const data = await localRow(row.entity, row.id)
    if (!data) {
      // 本地已不存在（删除时只留了墓碑走另一条队列），避免空 upsert。
      await clearDirty(row.id)
      continue
    }
    changes.push({
      entity: row.entity,
      op: 'upsert',
      id: row.id,
      client_updated_at_ms: row.updated_at_ms,
      data: row.entity === 'setting' ? { payload: data.payload } : toRemoteData(row.entity, data),
    })
  }

  for (const t of tombstones) {
    changes.push({
      entity: t.entity,
      op: 'delete',
      id: t.id,
      client_updated_at_ms: t.deleted_at_ms,
    })
  }

  if (!changes.length) return { sent: 0, applied: 0, stale: 0, invalid: 0 }

  const res = await cloudRequest<PushResponse>('/sync/push', {
    method: 'POST',
    data: { changes },
    timeout: 60000,
  })

  let applied = 0
  let stale = 0
  let invalid = 0
  for (const r of res.results || []) {
    if (r.status === 'applied') {
      applied++
      await clearDirty(r.id)
      await clearTombstone(r.id)
    } else if (r.status === 'stale') {
      stale++
      // 服务端版本更新：清掉本地待推送，pull 会拿回服务端版本。
      await clearDirty(r.id)
      await clearTombstone(r.id)
    } else {
      invalid++
      // 参数非法重试也不会成功，清掉避免堵住队列。
      await clearDirty(r.id)
      await clearTombstone(r.id)
      logger.warn('sync.push.invalid', { entity: r.entity, msg: r.message || '' })
    }
  }

  return { sent: changes.length, applied, stale, invalid }
}

async function pullOnce(): Promise<{ applied: number; hasMore: boolean }> {
  const cursor = await getCursor()
  const res = await cloudRequest<PullResponse>('/sync/pull', {
    method: 'GET',
    data: { cursor, limit: MAX_BATCH },
    timeout: 60000,
  })

  let applied = 0
  for (const change of res.changes || []) {
    if (!change?.entity || !change?.id) continue
    try {
      if (await applyRemoteChange(change) === 'applied') applied++
    } catch (e) {
      logger.warn('sync.pull.apply.fail', { entity: change.entity, msg: errText(e) })
    }
  }

  const next = int(res.next_cursor)
  if (next > cursor) await setCursor(next)
  return { applied, hasMore: Boolean(res.has_more) }
}

let running: Promise<SyncResult> | null = null

/** 手动 / 自动同步共用入口；并发调用复用同一个 Promise。 */
export function syncNow(reason = 'manual'): Promise<SyncResult> {
  if (running) return running
  running = doSync(reason).finally(() => { running = null })
  return running
}

async function doSync(reason: string): Promise<SyncResult> {
  const session = loadSession()
  if (!session?.token) return { ok: false, pushed: 0, pulled: 0, reason: '未登录' }

  const t0 = Date.now()
  let pushed = 0
  let pulled = 0

  try {
    for (let i = 0; i < MAX_PUSH_ROUNDS; i++) {
      const r = await pushOnce()
      pushed += r.applied
      if (!r.sent) break
    }

    for (let i = 0; i < MAX_PULL_ROUNDS; i++) {
      const r = await pullOnce()
      pulled += r.applied
      if (!r.hasMore) break
    }

    await setMeta(META_LAST_SYNC, String(Date.now()))
    logger.info('sync.ok', { reason, pushed, pulled, ms: Date.now() - t0 })
    return { ok: true, pushed, pulled }
  } catch (e) {
    if (e instanceof CloudApiError && (e.code === 2000 || e.status === 401)) {
      expireSession()
      return { ok: false, pushed, pulled, reason: '登录已失效' }
    }
    logger.warn('sync.fail', { reason, pushed, pulled, ms: Date.now() - t0, msg: errText(e) })
    return { ok: false, pushed, pulled, reason: errText(e) }
  } finally {
    // 内存降级库是防抖落盘；同步结束立刻写一次，避免游标 / 拉回的数据留在内存里
    getDb().flushNow?.()
  }
}

let lastAutoAt = 0

/** 前台 / 离开练习页时的轻量同步：60 秒内只跑一次，失败静默。 */
export async function autoSync(reason = 'auto'): Promise<void> {
  if (!loadSession()?.token) return
  const pending = await pendingCount()
  const hasPending = pending.queued + pending.tombstones > 0
  // 没有新数据时 60 秒内不重复拉取；有新数据则立即尝试（离线时下次前台继续重试）。
  if (!hasPending && Date.now() - lastAutoAt < 60000) return
  lastAutoAt = Date.now()
  const r = await syncNow(reason)
  if (!r.ok && r.reason) logger.debug('sync.auto.skip', { reason: r.reason })
}

export async function lastSyncedAt(): Promise<number> {
  return int(await getMeta(META_LAST_SYNC))
}

/** 首次登录：把「归属未知」的本地数据认领给当前账号。 */
export async function claimLocalData(ownerUuid: string): Promise<void> {
  const owner = await getMeta('owner_uuid')
  const firstBind = !owner || owner !== ownerUuid
  if (!firstBind) return

  if (owner) {
    // 上一个账号的数据不能推给新账号
    await clearUserData()
  }
  await setMeta('owner_uuid', ownerUuid)
  // 首次绑定 / 换账号：把本机已有内容登记为待同步（老版本升级上来的数据）。
  // 同一账号重复登录不再重登记，避免用旧本地数据覆盖其它设备的新版本。
  await enqueueExistingData()
}

async function enqueueExistingData(): Promise<void> {
  const db = getDb()
  const tables: Array<{ entity: SyncEntity; table: string }> = [
    { entity: 'unit', table: 'unit' },
    { entity: 'word', table: 'word' },
    { entity: 'practice_record', table: 'practice_record' },
    { entity: 'read_article', table: 'read_article' },
    { entity: 'read_record', table: 'read_record' },
    { entity: 'study_session', table: 'study_session' },
  ]
  for (const t of tables) {
    const rows = await db.all<{ id?: string }>(`SELECT id FROM ${t.table}`)
    for (const r of rows) if (r.id) await markDirty(t.entity, String(r.id))
  }
  const settings = await db.all<{ key?: string }>('SELECT key FROM settings')
  if (settings.length) await markDirty('setting', 'default')
}
