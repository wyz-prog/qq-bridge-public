// 微型搬运工厂批量直测（第 19 批）：10 个单函数模块。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import nodePath from 'node:path';

import { createRecordSessionSnapshot } from '../src/bridge-record-session-snapshot.js';
import { createTouchCollectedManifest } from '../src/bridge-touch-collected-manifest.js';
import { createPlanStableDedup } from '../src/bridge-plan-stable-dedup.js';
import { createStartLifeConsolidation } from '../src/bridge-start-life-consolidation.js';
import { createForceBreakStuckTurn } from '../src/bridge-force-break-stuck-turn.js';
import { createFindLocalReplyInfo } from '../src/bridge-find-local-reply-info.js';
import { createLastQzonePostAt } from '../src/bridge-last-qzone-post-at.js';
import { createScheduleDiaryAudit } from '../src/bridge-schedule-diary-audit.js';
import { createBuildIntentNudgeLine } from '../src/bridge-build-intent-nudge-line.js';
import { createCatalogTierCanSeeImages } from '../src/bridge-catalog-tier-can-see-images.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

function withTimers(fn) {
  const realSet = globalThis.setTimeout;
  const realInt = globalThis.setInterval;
  const realClear = globalThis.clearTimeout;
  const timeouts = [];
  const intervals = [];
  globalThis.setTimeout = (cb, ms) => { const t = { cb, ms, unref() { this.unrefed = true; } }; timeouts.push(t); return t; };
  globalThis.setInterval = (cb, ms) => { const t = { cb, ms, unref() { this.unrefed = true; } }; intervals.push(t); return t; };
  globalThis.clearTimeout = () => {};
  try { return fn({ timeouts, intervals }); } finally {
    globalThis.setTimeout = realSet;
    globalThis.setInterval = realInt;
    globalThis.clearTimeout = realClear;
  }
}

// 1) recordSessionSnapshot
{
  const logs = [];
  const remembered = [];
  const ingests = [];
  const records = [];
  const rebuilt = [];
  const sessionModels = new Map([['s1', { provider: 'p', model: 'm' }]]);
  const f = createRecordSessionSnapshot({
    log: (...a) => logs.push(a.join(' ')),
    rememberModel: (sid, sel) => remembered.push({ sid, sel }),
    rebuildInFlightCollector: (sid, recs) => rebuilt.push({ sid, recs }),
    sessionModels,
    tokenLedger: {
      ingestBaseline: (v) => ingests.push(v),
      ingestSnapshotRecords: (v) => records.push(v),
    },
    nominalModel: () => 'nominal',
    cfg: { dsh: { provider: 'dshp' } },
  });
  f('s1', null);
  assert.equal(remembered.length, 0, '没快照直接返回');
  f('s1', {
    projections: { values: { modelSelection: { lastUsed: { provider: 'p', model: 'm' } } } },
    records: [1, 2],
  });
  assert.deepEqual(remembered[0].sel, { provider: 'p', model: 'm' });
  assert.equal(ingests[0].model, 'm', '已知模型优先');
  assert.equal(ingests[0].provider, 'p');
  assert.equal(records[0].records.length, 2);
  assert.equal(rebuilt[0].sid, 's1');
  f('s2', { projections: { values: { modelSelection: { pending: { provider: 'q', model: 'n' } } } }, records: [] });
  assert.deepEqual(remembered[1].sel, { provider: 'q', model: 'n' }, 'lastUsed 没有用 pending');
  assert.equal(ingests[1].model, 'nominal', '未知会话用 nominalModel');
  assert.equal(ingests[1].provider, 'dshp', '未知会话用 cfg 的 provider');
  f('s3', { projections: {} });
  assert.deepEqual(remembered[2].sel, null, '都没选型就 null');
  const boom = createRecordSessionSnapshot({
    log: (...a) => logs.push(a.join(' ')),
    rememberModel: () => { throw new Error('账本炸'); },
    rebuildInFlightCollector: () => {}, sessionModels, tokenLedger: {}, nominalModel: () => 'x', cfg: {},
  });
  boom('s1', { projections: {} });
  assert.match(logs[0], /token 账本：处理会话快照失败 账本炸/);
  ok('recordSessionSnapshot：选型优先级、已知/未知模型、异常只留痕');
}

// 2) touchCollectedManifest
{
  const logs = [];
  const written = [];
  const mk = (o = {}) => createTouchCollectedManifest({
    path: nodePath,
    fs: {
      mkdirSync: (dir, opt) => { assert.equal(opt.recursive, true); if (o.mkdirThrows) throw new Error('没有权限'); },
      writeFileSync: (file, body, enc) => { assert.equal(enc, 'utf8'); written.push({ file, body }); },
    },
    log: (...a) => logs.push(a.join(' ')),
    COLLECTED_MEME_PACK: 'pack-ai',
    MEME_ROOT: '/srv/\memes',
    readJsonSafe: () => (o.existing === undefined ? null : o.existing),
  });
  mk()('日常', '平时用的');
  const m = JSON.parse(written[0].body);
  assert.equal(nodePath.basename(written[0].file), 'manifest.json');
  assert.equal(m.id, 'pack-ai');
  assert.equal(m.name, '鲸鲸自己收藏的');
  assert.equal(m.categories['日常'], '平时用的');
  assert.equal(written[0].body.endsWith('\n'), true, '落盘结尾要带换行');
  const longDesc = mk();
  longDesc('日常', 'd'.repeat(200));
  assert.equal(JSON.parse(written[1].body).categories['日常'].length, 80, '描述截 80 字');
  const existing = mk({ existing: { id: 'x', categories: { 日常: '已有的' } } });
  existing('日常', '不该覆盖');
  assert.equal(JSON.parse(written[2].body).categories['日常'], '已有的', '已有分类不覆盖');
  const badCat = mk({ existing: { categories: 'nope' } });
  badCat('新类', '');
  assert.deepEqual(JSON.parse(written[3].body).categories, {}, 'categories 不是对象就重置，空 desc 不写项');
  const boom = mk({ mkdirThrows: true });
  boom('类', '描述');
  assert.match(logs[0], /\[meme\] 写 collected manifest 失败：没有权限/);
  ok('touchCollectedManifest：默认骨架、描述截 80、已有不覆盖、结构异常重置、失败留痕');
}

// 3) planStableDedup
{
  const logs = [];
  const f = createPlanStableDedup({
    crypto,
    canonStableForHash: (t) => t.replace(/\d+ 分钟前/g, 'N 分钟前'),
    log: (m) => logs.push(m),
    STABLE_MAX_ROUNDS: 2,
  });
  const st = {};
  assert.deepEqual(f('group:1', st, ['记忆段']), { skip: false, round: 1 }, '首轮必须全量');
  assert.equal(st.stableInject.round, 1);
  assert.equal(st.stableInject.dirty, false);
  assert.deepEqual(f('group:1', st, ['记忆段']), { skip: true, round: 2 }, '同 hash 第二轮沿用');
  assert.match(logs[0], /\[stable-dedup\] group:1 第 2 轮沿用上次记忆段，省 3 字/);
  assert.deepEqual(f('group:1', st, ['记忆段']), { skip: false, round: 1 }, '到上限轮次后重置');
  st.stableInject = { hash: st.stableInject.hash, round: 1, dirty: true };
  assert.deepEqual(f('group:1', st, ['记忆段']), { skip: false, round: 1 }, 'dirty 必须重发');
  assert.deepEqual(f('group:1', st, ['记忆段'], { force: true }), { skip: false, round: 1 }, 'force 必须重发');
  const st2 = {};
  f('group:2', st2, ['3 分钟前', '']);
  assert.deepEqual(f('group:2', st2, ['4 分钟前', '']), { skip: true, round: 2 }, '钟表噪声已被 canon 归一');
  const st3 = {};
  assert.deepEqual(f('group:3', st3, ['']), { skip: false, round: 1 }, '全空不跳过（要留完整上下文）');
  const st4 = { stableInject: 'garbage' };
  assert.deepEqual(f('group:4', st4, ['x']), { skip: false, round: 1 }, '脏结构按首轮处理');
  f(null, null, ['x']);
  ok('planStableDedup：首轮全量、同 hash 沿用、上限重置、dirty/force 重发');
}

// 4) startLifeConsolidation
{
  const logs = [];
  const now = new Date();
  const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const mk = (o = {}) => createStartLifeConsolidation({
    diaryTodaySH: () => '2026-12-18',
    rebuildLife: () => { if (o.rebuildThrows) throw new Error('整固炸'); return { episodes: 3, chapters: 1, files: 4 }; },
    resolveLifeConfig: () => ({ lcfg: true }),
    log: (...a) => logs.push(a.join(' ')),
    cfg: o.cfg ?? { socialV2: { lifeConsolidation: { at: hm } } },
    STATE_DIR: '/srv/\state',
  });
  withTimers(({ intervals }) => {
    mk()();
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0].ms, 60000);
    assert.equal(intervals[0].unrefed, true, '不阻塞退出');
    assert.match(logs[0], new RegExp(`\\[life\\] 夜间整固已挂上：每天 ${hm}`));
    intervals[0].cb();
    assert.match(logs[1], /\[life\] 夜间整固完成：3 条经历 \/ 1 个章节（4 篇日记原件重建）/);
    intervals[0].cb();
    assert.equal(logs.length, 2, '同一天同一档只跑一次');
    // 时间段不对
    const other = createStartLifeConsolidation({
      diaryTodaySH: () => '2026-12-18', rebuildLife: () => ({}), resolveLifeConfig: () => ({}),
      log: (...a) => logs.push(a.join(' ')), cfg: { socialV2: { lifeConsolidation: { at: '03:33' } } }, STATE_DIR: 'D',
    });
    other();
    intervals[1].cb();
    assert.equal(logs.length, 3, '没到点什么都不做（只有挂载日志）');
    // 开关关掉
    const off = createStartLifeConsolidation({
      diaryTodaySH: () => '2026-12-18', rebuildLife: () => ({}), resolveLifeConfig: () => ({}),
      log: (...a) => logs.push(a.join(' ')), cfg: { socialV2: { lifeConsolidation: { enabled: false, at: hm } } }, STATE_DIR: 'D',
    });
    off();
    intervals[2].cb();
    // 整固抛错
    mk({ rebuildThrows: true })();
    intervals[3].cb();
    assert.match(logs[logs.length - 1], /\[life\] 夜间整固失败：整固炸/);
    // 默认 23:50
    const dflt = createStartLifeConsolidation({
      diaryTodaySH: () => '2026-12-18', rebuildLife: () => ({}), resolveLifeConfig: () => ({}),
      log: (...a) => logs.push(a.join(' ')), cfg: {}, STATE_DIR: 'D',
    });
    dflt();
    assert.match(logs[logs.length - 1], /每天 23:50/);
  });
  ok('startLifeConsolidation：每分钟 tick、同档当天只跑一次、开关/异常/默认时刻');
}

// 5) forceBreakStuckTurn
{
  const logs = [];
  const dropped = [];
  const disarmed = [];
  const noted = new Map();
  const starts = new Map([['s1', 1]]);
  const stopped = [];
  const f = createForceBreakStuckTurn({
    log: (m) => logs.push(m),
    dropPendingWakeKey: (k) => dropped.push(k),
    disarmPendingWakeLease: (k) => disarmed.push(k),
    turnHardLimitNoted: noted,
    TURN_HARD_LIMIT_MS: 30 * 60 * 1000,
    v2TurnStartAt: starts,
    api: { stopSessionWork: async (sid) => { stopped.push(sid); } },
  });
  f('group:1', 's1', '回合卡住');
  assert.match(logs[0], /\[reserved2\] ⚠️ 回合卡住，超过硬上限 30 分钟仍未结束 → 判定挂死/);
  assert.deepEqual(dropped, ['group:1']);
  assert.deepEqual(disarmed, ['group:1']);
  assert.equal(starts.has('s1'), false, '清掉回合起点');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(stopped, ['s1']);
  f('group:1', 's1', '又卡住');
  assert.equal(logs.length, 1, '同一 session 一小时内不刷屏');
  const extra = createForceBreakStuckTurn({
    log: (m) => logs.push(m),
    dropPendingWakeKey: () => {}, disarmPendingWakeLease: () => {},
    turnHardLimitNoted: new Map([['s9', Date.now() - 2 * 3600_000]]),
    TURN_HARD_LIMIT_MS: 60000, v2TurnStartAt: new Map(),
    api: { stopSessionWork: () => { throw new Error('同步炸'); } },
  });
  extra('k', 's9', '过了很久又卡');
  assert.equal(logs.length, 2, '一小时前的记录过了就再记一条');
  const big = new Map();
  for (let i = 0; i < 501; i += 1) big.set(`s${i}`, 1);
  const clearF = createForceBreakStuckTurn({
    log: () => {}, dropPendingWakeKey: () => {}, disarmPendingWakeLease: () => {},
    turnHardLimitNoted: big, TURN_HARD_LIMIT_MS: 1, v2TurnStartAt: new Map(),
    api: { stopSessionWork: async () => {} },
  });
  clearF('k', 'newsid', 'w');
  assert.equal(big.size, 0, '超 500 条会整表清空（含刚记的这条，现状如此）');
  const noSid = createForceBreakStuckTurn({
    log: (m) => logs.push(m), dropPendingWakeKey: () => dropped.push('nosid'),
    disarmPendingWakeLease: () => {}, turnHardLimitNoted: new Map(), TURN_HARD_LIMIT_MS: 1,
    v2TurnStartAt: new Map(), api: { stopSessionWork: async () => { throw new Error('不该调'); } },
  });
  noSid('private:1', '', '私聊卡住');
  assert.equal(dropped.includes('nosid'), true, '没 sid 也要解掉唤醒队列');
  ok('forceBreakStuckTurn：解队列+解租约+清回合+停 DSH，日志一小时一条');
}

// 6) findLocalReplyInfo
{
  const st = {
    recentMessages: [
      { messageId: 1, plain: '旧消息', sender: '老王', userId: 77, time: 10 },
      { messageId: 2, text: '', sender: '空文本' },
      { messageId: 2, plain: 'x'.repeat(300), sender: '老王', time: 20 },
      { messageId: 3, plain: '我说的', isSelf: true },
    ],
  };
  const f = createFindLocalReplyInfo({ getSocialV2State: (k) => (k === 'group:9' ? st : null) });
  const got = f('group', 9, 2, 'self');
  assert.equal(got.text.length, 200, '文本截 200 字');
  assert.equal(got.sender, '老王');
  assert.equal(got.userId, null, '群聊里对方没带 userId 就是 null（不瞎猜）');
  assert.equal(got.isSelf, false);
  assert.equal(got.time, 20);
  assert.equal(got.source, 'local');
  const self = f('group', 9, 3, 'self');
  assert.equal(self.sender, '小吉', '自己说的话 sender 固定小吉');
  assert.equal(self.userId, 'self', '自己没 userId 就用 selfId');
  assert.equal(self.time, 0, '没时间按 0');
  assert.equal(f('group', 9, 999, 'self'), null, '找不到就 null');
  assert.equal(f('group', 8, 1, 'self'), null, '没有会话状态也 null');
  const priv = createFindLocalReplyInfo({
    getSocialV2State: () => ({ recentMessages: [{ messageId: 5, plain: 'hi', isSelf: false }] }),
  });
  const p = priv('private', 123, 5, null);
  assert.equal(p.userId, '123', '私聊对方 userId 就是会话 id');
  const selfNoId = createFindLocalReplyInfo({
    getSocialV2State: () => ({ recentMessages: [{ messageId: 6, plain: 'hi', isSelf: true }] }),
  });
  assert.equal(selfNoId('group', 1, 6, null).userId, null, '自己没 selfId 就 null');
  const boom = createFindLocalReplyInfo({ getSocialV2State: () => { throw new Error('账本坏了'); } });
  assert.equal(boom('group', 1, 1, 's'), null, '账本炸了退回网关');
  ok('findLocalReplyInfo：倒序找、截 200、自己/对方 userId 三种来源、异常 null');
}

// 7) lastQzonePostAt
{
  const qz = { checkedAt: 0, ts: 0 };
  const mk = (o = {}) => createLastQzonePostAt({
    fs: { readFileSync: () => { if (o.noFile) throw new Error('ENOENT'); return o.fileBody ?? '{"lastAt":123}'; } },
    readToolLog: (lim) => { assert.equal(lim, 600); if (o.logThrows) throw new Error('日志炸'); return o.rows ?? []; },
    setQzoneLastPostCache: (v) => Object.assign(qz, v),
    getQzoneLastPostCache: () => qz,
    QZONE_FILE: 'QZ.json',
  });
  assert.equal(mk()(), 123, '文件里有就用文件');
  assert.ok(qz.checkedAt > 0);
  qz.checkedAt = Date.now();
  assert.equal(mk()(), 123, '5 分钟内直接用缓存');
  qz.checkedAt = 0;
  assert.equal(mk({ fileBody: '{"lastAt":0}', rows: [
    { tool: 'other', time: '2026-12-18T10:00:00Z' },
    { tool: 'qq_post_qzone', time: '2026-12-18T10:00:00Z' },
    { tool: 'qq_post_qzone', time: '2026-12-18T12:00:00Z' },
    { tool: 'qq_post_qzone', time: 'not a date' },
  ] })(), Date.parse('2026-12-18T12:00:00Z'), '文件没数就用工具日志里最新的');
  qz.checkedAt = 0;
  assert.equal(mk({ noFile: true, rows: [] })(), 0, '都没记录就是 0');
  qz.checkedAt = 0;
  assert.equal(mk({ noFile: true, logThrows: true })(), 0, '日志读不到当没发过');
  qz.checkedAt = 0;
  assert.equal(mk({ fileBody: '"str"' })(), 0, '文件结构不对按没数');
  ok('lastQzonePostAt：5 分钟缓存、文件优先、日志兜底、异常 0');
}

// 8) scheduleDiaryAudit
{
  const logs = [];
  const delivered = [];
  const mk = (o = {}) => createScheduleDiaryAudit({
    readSceneDay: (k, d) => { if (o.readThrows) throw new Error('日档没了'); return o.diary ?? '日记正文'; },
    log: (m) => logs.push(m),
    buildDiaryAuditPrompt: (day, text) => `PROMPT:${day}:${text.length}`,
    buildDayMaterial: (day, opt) => `MAT:${opt.focusQuotes.length}`,
    collectDiaryQuotes: () => ['q1', 'q2'],
    deliverPrompt: (k, p, opt) => {
      if (o.reject) return Promise.reject(new Error('投递炸'));
      delivered.push({ k, p, opt });
      return Promise.resolve(o.res ?? { ok: true });
    },
    cfg: o.cfg ?? {},
    DIARY_AUDIT_AFTER_MS: 600000,
  });
  const flush = () => new Promise((r) => setImmediate(r));
  // 每次排期都单独捕获定时器句柄，再在桩环境里点火
  const arm = (fn) => {
    let captured = [];
    withTimers(({ timeouts }) => { captured = timeouts; fn(); });
    return captured;
  };
  let tq = arm(() => mk()({ pick: 'group:1', day: '2026-12-18', candidates: [{ key: 'group:1' }, { key: 'group:2' }], beforeLen: 1 }));
  assert.equal(tq[0].ms, 600000);
  assert.equal(tq[0].unrefed, true);
  assert.match(logs[0], /\[diary-audit\] 2026-12-18 已排核对：10 分钟后由 group:2 审 group:1 写的那页/);
  withTimers(() => tq[0].cb());
  await flush();
  assert.deepEqual(delivered[0].k, 'group:2', '换一个人审，避免自己审自己');
  assert.equal(delivered[0].opt.silent, true);
  assert.equal(delivered[0].p, 'PROMPT:2026-12-18:4');
  assert.match(logs[1], /由 group:2 核对（写手 group:1）：已投递/);
  // 没变长
  tq = arm(() => mk({ diary: '短' })({ pick: 'p', day: 'D', candidates: [{ key: 'p' }], beforeLen: 100 }));
  withTimers(() => tq[0].cb());
  assert.match(logs[logs.length - 1], /这一页没变长（她跳过了或没写），今晚不审/);
  // 读日档抛错
  tq = arm(() => mk({ readThrows: true })({ pick: 'p', day: 'D', candidates: [{ key: 'p' }], beforeLen: 0 }));
  withTimers(() => tq[0].cb());
  assert.match(logs[logs.length - 1], /没变长/);
  // 只有一个候选人时自己审自己
  tq = arm(() => mk()({ pick: 'solo', day: 'D', candidates: [{ key: 'solo' }], beforeLen: 0 }));
  assert.match(logs[logs.length - 1], /由 solo 审 solo 写的那页/);
  withTimers(() => tq[0].cb());
  await flush();
  // 投递失败
  tq = arm(() => mk({ res: { ok: false, error: '网关拒绝' } })({ pick: 'p', day: 'D', candidates: [{ key: 'p' }], beforeLen: 0 }));
  withTimers(() => tq[0].cb());
  await flush();
  assert.match(logs[logs.length - 1], /未投递（网关拒绝）/);
  // reject
  tq = arm(() => mk({ reject: true })({ pick: 'p', day: 'D', candidates: [{ key: 'p' }], beforeLen: 0 }));
  withTimers(() => tq[0].cb());
  await flush();
  assert.match(logs[logs.length - 1], /核对投递失败：投递炸/);
  const off = mk({ cfg: { socialV2: { diaryNight: { audit: false } } } });
  withTimers(({ timeouts }) => {
    off({ pick: 'p', day: 'D', candidates: [], beforeLen: 0 });
    assert.equal(timeouts.length, 0, '审计关掉连定时器都不挂');
  });
  ok('scheduleDiaryAudit：换人审、没变长跳过、投递失败留痕、开关');
}

// 9) buildIntentNudgeLine
{
  const logs = [];
  const mk = (o = {}) => createBuildIntentNudgeLine({
    INTENT_LEXICON: [{ tag: 'fishing', gloss: '在试探你的态度' }],
    detectIntent: (text, opt) => (text.includes('你是不是') ? { tag: 'probe', gloss: `在探你（aim=${opt.aim}）` } : null),
    log: (m) => logs.push(m),
    cfg: o.cfg ?? {},
    INTENT_NUDGE_WINDOW_MS: 60 * 60 * 1000,
  });
  const recent = [{ sender: '老王', plain: '你是不是不开心', aim: 'me', time: Date.now(), intent: 'fishing' }];
  const t = mk()('group:1', { recentMessages: recent });
  assert.match(t, /【他图什么】老王这句像在试探你的态度/);
  assert.match(t, /别把动机说出来/);
  assert.match(logs[0], /\[意图\] group:1 判为「fishing」/);
  const priv = mk()('private:1', { recentMessages: recent });
  assert.match(priv, /【他图什么】对方这句像在试探你的态度/, '私聊不提是谁');
  const other = mk()('session-xyz', { recentMessages: recent });
  assert.match(other, /【他图什么】对方这句像在试探你的态度/, '无前缀未知键归对方档');
  const fallback = mk()('group:1', { recentMessages: [{ sender: '小李', text: '你是不是不想理我', time: Date.now() }] });
  assert.match(fallback, /小李这句像在探你（aim=）/);
  assert.equal(mk({ cfg: { socialV2: { intent: { enabled: false } } } })('group:1', { recentMessages: recent }), '', '开关关闭');
  assert.equal(mk()('group:1', {}), '', '没消息');
  assert.equal(mk()('group:1', { recentMessages: [{ sender: '我', text: 'x' }, { isSelf: true, text: 'y' }] }), '', '只剩自己说的不算');
  assert.equal(mk()('group:1', { recentMessages: [{ sender: '王', text: 'x', time: Date.now() - 2 * 3600_000 }] }), '', '超过一小时不算');
  assert.equal(mk()('group:1', { recentMessages: [{ sender: '王', text: '', time: Date.now() }] }), '', '空文本不算');
  assert.equal(mk()('group:1', { recentMessages: [{ sender: '王', text: '今天天气不错', time: Date.now() }] }), '', '没意图不出力');
  ok('buildIntentNudgeLine：词表优先、实时兜底、群聊点人、开关/窗口/空文本');
}

// 10) catalogTierCanSeeImages
{
  const base = {
    tierHealth: new Map(),
    isTierBlocked: () => false,
    recentBadCount: () => 0,
    tierProbe: () => null,
    visionProviderExcluded: () => false,
    visionTierPaidAllowed: () => true,
    catalogDeclaresImage: () => true,
    visionTierFitsContext: () => true,
    IMAGE_DESCRIBE: { trustCatalogImages: true },
    VISION_BLIND_TIERS: new Set(['blind/m']),
    VISION_TWIN_MISSING: new Set(['twin/m']),
  };
  const mk = (o = {}) => createCatalogTierCanSeeImages({ ...base, ...o });
  const picked = { provider: 'p', model: 'm' };
  assert.equal(mk()(picked, 'group:1'), true, '全绿才放行');
  assert.equal(mk({ IMAGE_DESCRIBE: { trustCatalogImages: false } })(picked, 'k'), false, '不信目录就全 false');
  assert.equal(mk()(null, 'k'), false, '没选型');
  assert.equal(mk()({ provider: 'p' }, 'k'), false, '缺 model');
  assert.equal(mk()({ provider: 'blind', model: 'm' }, 'k'), false, '盲档');
  assert.equal(mk()({ provider: 'twin', model: 'm' }, 'k'), false, '双胞胎缺视觉');
  assert.equal(mk({ isTierBlocked: () => true })(picked, 'k'), false, '被隔离');
  assert.equal(mk({ recentBadCount: () => 2 })(picked, 'k'), false, '近期两次坏账');
  assert.equal(mk({ tierProbe: () => ({ kind: 'quota' }) })(picked, 'k'), false, '探针额度满');
  assert.equal(mk({ tierProbe: () => ({ kind: 'hard' }) })(picked, 'k'), false, '探针硬拒');
  assert.equal(mk({ tierProbe: () => ({ kind: 'ok' }) })(picked, 'k'), true, '探针正常继续');
  assert.equal(mk({ visionProviderExcluded: () => true })(picked, 'k'), false, '厂商被排除');
  assert.equal(mk({ visionTierPaidAllowed: () => false })(picked, 'k'), false, '付费档不许看图');
  assert.equal(mk({ catalogDeclaresImage: () => false })(picked, 'k'), false, '目录没声明能看图');
  assert.equal(mk({ visionTierFitsContext: () => false })(picked, 'k'), false, '上下文装不下');
  const health = new Map([['p/m', { bad: 2 }]]);
  assert.equal(mk({ tierHealth: health, recentBadCount: (h) => (h?.bad ?? 0) })(picked, 'k'), false, '从 tierHealth 取近期坏账');
  ok('catalogTierCanSeeImages：11 道门逐条拦，全绿才允许信任目录看图');
}

console.log(`\n${n} 条全绿`);