/**
 * 云同步本地队列：待推送（outbox）、删除墓碑、游标等元信息。
 *
 * 设计要点：
 * - 业务写入先落本地 SQLite，成功后再入队，断网不阻塞练习；
 * - 同一条记录只保留最后一次待推送，避免刷题时队列膨胀；
 * - 删除必须留墓碑，否则 pull 会把服务端旧记录拉回来；
 * - 本文件只管 SQL，不发网络请求（网络在 services/sync.ts）。
 */
import { getDb } from '../utils/db.ts'

export type SyncEntity =
  | 'unit'
  | 'word'
  | 'practice_record'
  | 'read_article'
  | 'read_record'
  | 'study_session'
  | 'setting'

export type SyncOp = 'upsert' | 'delete'

export interface OutboxRow {
  entity: SyncEntity
  id: string
  op: SyncOp
  updated_at_ms: number
}

export interface TombstoneRow {
  entity: SyncEntity
  id: string
  deleted_at_ms: number
}

const db = () => getDb()

/** 业务写成功 → 入队。同 id 覆盖，时间取最后一次写入。 */
export async function markDirty(entity: SyncEntity, id: string, ts = Date.now()): Promise<void> {
  // 先删墓碑：同一个 id 被重新创建时，旧的删除意图必须失效。
  await db().exec('DELETE FROM sync_tombstone WHERE id = ?', [id])
  await db().exec(
    'INSERT OR REPLACE INTO sync_outbox (entity, id, op, updated_at_ms) VALUES (?, ?, ?, ?)',
    [entity, id, 'upsert', ts],
  )
}

/** 本地删除 → 清掉待推送的 upsert，改记墓碑。 */
export async function markDeleted(entity: SyncEntity, id: string, ts = Date.now()): Promise<void> {
  await db().exec('DELETE FROM sync_outbox WHERE id = ?', [id])
  await db().exec(
    'INSERT OR REPLACE INTO sync_tombstone (entity, id, deleted_at_ms) VALUES (?, ?, ?)',
    [entity, id, ts],
  )
}

export async function listOutbox(limit = 500): Promise<OutboxRow[]> {
  const n = Math.max(1, Math.min(500, Math.floor(limit)))
  return db().all<OutboxRow>(`SELECT * FROM sync_outbox ORDER BY updated_at_ms ASC LIMIT ${n}`)
}

export async function listTombstones(limit = 500): Promise<TombstoneRow[]> {
  const n = Math.max(1, Math.min(500, Math.floor(limit)))
  return db().all<TombstoneRow>(`SELECT * FROM sync_tombstone ORDER BY deleted_at_ms ASC LIMIT ${n}`)
}

export async function getDirty(entity: SyncEntity, id: string): Promise<OutboxRow | null> {
  const rows = await db().all<OutboxRow>(
    'SELECT * FROM sync_outbox WHERE id = ? LIMIT 1', [id],
  )
  const row = rows[0]
  return row && row.entity === entity ? row : null
}

export async function clearDirty(id: string): Promise<void> {
  await db().exec('DELETE FROM sync_outbox WHERE id = ?', [id])
}

export async function clearTombstone(id: string): Promise<void> {
  await db().exec('DELETE FROM sync_tombstone WHERE id = ?', [id])
}

export async function pendingCount(): Promise<{ queued: number; tombstones: number }> {
  const queued = await db().all<OutboxRow>('SELECT * FROM sync_outbox')
  const tombstones = await db().all<TombstoneRow>('SELECT * FROM sync_tombstone')
  return { queued: queued.length, tombstones: tombstones.length }
}

/* ---------------- 元信息 ---------------- */

export async function getMeta(key: string): Promise<string> {
  const rows = await db().all<{ value?: string }>('SELECT * FROM sync_meta WHERE key = ? LIMIT 1', [key])
  return rows[0]?.value ? String(rows[0].value) : ''
}

export async function setMeta(key: string, value: string): Promise<void> {
  await db().exec('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key, value])
}

export const META_CURSOR = 'cursor'
export const META_LAST_SYNC = 'last_synced_at'
export const META_OWNER = 'owner_uuid'

export async function getCursor(): Promise<number> {
  const n = Number(await getMeta(META_CURSOR))
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export async function setCursor(cursor: number): Promise<void> {
  await setMeta(META_CURSOR, String(Math.max(0, Math.floor(cursor))))
}
