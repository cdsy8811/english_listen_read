import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryDb, setDbForTest, initDatabase } from '../src/utils/db.ts'
import * as repo from '../src/services/storage.ts'
import { applyRemoteChange, claimLocalData, toRemoteData } from '../src/services/sync.ts'
import {
  getMeta, listOutbox, listTombstones, markDirty, META_OWNER, setMeta,
} from '../src/services/sync-store.ts'

function freshDb() {
  const db = createMemoryDb()
  setDbForTest(db)
  return db
}

test('同步队列：业务写入自动入队，删除改记墓碑', async () => {
  freshDb()
  await initDatabase()

  const unit = await repo.createUnit('Unit 1', '_doc/local-cover.jpg')
  await repo.renameUnit(unit.id, 'Unit 1A')
  const word = {
    ...repo.draftToWord(
      { word: 'apple', phonetic: '/ˈæpl/', pos: 'n.', translation: '苹果' }, unit.id, 0,
    ),
    id: 'w_sync_1',
    audio_path: '_doc/audio/abc.mp3',
  }
  await repo.saveWords([word])

  let outbox = await listOutbox()
  assert.ok(outbox.some((r) => r.entity === 'unit' && r.id === unit.id))
  assert.ok(outbox.some((r) => r.entity === 'word' && r.id === word.id))

  await repo.saveSetting('speed', 1.5)
  outbox = await listOutbox()
  assert.ok(outbox.some((r) => r.entity === 'setting' && r.id === 'default'))

  await repo.deleteWord(word.id)
  outbox = await listOutbox()
  assert.equal(outbox.some((r) => r.entity === 'word' && r.id === word.id), false)
  const tombstones = await listTombstones()
  assert.ok(tombstones.some((r) => r.entity === 'word' && r.id === word.id))
})

test('上传映射：本机图片 / 音频路径不跨设备同步', async () => {
  const unit = toRemoteData('unit', {
    title: 'Unit 2', source_img: '_doc/cover.jpg', created_at: 123,
  })
  assert.equal(unit?.source_img, '')

  const httpUnit = toRemoteData('unit', {
    title: 'Unit 2', source_img: 'https://cdn.example.com/a.jpg', created_at: 123,
  })
  assert.equal(httpUnit?.source_img, 'https://cdn.example.com/a.jpg')

  const word = toRemoteData('word', {
    unit_id: 'u_1', word: 'apple', translation: '苹果', audio_path: '_doc/audio/a.mp3',
    sort: 1, wrong: 1, wrong_count: 3,
  })
  assert.equal(word?.audio_path, '')
  assert.equal(word?.wrong, 1)
  assert.equal(word?.wrong_count, 3)
})

test('拉取落地：单元 / 词条 / 练习成绩 / 跟读 / 学习记录 / 设置', async () => {
  freshDb()
  await initDatabase()
  const ts = Date.now()

  await applyRemoteChange({
    entity: 'unit', op: 'upsert', id: 'u_remote', updated_at_ms: ts,
    data: { title: '远端单元', source_img: '', created_at: ts },
  })
  await applyRemoteChange({
    entity: 'word', op: 'upsert', id: 'w_remote', updated_at_ms: ts,
    data: { unit_id: 'u_remote', word: 'banana', translation: '香蕉', sort: 1 },
  })
  await applyRemoteChange({
    entity: 'practice_record', op: 'upsert', id: 'r_remote', updated_at_ms: ts,
    data: { word_id: 'w_remote', mode: '2.2', score: 88, input_type: 'input', created_at: ts },
  })
  await applyRemoteChange({
    entity: 'read_article', op: 'upsert', id: 'ra_remote', updated_at_ms: ts,
    data: { title: '远端短文', sentences: ['Hello.'], translations: ['你好。'], created_at: ts },
  })
  await applyRemoteChange({
    entity: 'read_record', op: 'upsert', id: 'rr_remote', updated_at_ms: ts,
    data: { article_id: 'ra_remote', sentence_index: 0, asr_text: 'hello', score: 100, created_at: ts },
  })
  await applyRemoteChange({
    entity: 'study_session', op: 'upsert', id: 'ss_remote', updated_at_ms: ts,
    data: {
      kind: 'practice', mode: '2.2', title: '远端单元', started_at: ts, ended_at: ts + 1000,
      duration_sec: 1, total: 1, answered: 1, passed: 1, avg_score: 88, created_at: ts,
    },
  })
  await applyRemoteChange({
    entity: 'setting', op: 'upsert', id: 'default', updated_at_ms: ts,
    data: { payload: { speed: 1.8, advanceMode: 'timer' } },
  })

  assert.equal((await repo.listUnits()).length, 1)
  assert.equal((await repo.listWords('u_remote'))[0].word, 'banana')
  assert.equal((await repo.listRecords('w_remote'))[0].score, 88)
  assert.deepEqual((await repo.getArticle('ra_remote'))?.sentences, ['Hello.'])
  assert.deepEqual((await repo.getArticle('ra_remote'))?.translations, ['你好。'])
  assert.equal((await repo.listReadRecords('ra_remote'))[0].score, 100)
  assert.equal((await repo.listStudySessions())[0].avg_score, 88)
  const settings = await repo.loadSettings()
  assert.equal(settings.speed, 1.8)
  assert.equal(settings.advanceMode, 'timer')
})

test('拉取落地：服务端空封面 / 音频不覆盖本机路径', async () => {
  freshDb()
  await initDatabase()
  // 比本地入队时间晚，模拟「服务端版本更新」，确保会走应用分支。
  const ts = Date.now() + 1000
  const unit = await repo.createUnit('封面单元', '_doc/cover-local.jpg')
  await applyRemoteChange({
    entity: 'unit', op: 'upsert', id: unit.id, updated_at_ms: ts,
    data: { title: '封面单元', source_img: '', created_at: ts },
  })
  assert.equal((await repo.getUnit(unit.id))?.source_img, '_doc/cover-local.jpg')

  const word = { ...repo.draftToWord({ word: 'apple', phonetic: '', pos: '', translation: '苹果' }, unit.id, 0), id: 'w_audio' }
  await repo.saveWords([{ ...word, audio_path: '_doc/audio/local.mp3' }])
  await applyRemoteChange({
    entity: 'word', op: 'upsert', id: 'w_audio', updated_at_ms: ts,
    data: { unit_id: unit.id, word: 'apple', translation: '苹果', audio_path: '' },
  })
  assert.equal((await repo.getWord('w_audio'))?.audio_path, '_doc/audio/local.mp3')
})

test('拉取冲突：本地更新的记录不会被服务端旧版本覆盖', async () => {
  freshDb()
  await initDatabase()
  const ts = Date.now()
  await applyRemoteChange({
    entity: 'word', op: 'upsert', id: 'w_conflict', updated_at_ms: ts,
    data: { unit_id: 'u_1', word: 'apple', translation: '苹果' },
  })

  // 本地刚改过（比远端新），merge 时保留本地
  const localTs = ts + 5000
  await repo.saveWord({ ...(await repo.getWord('w_conflict'))!, translation: '本地新释义' })
  await markDirty('word', 'w_conflict', localTs)

  const result = await applyRemoteChange({
    entity: 'word', op: 'upsert', id: 'w_conflict', updated_at_ms: ts + 1000,
    data: { unit_id: 'u_1', word: 'apple', translation: '服务端旧释义' },
  })
  assert.equal(result, 'skipped')
  assert.equal((await repo.getWord('w_conflict'))?.translation, '本地新释义')
})

test('拉取删除：删单元 / 短文时同步清掉子记录', async () => {
  freshDb()
  await initDatabase()
  const ts = Date.now()

  await applyRemoteChange({
    entity: 'unit', op: 'upsert', id: 'u_del', updated_at_ms: ts,
    data: { title: '待删单元', created_at: ts },
  })
  await applyRemoteChange({
    entity: 'word', op: 'upsert', id: 'w_del', updated_at_ms: ts,
    data: { unit_id: 'u_del', word: 'apple' },
  })
  await applyRemoteChange({ entity: 'unit', op: 'delete', id: 'u_del', updated_at_ms: ts + 1 })
  assert.equal((await repo.listWords('u_del')).length, 0)
  assert.equal((await repo.getUnit('u_del')), null)

  await applyRemoteChange({
    entity: 'read_article', op: 'upsert', id: 'ra_del', updated_at_ms: ts,
    data: { title: '待删短文', sentences: ['A.'], created_at: ts },
  })
  await applyRemoteChange({
    entity: 'read_record', op: 'upsert', id: 'rr_del', updated_at_ms: ts,
    data: { article_id: 'ra_del', sentence_index: 0, score: 50, created_at: ts },
  })
  await applyRemoteChange({ entity: 'read_article', op: 'delete', id: 'ra_del', updated_at_ms: ts + 1 })
  assert.equal((await repo.getArticle('ra_del')), null)
  assert.equal((await repo.listReadRecords('ra_del')).length, 0)
})

test('换账号：上一个账号的本机数据不会推给新账号', async () => {
  freshDb()
  await initDatabase()
  await setMeta(META_OWNER, 'au_old')
  await repo.createUnit('旧账号单元')

  await claimLocalData('au_new')
  assert.equal(await getMeta(META_OWNER), 'au_new')
  assert.equal((await repo.listUnits()).length, 0)

  // 新账号自己的本地数据保留并登记为待同步
  const unit = await repo.createUnit('新账号单元')
  await claimLocalData('au_new')
  assert.equal((await repo.listUnits()).length, 1)
  const outbox = await listOutbox()
  assert.ok(outbox.some((r) => r.entity === 'unit' && r.id === unit.id))
})
