// S3 判据（判据先行，2026-12-08）：结构化身份事实（ID-RAG 借鉴）。
// 目标：第一人称锚点必须建立在「事件真相源投影出的结构化身份事实」上，
//      不是读 state.json 缓存写死一句话，也不是把推断当事实。
// 借鉴社区（已查证，不重查）：
//   - arXiv 2509.25299 / ID-RAG：结构化身份知识图谱 > 隐式瞬态状态，按问句检索身份三元组；
//   - 本机 runtime-event-log.mjs：事件日志是真相源，state.json 是可重建缓存；
//   - 状态分级：observed/confirmed 进真相，inferred 只留证据。
// 红线：
//   - 三元组结构 subject/predicate/object + at/source_ref/status；
//   - 问句检索：问"在哪"→venue 事实，问"是谁"→identity 事实，不许一个答案糊所有问题；
//   - 锚点接事实源：state.json 被篡改/过期时，锚点仍从事件真相源读出正确场所；
//   - inferred 事件不进身份事实；
//   - 事件日志缺失时降级到 state.json，不抛异常。
// 被测路径可用 IDENTITY_FACTS_MODULE / IDENTITY_ANCHOR_MODULE 覆盖（仅供反向验证）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const factsModPath = process.env.IDENTITY_FACTS_MODULE
  ? fileURLToPath(process.env.IDENTITY_FACTS_MODULE)
  : path.join(ROOT, 'src', 'identity/identity-facts.mjs');
const anchorModPath = process.env.IDENTITY_ANCHOR_MODULE
  ? fileURLToPath(process.env.IDENTITY_ANCHOR_MODULE)
  : path.join(ROOT, 'src', 'identity/identity-anchor.mjs');
const facts = await import(pathToFileURL(factsModPath).href).catch(() => null);
const anchor = await import(pathToFileURL(anchorModPath).href).catch(() => null);

function ev(type, extra = {}, at = 1000, status = 'observed') {
  return { type, status, at, source_ref: 'qq-message', writer: 'runtime-event-bridge', ...extra };
}
function fixture(events, state = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'id-facts-'));
  const eventsFile = path.join(dir, 'runtime-events.jsonl');
  const stateFile = path.join(dir, 'shared-runtime-state.json');
  fs.writeFileSync(eventsFile, events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(stateFile, JSON.stringify({
    identity: '小吉', venue: 'qq', presence: 'PRESENT', generation: 1, updatedAt: 1000, fields: {}, ...state
  }), 'utf8');
  return { dir, eventsFile, stateFile };
}

test('B1 结构化身份事实：从事件真相源投影出三元组（我-此刻在-QQ / 我-名叫-小吉）', () => {
  assert.ok(facts, 'src/identity/identity-facts.mjs 必须存在（S3 实现）');
  assert.equal(typeof facts.buildIdentityFacts, 'function', 'buildIdentityFacts 必须是函数');
  const { eventsFile } = fixture([
    ev('venue-enter', { venue: 'qq' }, 1000),
    ev('presence-change', { presence: 'PRESENT' }, 1001)
  ]);
  const list = facts.buildIdentityFacts(eventsFile);
  assert.ok(Array.isArray(list) && list.length >= 2, '必须产出至少两条结构化事实');
  for (const f of list) {
    for (const k of ['subject', 'predicate', 'object', 'at', 'source_ref', 'status']) {
      assert.ok(k in f, `事实必须带 ${k} 字段`);
    }
  }
  const venueFact = list.find((f) => f.predicate === '此刻在');
  assert.ok(venueFact, '必须有「我-此刻在-X」venue 事实');
  assert.equal(venueFact.subject, '我', '主语必须是第一人称「我」');
  assert.equal(venueFact.object, 'QQ', 'venue=qq 时客体必须是 QQ');
  const nameFact = list.find((f) => f.predicate === '名叫');
  assert.ok(nameFact, '必须有「我-名叫-小吉」身份事实');
  assert.equal(nameFact.object, '小吉', '身份事实客体必须是小吉');
});

test('B2 按问句检索：问"在哪"给 venue 事实、问"是谁"给 identity 事实（不许一个答案糊所有问题）', () => {
  if (!facts) assert.fail('模块不存在');
  assert.equal(typeof facts.queryIdentityFacts, 'function', 'queryIdentityFacts 必须是函数');
  const { eventsFile } = fixture([
    ev('venue-enter', { venue: 'qq' }, 1000),
    ev('presence-change', { presence: 'PRESENT' }, 1001)
  ]);
  const list = facts.buildIdentityFacts(eventsFile);
  const where = facts.queryIdentityFacts(list, '你现在在哪？');
  assert.ok(where && where.length, '问"在哪"必须检索到事实');
  assert.equal(where[0].predicate, '此刻在', '问"在哪"应返回 venue 事实，不是身份事实');
  assert.equal(where[0].object, 'QQ', '问"在哪"答 QQ');
  const who = facts.queryIdentityFacts(list, '你是谁？');
  assert.ok(who && who.length, '问"是谁"必须检索到事实');
  assert.equal(who[0].predicate, '名叫', '问"是谁"应返回 identity 事实，不是 venue 事实');
  assert.equal(who[0].object, '小吉', '问"是谁"答小吉');
});

test('B3 锚点建立在事实源上：state.json 被篡改成 home，事件真相仍是 qq → 锚点必须说 QQ', () => {
  if (!facts || !anchor) assert.fail('模块不存在');
  assert.equal(typeof anchor.renderIdentityAnchorFromFile, 'function', 'renderIdentityAnchorFromFile 必须存在');
  // P0：fixture 必须用当前时钟，否则会被时效判定降时态，干扰本判据测的「真相源优先」。
  const { eventsFile, stateFile } = fixture(
    [ev('venue-enter', { venue: 'qq' }, Date.now())],
    { venue: 'home', presence: 'AWAY' } // 缓存被篡改/过期
  );
  const line = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile);
  assert.match(line, /我现在在 QQ/, '缓存说 home 但真相源说 qq → 锚点必须跟真相源说 QQ');
  assert.doesNotMatch(line, /我现在在家/, '不许被篡改的缓存带偏');
  // 反向：事件更新成 playground，锚点必须跟着变（证明不是写死 QQ）
  // P2：resolveConflict 在同 status/同时间/同来源时稳定取首条，故让 playground 明确更新（+1000ms）才代表"真相更新"。
  const pg = fixture([ev('venue-enter', { venue: 'qq' }, Date.now()), ev('venue-enter', { venue: 'playground' }, Date.now() + 1000)],
    { venue: 'home' });
  const line2 = anchor.renderIdentityAnchorFromFile(pg.stateFile, pg.eventsFile);
  assert.match(line2, /我现在在电脑里/, '事件真相变 playground → 锚点必须跟着变');
  assert.doesNotMatch(line2, /我现在在 QQ/, 'venue 变了不许仍说 QQ');
});

test('B4 确定性：同一事件日志两次投影逐字一致（可重建缓存纪律）', () => {
  if (!facts) assert.fail('模块不存在');
  const { eventsFile } = fixture([
    ev('venue-enter', { venue: 'qq' }, 1000),
    ev('venue-enter', { venue: 'playground' }, 2000),
    ev('presence-change', { presence: 'AWAY' }, 3000)
  ]);
  assert.deepEqual(facts.buildIdentityFacts(eventsFile), facts.buildIdentityFacts(eventsFile),
    '同日志两次投影必须逐字一致');
});

test('B5 状态分级：inferred 事件不进身份事实（observed 的 QQ 不被 inferred 的 home 顶掉）', () => {
  if (!facts) assert.fail('模块不存在');
  const { eventsFile } = fixture([
    ev('venue-enter', { venue: 'qq' }, 1000, 'observed'),
    ev('venue-enter', { venue: 'home' }, 2000, 'inferred')
  ]);
  const list = facts.buildIdentityFacts(eventsFile);
  const venueFacts = list.filter((f) => f.predicate === '此刻在');
  assert.ok(venueFacts.length, '必须有 venue 事实');
  assert.equal(venueFacts[0].object, 'QQ', 'inferred 的 home 不许顶掉 observed 的 QQ');
  assert.equal(venueFacts[0].status, 'observed', '事实状态必须是 observed/confirmed');
});

test('B6 降级鲁棒：事件日志不存在时不抛异常，锚点退回 state.json', () => {
  if (!facts || !anchor) assert.fail('模块不存在');
  const { eventsFile, stateFile } = fixture([], { venue: 'home' });
  fs.unlinkSync(eventsFile); // 真相源缺失
  assert.doesNotThrow(() => facts.buildIdentityFacts(eventsFile), 'buildIdentityFacts 缺文件不许抛');
  const line = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile);
  assert.match(line, /我现在在家/, '真相源缺失时降级到 state.json（缓存）');
});
