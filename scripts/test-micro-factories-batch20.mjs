// 微型搬运工厂批量直测（第 20 批）：10 个单函数模块。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';

import { createBusyReasonV2 } from '../src/bridge-busy-reason-v2.js';
import { createEmotionProactiveFactorV2 } from '../src/bridge-emotion-proactive-factor-v2.js';
import { createRecoverPromptOverflow } from '../src/bridge-recover-prompt-overflow.js';
import { createRecordWakeScoreShadow } from '../src/bridge-record-wake-score-shadow.js';
import { createAssertGroupMember } from '../src/bridge-assert-group-member.js';
import { createEnsureWakeableV2 } from '../src/bridge-ensure-wakeable-v2.js';
import { createScheduleMemeIndexRebuild } from '../src/bridge-schedule-meme-index-rebuild.js';
import { createInvalidateSlangLearnerSession } from '../src/bridge-invalidate-slang-learner-session.js';
import { createTriggerActiveDurationExit } from '../src/bridge-trigger-active-duration-exit.js';
import { createRunSlangResearch } from '../src/bridge-run-slang-research.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

function withTimers(fn) {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const timeouts = [];
  globalThis.setTimeout = (cb, ms) => { const t = { cb, ms, unref() { this.unrefed = true; } }; timeouts.push(t); return t; };
  globalThis.clearTimeout = (h) => { if (h) h.cleared = true; };
  try { return fn({ timeouts }); } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
}

// 1) busyReasonV2
{
  const collectors = new Set(['sAlive']);
  const pendingWakeKeys = new Set(['group:pw']);
  const promptQueues = new Map([
    ['group:run', { running: true, queue: [] }],
    ['group:q', { running: false, queue: ['a'] }],
  ]);
  const v2TurnStartAt = new Map([['sTurn', Date.now() - 1000], ['sOld', Date.now() - 10 * 60 * 1000]]);
  const turnLastEventAt = new Map([['sAlive', Date.now() - 1000]]);
  const state = { sessions: { 'group:turn': 'sTurn', 'group:old': 'sOld', 'group:alive': 'sAlive', 'group:none': 'sX' } };
  const f = createBusyReasonV2({
    collectors, isWaitBusyV2: (k) => k === 'group:wait', pendingWakeKeys, promptQueues,
    v2TurnStartAt, TURN_BUSY_LEASE_MS: 60000, turnLastEventAt, TURN_EVENT_IDLE_BREAK_MS: 60000, state,
  });
  assert.equal(f('k', { pendingWakeTimer: 1 }), 'pendingWakeTimer');
  assert.equal(f('group:pw', {}), 'pendingWakeKey');
  assert.equal(f('group:wait', {}), 'waiting');
  assert.equal(f('group:run', {}), 'promptRunning');
  assert.equal(f('group:q', {}), 'promptQueued');
  assert.equal(f('group:turn', {}), 'turn');
  assert.equal(f('group:alive', {}), 'turnAlive');
  assert.equal(f('group:old', {}), 'unknown', '回合开始太久不算忙');
  assert.equal(f('group:none', {}), 'unknown', '没有收集器也不算');
  assert.equal(f('nokey', {}), 'unknown');
  ok('busyReasonV2：定时器/待唤醒/等待/队列/回合存活 六路判定');
}

// 2) emotionProactiveFactorV2
{
  const mk = (eff, score = 50) => createEmotionProactiveFactorV2({
    intimacyCurrentOfV2: (st, sc) => sc,
    intimacyDetailOfV2: () => ({ score }),
    peopleEmotion: { snapshot: (arg) => { if (eff === 'throw') throw new Error('情绪库炸'); return { effective: eff }; } },
  });
  const none = mk(null)('private:123');
  assert.deepEqual(none, { factor: 1, fatigue: 0, joy: 0, anger: 0, sadness: 0, intimacy: 50, intimacyTarget: 50, lowMood: false, close: false });
  assert.equal(mk(null, 80)('k').close, true, '亲密 ≥70 算亲近');
  assert.equal(mk('throw')('k').factor, 1, '情绪库炸了退出力 1');
  assert.equal(mk({ fatigue: 75 })('k').factor, 0, '疲劳 75 直接 0');
  assert.equal(mk({ fatigue: 60 })('k').factor, 0.35);
  assert.equal(mk({ fatigue: 45 })('k').factor, 0.7);
  assert.equal(mk({ fatigue: 10, anger: 50 })('k').factor, 0.3, '低气压陌生人压到 0.3');
  assert.equal(mk({ fatigue: 10, sadness: 60 }, 90)('k').factor, 1.3, '低气压亲近的人放大到 1.3');
  assert.equal(mk({ fatigue: 10, joy: 60 })('k').factor, 1.2, '心情好又不累放大到 1.2');
  assert.equal(mk({ fatigue: 45, anger: 50 })('k').factor, 0.21, '既累又低气压再乘 0.3');
  assert.equal(mk({ fatigue: 0 })('k').fatigue, 0, '缺字段按 0');
  ok('emotionProactiveFactorV2：疲劳三档、低气压×亲近度、心情好加成');
}

// 3) recoverPromptOverflow
{
  const logs = [];
  const dropped = [];
  const retired = [];
  const overflowAt = new Map();
  const state = { sessions: { 'group:1': 's1' } };
  const mk = (o = {}) => createRecoverPromptOverflow({
    log: (m) => logs.push(m),
    dropStickySession: (k) => { if (o.dropThrows) throw new Error('摘不动'); dropped.push(k); },
    retireSession: (k) => retired.push(k),
    promptOverflowAt: overflowAt,
    PROMPT_OVERFLOW_COOLDOWN_MS: 10 * 60 * 1000,
    state,
  });
  withTimers(({ timeouts }) => {
    assert.equal(mk()('group:1'), true);
    assert.ok(overflowAt.get('group:1') > 0, '先落冷却点，防连炸');
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].ms, 0, '延后到事件处理完再退役');
    timeouts[0].cb();
    assert.deepEqual(dropped, ['group:1']);
    assert.deepEqual(retired, ['group:1']);
    assert.match(logs[0], /♻️ group:1 上下文超限（1261）→ 已退役会话 s1 并摘除 sticky/);
    assert.equal(mk()('group:1'), false, '冷却内不再自动重置');
    assert.match(logs[1], /10 分钟内已自动换过会话 → 停止自动重置/);
    overflowAt.delete('group:1');
    const boom = mk({ dropThrows: true });
    boom('group:1');
    timeouts[1].cb();
    assert.match(logs[2], /上下文超限自愈失败 group:1：摘不动/);
    // 没有会话 id 也要能跑
    overflowAt.clear();
    mk()('group:none');
    timeouts[2].cb();
    assert.match(logs[3], /已退役会话 - 并摘除 sticky/);
  });
  ok('recoverPromptOverflow：10 分钟冷却、延后退役、异常留痕');
}

// 4) recordWakeScoreShadow
{
  const renamed = [];
  const appended = [];
  const mk = (o = {}) => createRecordWakeScoreShadow({
    path: nodePath,
    fs: {
      statSync: () => { if (o.noFile) throw new Error('ENOENT'); return { size: o.size ?? 10 }; },
      renameSync: (a, b) => renamed.push({ a, b }),
      appendFileSync: (f, body, enc) => { assert.equal(enc, 'utf8'); appended.push({ f, body }); },
    },
    wakeScoreConfig: () => ({ mode: o.mode ?? 'shadow' }),
    STATE_DIR: '/srv/\state',
  });
  mk()('group:1', 'wake', {
    scored: { score: 7, verdict: 'wake', reasons: [{ k: 'jitter', delta: 1 }, { k: 'mention', delta: 3 }, { k: 'idle', delta: -1 }] },
    legacyTrigger: true,
    trigger: true,
  }, 'sweep');
  const rec = JSON.parse(appended[0].body.trim());
  assert.equal(rec.key, 'group:1');
  assert.equal(rec.scene, 'wake');
  assert.equal(rec.via, 'sweep');
  assert.equal(rec.score, 7);
  assert.equal(rec.would, true);
  assert.equal(rec.legacy, true);
  assert.equal(rec.why, 'mention+3 idle-1', '抖动量不落盘');
  assert.equal(rec.t.length > 0, true);
  assert.equal(nodePath.basename(appended[0].f), 'wake-score-shadow.jsonl');
  mk({ mode: 'on' })('k', 's', {}, 'v');
  assert.equal(appended.length, 1, '非 shadow 模式不落盘');
  mk({ size: 9 * 1024 * 1024 })('k', 's', {}, 'v');
  assert.equal(renamed.length, 1, '超 8MB 先轮转');
  assert.match(renamed[0].b, /\.1\.jsonl$/);
  mk({ noFile: true })('k', 's', undefined, undefined);
  const r2 = JSON.parse(appended[1].body.trim());
  assert.equal(r2.score, null, '没有 scored 就 null');
  assert.equal(r2.why, '');
  mk()('k', 's', { scored: {} }, 'v');
  assert.equal(JSON.parse(appended[2].body.trim()).legacy, false, '没 legacyTrigger 就是 false');
  const boom = createRecordWakeScoreShadow({
    path: nodePath, fs: { statSync: () => ({ size: 1 }), renameSync: () => {}, appendFileSync: () => { throw new Error('盘满'); } },
    wakeScoreConfig: () => ({ mode: 'shadow' }), STATE_DIR: 'D',
  });
  boom('k', 's', {}, 'v'); // 不抛就算过
  ok('recordWakeScoreShadow：只 shadow 模式落盘、8MB 轮转、抖动剔除、异常吞掉');
}

// 5) assertGroupMember
{
  const cache = new Map();
  const mk = (o = {}) => createAssertGroupMember({
    groupMemberIdsCache: cache,
    GROUP_MEMBER_IDS_TTL_MS: 60000,
    bot: {
      getGroupMemberList: async (gid) => {
        assert.equal(typeof gid, 'number', '群号要转数字');
        if (o.throwList) throw new Error('网关 502');
        return o.list;
      },
    },
  });
  assert.equal(await mk({ list: [{ user_id: 1 }, { user_id: 2 }] })(111, 1), null, '成员放行');
  assert.match(await mk({ list: [{ user_id: 1 }] })(111, 9), /QQ 9 不是群 111 的成员，已拒绝拍一拍/);
  assert.equal(cache.get('111').ids.size, 2, '第一次查完进缓存');
  const cachedMiss = mk({ throwList: true })(111, 2);
  assert.equal(await cachedMiss, null, 'TTL 内直接用缓存，不再问网关');
  cache.get('111').ts = Date.now() - 120000;
  assert.match(await mk({ throwList: true })(111, 1), /无法获取群 111 的成员列表：网关 502/, 'fail-closed');
  assert.match(await mk({ list: [] })(222, 1), /群 222 的成员列表为空/);
  assert.equal(await mk({ list: { data: [{ user_id: 5 }] } })(333, 6), 'QQ 6 不是群 333 的成员，已拒绝拍一拍', 'data 结构也能校验');
  assert.equal(await mk({ list: { data: [{ user_id: 5 }] } })(333, 5), null, '支持 {data:[...]} 结构');
  assert.match(await mk({ list: [{ user_id: null }] })(444, 1), /成员列表为空/, '全是空 id 也算空表');
  // 超 50 个群时清掉旧的
  for (let i = 0; i < 51; i += 1) cache.set(`g${i}`, { ids: new Set(['1']), ts: Date.now() - 20 * 60 * 1000 });
  await mk({ list: [{ user_id: 1 }] })(999, 1);
  assert.equal(cache.size < 60, true, '超 50 条会清掉过期条目');
  assert.equal(cache.has('g0'), false);
  ok('assertGroupMember：缓存/TTL、fail-closed、空表、data 结构、超量清理');
}

// 6) ensureWakeableV2
{
  const logs = [];
  const saved = [];
  const setup = [];
  const mk = (o = {}) => createEnsureWakeableV2({
    normalizeSpeakerIdsV2: (v) => (Array.isArray(v) ? v.filter((x) => /^\d+$/.test(String(x))).map(String) : []),
    _isWakeableV2: () => o.wakeable === true,
    log: (m) => logs.push(m),
    defaultWakeConfigV2: () => ({ triggers: { atMe: true }, reset: true }),
    saveSocialV2State: () => saved.push(1),
    setupSleepTimerV2: (k) => setup.push(k),
  });
  mk()(null);
  mk()({});
  assert.equal(logs.length, 0, '没会话/没配置直接返回');
  const dead = { key: 'group:1', wakeConfig: { triggers: { speakerIds: [1, 'x', null, 22] } }, sleepTimer: { id: 1 } };
  const oldWc = dead.wakeConfig;
  mk()(dead);
  assert.deepEqual(oldWc.triggers.speakerIds, ['1', '22'], '脏值只留有效 QQ 号并转字符串');
  assert.equal(oldWc.triggers.speakerIds === dead.wakeConfig.triggers.speakerIds, false, '重置后是全新对象');
  assert.equal(dead.sleepTimer, null, '要清掉旧睡眠定时器');
  assert.deepEqual(dead.wakeConfig, { triggers: { atMe: true }, reset: true }, '无触发条件重置成默认');
  assert.equal(saved.length, 1);
  assert.deepEqual(setup, ['group:1']);
  assert.match(logs[0], /已重置为默认配置，避免永眠/);
  const skip = { key: 'g', wakeConfig: { triggers: {} } };
  mk()(skip, { skipSave: true });
  assert.equal(saved.length, 1, 'skipSave 不落盘');
  assert.deepEqual(setup, ['group:1', 'g']);
  const okOne = { key: 'g2', wakeConfig: { triggers: { speakerIds: ['7', 'bad'] } } };
  mk({ wakeable: true })(okOne);
  assert.deepEqual(okOne.wakeConfig.triggers.speakerIds, ['7'], '活配置只做归一化，不动别的');
  assert.equal(saved.length, 1, '可唤醒不落盘');
  const noKey = { wakeConfig: { triggers: {} } };
  mk({ wakeable: true })(noKey, { key: '' });
  assert.equal(logs.length, 2, '可唤醒且无 key 什么都不干');
  ok('ensureWakeableV2：脏 speakerIds 归一、无触发条件重置默认+重挂睡眠定时器');
}

// 7) scheduleMemeIndexRebuild
{
  const logs = [];
  let timer = null;
  let cache = 'x';
  let mtime = 5;
  const runs = [];
  // 2026-12-20：ROOT 不能写死 '/srv/qq-bridge'——CI 跑在 Linux 上那目录不存在，
  // 新加的「脚本不在就跳过」守卫会让这条用例在 Linux 静默少跑一次子进程。
  // 改用临时目录并把脚本造出来，语义跟真实仓库一致；再造一个没有脚本的 ROOT 验跳过分支。
  const memeRoot = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'meme-root-'));
  fs.mkdirSync(nodePath.join(memeRoot, 'scripts'), { recursive: true });
  fs.writeFileSync(nodePath.join(memeRoot, 'scripts', 'build-meme-index.mjs'), '// stub');
  const emptyRoot = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'meme-empty-'));
  const mk = (o = {}) => createScheduleMemeIndexRebuild({
    path: nodePath,
    execFile: (bin, args, opt, cb) => {
      runs.push({ bin, args, opt });
      assert.equal(opt.windowsHide, true, '必须无窗口，防黑窗一闪');
      assert.equal(opt.timeout, 300000);
      cb(o.err ?? null, o.stdout ?? '第一行\n第二行');
    },
    log: (m) => logs.push(m),
    setMemeRebuildTimer: (t) => { timer = t; },
    setMemeIndexCache: (v) => { cache = v; },
    setMemeIndexMtime: (v) => { mtime = v; },
    ROOT: o.root || memeRoot,
    getMemeRebuildTimer: () => timer,
  });
  withTimers(({ timeouts }) => {
    mk()();
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].ms, 30000, '30 秒后重建');
    assert.equal(timeouts[0].unrefed, true);
    timeouts[0].cb();
    assert.equal(timer, null, '触发后先清句柄');
    assert.equal(runs.length, 1);
    assert.equal(nodePath.basename(runs[0].args[0]), 'build-meme-index.mjs');
    assert.equal(cache, null, '重建后清缓存');
    assert.equal(mtime, 0);
    assert.match(logs[0], /\[meme\] 索引已全量重建：第一行/);
    // 已有定时器先清
    const prev = { cb: () => {}, cleared: false };
    timer = prev;
    mk()();
    assert.equal(prev.cleared, true, '重排要先清掉旧定时器');
    timeouts[1].cb();
    // 失败分支
    mk({ err: new Error('脚本炸') })();
    timeouts[2].cb();
    assert.match(logs[logs.length - 1], /\[meme\] 索引全量重建失败：脚本炸/);
  });
  ok('scheduleMemeIndexRebuild：30s 去抖、无窗口子进程、成功清缓存、失败留痕');
  // 脚本不在（干净检出/测试沙箱）：不许起子进程，要留一行跳过日志
  withTimers(({ timeouts }) => {
    const before = runs.length;
    mk({ root: emptyRoot })();
    timeouts[0].cb();
    assert.equal(runs.length, before, '脚本不在时不许起子进程');
    assert.match(logs[logs.length - 1], /\[meme\] 跳过/, '脚本不在时要留跳过日志');
  });
  ok('scheduleMemeIndexRebuild：ROOT 下没有 build-meme-index.mjs 时跳过而不是空跑子进程');
  fs.rmSync(memeRoot, { recursive: true, force: true });
  fs.rmSync(emptyRoot, { recursive: true, force: true });
}

// 8) invalidateSlangLearnerSession
{
  const unlinked = [];
  const summarized = [];
  const archived = [];
  let sid = 'old1';
  const waiters = new Set();
  const collectors = new Set();
  const sessions = new Set(['old1']);
  const mk = () => createInvalidateSlangLearnerSession({
    fs: { unlinkSync: (f) => { unlinked.push(f); if (f === 'BAD') throw new Error('删不掉'); } },
    summarizeAndDeleteSlangSession: async (id) => summarized.push(id),
    archiveMachineSession: (id, why) => archived.push({ id, why }),
    getSlangLearnerSessionId: () => sid,
    setSlangLearnerSessionId: (v) => { sid = v; },
    learnerWaiters: waiters, learnerCollectors: collectors, learnerSessions: sessions,
    SLANG_SESSION_FILE: 'SLANG.json',
  });
  mk()();
  assert.equal(sid, null, '指针先清');
  assert.equal(sessions.has('old1'), false, '没人用就删');
  assert.deepEqual(summarized, ['old1']);
  assert.deepEqual(unlinked, ['SLANG.json']);
  assert.equal(archived.length, 0);
  // 还有在途任务：只归档不删
  sid = 'busy1';
  sessions.add('busy1');
  waiters.add('busy1');
  mk()();
  assert.equal(sessions.has('busy1'), true, '在途任务还在用，绝不能删');
  assert.deepEqual(archived, [{ id: 'busy1', why: 'slang-agent' }]);
  // 没有旧会话：仍会走 else 分支，把 null 也归档一次（现状契约，别当 bug 改，只是留痕）
  sid = null;
  mk()();
  assert.deepEqual(archived[1], { id: null, why: 'slang-agent' }, '无旧会话也走归档分支，id 为 null');
  assert.equal(summarized.length, 1, '无旧会话不做摘要');
  assert.equal(unlinked.length, 3, '没旧会话也照样清掉落盘文件');
  ok('invalidateSlangLearnerSession：无人用=摘要后删、有人用=归档、落盘文件必清');
}

// 9) triggerActiveDurationExit
{
  const logs = [];
  const cancelled = [];
  const scheduled = [];
  const mk = (o = {}) => createTriggerActiveDurationExit({
    log: (m) => logs.push(m),
    cancelSocialTimers: (k) => cancelled.push(k),
    roleHintForTurn: () => 'ROLE',
    buildActiveExitPrompt: (k, r) => `EXIT:${k}:${r}`,
    scheduleSocialReply: (...args) => scheduled.push(args),
    cfg: o.cfg ?? { social: { activeReplyDelayMinMs: 1000, activeReplyDelayMaxMs: 2000 } },
  });
  assert.equal(mk()('group:1', null, 1), false);
  assert.equal(mk()('group:1', { phase: 'idle' }, 1), false, '不在活跃期不退场');
  assert.equal(mk()('private:1', { phase: 'active' }, 1), false, '私聊不自动退场');
  assert.equal(mk()('weird:9', { phase: 'active', activeDeadlineAt: 100 }, 200), false, '未知场所键不退场');
  assert.equal(mk({ cfg: { social: { activeDurationEnabled: false } } })('group:1', { phase: 'active' }, 1), false, '总开关关闭');
  assert.equal(mk()('group:1', { phase: 'active', activeDeadlineAt: 0 }, 1), false, '没有截止时间');
  assert.equal(mk()('group:1', { phase: 'active', activeDeadlineAt: 100 }, 50), false, '还没到点');
  const st = { phase: 'active', activeDeadlineAt: 100 };
  assert.equal(mk()('group:1', st, 200), true);
  assert.equal(st.phase, 'exiting');
  assert.equal(st.activeExitAt, 200);
  assert.deepEqual(cancelled, ['group:1'], '先撤旧定时器');
  assert.deepEqual(scheduled[0].slice(0, 6), ['group:1', 'EXIT:group:1:ROLE', 1000, 2000, '活跃超时退场', true]);
  assert.match(logs[0], /活跃超过时长上限，提示 AI 收尾退场/);
  // 现状契约：首行就 `st.phase !== 'active'` 早退，所以「已在 exiting 再触发」走不到
  // 下面那句 `if (st.phase === 'exiting') return true`（那是死代码），实际返回 false 且不重排。
  assert.equal(mk()('group:1', st, 300), false, '已完成退场的再触发不重复退场');
  assert.equal(cancelled.length, 1, '也不会重复撤/排定时器');
  const dflt = mk({ cfg: {} });
  const st2 = { phase: 'active', activeDeadlineAt: 0 };
  dflt('group:2', { ...st2, activeDeadlineAt: 10 }, 20);
  assert.deepEqual(scheduled[1].slice(2, 4), [2000, 8000], '默认延迟 2s~8s');
  ok('triggerActiveDurationExit：群聊限定、到点才退、先撤定时器再排收尾');
}

// 10) runSlangResearch
{
  const batches = [];
  const researching = new Set(['busyId']);
  const backoff = new Map([['deadId', { fails: 3, nextAt: 0 }], ['coolId', { fails: 0, nextAt: Date.now() + 60000 }]]);
  const mk = (o = {}) => createRunSlangResearch({
    slangResearchMaxFails: () => 3,
    slangResearchBatchSize: () => o.size ?? 2,
    runSlangResearchBatch: async (batch) => { batches.push(batch.map((x) => x.id)); },
    cfg: o.cfg ?? {},
    dshReady: o.ready ?? true,
    slangResearchingIds: researching,
    slangResearchBackoff: backoff,
  });
  await mk()([]);
  await mk()(null);
  assert.equal(batches.length, 0, '空候选不动');
  await mk({ cfg: { slang: { enabled: false } } })([{ id: 'a' }]);
  assert.equal(batches.length, 0, '黑话关掉不动');
  await mk({ ready: false })([{ id: 'a' }]);
  assert.equal(batches.length, 0, 'DSH 没就绪不动');
  const cands = [{ id: 'ok1' }, { id: 'busyId' }, { id: 'deadId' }, { id: 'coolId' }, null, {}];
  await mk()(cands);
  assert.deepEqual(batches, [['ok1']], '只跑真的该跑的，且按批量切');
  const many = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  batches.length = 0;
  await mk({ size: 2 })(many);
  assert.deepEqual(batches, [['a', 'b'], ['c']], '分批串行');
  batches.length = 0;
  await mk({ size: 1 })(many);
  assert.deepEqual(batches, [['a'], ['b'], ['c']]);
  ok('runSlangResearch：开关/就绪/在跑/退避/失败过多五道筛，分批串行');
}

console.log(`\n${n} 条全绿`);