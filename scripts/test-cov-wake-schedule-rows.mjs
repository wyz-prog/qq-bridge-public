// 直测：bridge-wake-schedule.js 里「读 state 目录」「在场闸」以及主流调度路径的分支行。
// 全部在 OS 临时目录里造假 state，不读真实 STATE_DIR；跑完恢复 S.STATE_DIR 与工作目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createScheduleWakeV2 } from '../src/bridge-wake-schedule.js';
import { S } from '../src/bridge-state.js';

const tick = () => new Promise((r) => setImmediate(r));
const OWNER = '<qq-id>';

const mk = (o = {}) => {
  const logs = [];
  const wakes = [];
  const noted = [];
  const cancelled = [];
  const prewarms = [];
  const presenceCalls = [];
  const st = o.st ?? { lastUnreadSeq: o.seq ?? 0 };
  const deps = {
    prewarmService: () => { prewarms.push(1); if (o.prewarmThrows) throw new Error('预热炸了'); },
    ttsConfig: () => ({ engine: 'gptsovits' }),
    log: (m) => logs.push(String(m)),
    isPrivateKey: (k) => String(k).startsWith('private:'),
    isSessionAllowedInCurrentMode: (k) => o.allowed !== false,
    getSocialV2State: () => st,
    wakePriorityV2: (r) => ({ 概率: 1, 印象: 2, memeDone: 3 }[r] ?? 0),
    privateWakeDebounceEnabled: () => o.debounce !== false,
    sendWakePromptV2: async (k, r) => { wakes.push({ k, r }); },
    privateBatchWindowMs: () => o.privateWindow ?? 10000,
    isConversationBusyV2: () => o.busy === true,
    notePendingWakeV2: (k, s, r, seq) => noted.push({ k, r, seq }),
    cancelReplyCheckV2: (k) => cancelled.push(k),
    getCfg: () => o.cfg ?? { ownerQQ: OWNER, socialV2: { enabled: true }, identity: {} },
    getSocialV2: () => ({ paused: o.paused === true }),
  };
  // 不传 = 走内部实现真读文件；传了就用注入桩。
  if (o.selfPresenceElsewhere !== undefined) deps.selfPresenceElsewhere = o.selfPresenceElsewhere;
  if (o.singleBodyConfig !== undefined) deps.singleBodyConfig = o.singleBodyConfig;
  return { deps, logs, wakes, noted, cancelled, prewarms, presenceCalls, st };
};

// 在临时根下造 self 目录（S.STATE_DIR 指向临时根，源码 join(STATE_DIR,'self',...)）。
const makeStateDir = (file, content) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-rows-'));
  const selfDir = path.join(dir, 'self');
  fs.mkdirSync(selfDir, { recursive: true });
  if (content !== undefined) {
    fs.writeFileSync(path.join(selfDir, file), content, 'utf8');
  }
  return dir;
};

const realStateDir = S.STATE_DIR;
const realCwd = process.cwd();
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const timers = [];
let cleared = 0;
// 手动定时器：攒批窗口不真等，断言时手动触发挂起的唤醒回调。
globalThis.setTimeout = (fn, ms) => { const h = { fn, ms, unref() {} }; timers.push(h); return h; };
globalThis.clearTimeout = () => { cleared += 1; };
// 触发某会话挂起的唤醒定时器并排空微任务。
const fireWake = async (t) => {
  if (t.st.pendingWakeTimer) t.st.pendingWakeTimer.fn();
  await tick();
};

const tmpDirs = [];

try {
  // ── a-f：读 state 目录 / 闸行兜底 ──

  // a. single-body.json 不存在 → readSingleBodyConfig 的 catch 兜底：当关着，照常真唤醒
  {
    const dir = makeStateDir('single-body.json');
    tmpDirs.push(dir);
    S.STATE_DIR = dir;
    const t = mk({ seq: 3 });
    createScheduleWakeV2(t.deps)('group:100', 'atMention', { deferMs: 0 });
    await fireWake(t);
    assert.equal(t.noted.length, 0, '文件缺失不记 pending');
    assert.equal(t.wakes.length, 1, '兜底关闭后照常真唤醒');
    assert.deepEqual(t.wakes[0], { k: 'group:100', r: 'atMention' });
    assert.equal(t.cancelled.includes('group:100'), true, '真实唤醒接管，取消普通回复检查');
    assert.equal(t.logs.some((m) => /只有一个她/.test(m)), false);
  }

  // b. single-body.json 是坏 JSON → 同样走 catch，错误来源是 JSON.parse，当关着
  {
    const dir = makeStateDir('single-body.json', '{坏 json');
    tmpDirs.push(dir);
    S.STATE_DIR = dir;
    const t = mk({ seq: 3 });
    createScheduleWakeV2(t.deps)('group:100', 'atMention', { deferMs: 0 });
    await fireWake(t);
    assert.equal(t.noted.length, 0, '坏 JSON 也不记 pending');
    assert.equal(t.wakes.length, 1, '兜底关闭后照常真唤醒');
    assert.deepEqual(t.wakes[0], { k: 'group:100', r: 'atMention' });
    assert.equal(t.cancelled.includes('group:100'), true);
    assert.equal(t.logs.some((m) => /只有一个她/.test(m)), false);
  }

  // c. enabled:true 且 key !== primaryKey → 单人闸拦下：只记 pending（seq 透传），不真唤醒
  {
    const dir = makeStateDir('single-body.json', JSON.stringify({ enabled: true, primaryKey: `private:${OWNER}` }));
    tmpDirs.push(dir);
    S.STATE_DIR = dir;
    const t = mk({ seq: 7 });
    createScheduleWakeV2(t.deps)('group:100', 'atMention', { deferMs: 0 });
    await tick();
    assert.equal(t.wakes.length, 0, '单人闸拦下，不发真实唤醒');
    assert.equal(t.cancelled.length, 0, '没走到真实唤醒，不取消回复检查');
    assert.deepEqual(t.noted[0], { k: 'group:100', r: 'atMention', seq: 7 }, 'pending 的 seq 来自会话状态');
    assert.equal(t.noted.length, 1);
    assert.match(t.logs.find((m) => /只有一个她/.test(m)), /现在在 private:<qq-id>/);
  }

  // d. presence 文件是坏内容 → readPresenceElsewhere 兜底按没人在，继续真唤醒
  {
    const dir = makeStateDir('presence.json', '{坏 presence');
    tmpDirs.push(dir);
    S.STATE_DIR = dir;
    const t = mk({ seq: 2 });
    createScheduleWakeV2(t.deps)('private:<qq-id>', 'question', { deferMs: 0 });
    await fireWake(t);
    assert.equal(t.noted.length, 0, '坏 presence 不记 pending');
    assert.equal(t.wakes.length, 1, '按没人在处理，照常真唤醒');
    assert.deepEqual(t.wakes[0], { k: 'private:<qq-id>', r: 'question' });
    assert.equal(t.cancelled.includes('private:<qq-id>'), true);
    assert.equal(t.logs.some((m) => /她正在/.test(m)), false);
  }

  // e. deps.selfPresenceElsewhere 抛错 → catch 兜底按没人在，继续真唤醒
  {
    const dir = makeStateDir('presence.json');
    tmpDirs.push(dir);
    S.STATE_DIR = dir;
    const t = mk({
      selfPresenceElsewhere: () => { throw new Error('presence 炸了'); },
      seq: 2,
    });
    createScheduleWakeV2(t.deps)('private:<qq-id>', 'question', { deferMs: 0 });
    await fireWake(t);
    assert.equal(t.noted.length, 0, '抛错也不记 pending');
    assert.equal(t.wakes.length, 1, '兜底按没人在，照常真唤醒');
    assert.deepEqual(t.wakes[0], { k: 'private:<qq-id>', r: 'question' });
    assert.equal(t.cancelled.includes('private:<qq-id>'), true);
    assert.equal(t.logs.some((m) => /她正在/.test(m)), false);
  }

  // f. ownerKey 与当前 key 相等 → 跳过在场闸（自己就是 holder 的正常路径），桩都不该被调
  {
    const dir = makeStateDir('presence.json');
    tmpDirs.push(dir);
    S.STATE_DIR = dir;
    const t = mk({
      selfPresenceElsewhere: (k) => {
        t.presenceCalls.push(k);
        return { holder: 'group:1', remainingSec: 60 };
      },
      seq: 4,
    });
    createScheduleWakeV2(t.deps)(`private:${OWNER}`, 'question', { deferMs: 0 });
    await fireWake(t);
    assert.equal(t.presenceCalls.length, 0, 'owner 私聊短路，根本不查在场');
    assert.equal(t.noted.length, 0);
    assert.equal(t.wakes.length, 1, '老大私聊永远能叫醒她');
    assert.deepEqual(t.wakes[0], { k: `private:${OWNER}`, r: 'question' });
    assert.equal(t.cancelled.includes(`private:${OWNER}`), true);
  }

  // ── 主流调度路径：预热 / 模式闸 / 在场闸 / 合并窗口 / 忙 / 睡眠定时器 / 攒批窗口回退 ──

  // g. gptsovits 引擎先预热；预热抛错也吞掉，不挡唤醒
  {
    const t = mk({ cfg: { ownerQQ: OWNER, socialV2: { enabled: true, voice: { tts: { engine: 'gptsovits' } } } } });
    createScheduleWakeV2(t.deps)('group:1', '概率');
    assert.equal(t.prewarms.length, 1, 'gptsovits 触发预热');
    const boom = mk({ prewarmThrows: true, cfg: { ownerQQ: OWNER, socialV2: { enabled: true, voice: { tts: { engine: 'gptsovits' } } } } });
    assert.doesNotThrow(() => createScheduleWakeV2(boom.deps)('group:1', '概率'));
  }

  // h. 会话不在当前模式允许范围 → 跳过，不记 pending 不唤醒
  {
    const t = mk({ allowed: false, seq: 5 });
    createScheduleWakeV2(t.deps)('group:1', '概率');
    assert.equal(t.wakes.length, 0);
    assert.equal(t.noted.length, 0);
    assert.match(t.logs.at(-1), /跳过计划唤醒 group:1（概率）：会话已不在当前模式允许范围内/);
  }

  // i. 在场闸：她在别处 → 只记 pending（seq 透传），不真唤醒
  {
    const t = mk({
      seq: 5,
      selfPresenceElsewhere: () => ({ holder: 'group:9', remainingSec: 55 }),
    });
    createScheduleWakeV2(t.deps)('private:<qq-id>', '概率');
    assert.equal(t.wakes.length, 0);
    assert.equal(t.cancelled.length, 0);
    assert.deepEqual(t.noted[0], { k: 'private:<qq-id>', r: '概率', seq: 5 });
    assert.match(t.logs.at(-1), /她正在 group:9 那边（还剩 55s）/);
  }

  // j. force 先拆旧合并窗口定时器
  {
    cleared = 0;
    const t = mk({ st: { pendingWakeTimer: 'old', pendingWakeReason: '概率' } });
    createScheduleWakeV2(t.deps)('group:1', '概率', { force: true });
    assert.equal(cleared, 1);
    assert.notEqual(t.st.pendingWakeTimer, 'old', '旧窗口定时器被拆掉，换上新的');
    assert.equal(t.st.pendingWakeReason, '概率');
    assert.equal(t.cancelled.includes('group:1'), true);
  }

  // k. 合并窗口内按优先级升级原因；优先级不升就不改
  {
    const up = mk({ st: { pendingWakeTimer: 'live', pendingWakeReason: '概率' } });
    createScheduleWakeV2(up.deps)('group:1', 'memeDone');
    assert.equal(up.st.pendingWakeReason, 'memeDone');
    assert.match(up.logs.at(-1), /合并窗口内升级唤醒原因 group:1: 概率 -> memeDone/);
    const noUp = mk({ st: { pendingWakeTimer: 'live', pendingWakeReason: 'memeDone' } });
    createScheduleWakeV2(noUp.deps)('group:1', '概率');
    assert.equal(noUp.st.pendingWakeReason, 'memeDone');
  }

  // l. 私聊防抖：窗口内又来消息 → 重置计时
  {
    cleared = 0;
    const t = mk({ st: { pendingWakeTimer: 'live', pendingWakeReason: '概率' }, privateWindow: 10000 });
    createScheduleWakeV2(t.deps)('private:5', '概率');
    assert.equal(cleared, 1, '又来了消息就重置窗口');
    assert.equal(timers.at(-1).ms, 10000);
    await fireWake(t);
    assert.deepEqual(t.wakes, [{ k: 'private:5', r: '概率' }]);
  }

  // m. 会话忙 → 记 pending 待唤醒，不真唤醒
  {
    const t = mk({ busy: true, seq: 9 });
    createScheduleWakeV2(t.deps)('group:1', '概率');
    assert.equal(t.wakes.length, 0);
    assert.deepEqual(t.noted[0], { k: 'group:1', r: '概率', seq: 9 });
    assert.equal(t.cancelled.length, 0);
  }

  // n. 真实唤醒接管：清掉睡眠定时器
  {
    const t = mk({ st: { sleepTimer: 's' } });
    createScheduleWakeV2(t.deps)('group:1', '概率');
    assert.equal(t.st.sleepTimer, null);
    assert.equal(t.cancelled.includes('group:1'), true);
  }

  // o. 攒批窗口四级回退：deferMs 优先 → 私聊专用窗口 → 全局 → 会话级 → 8000
  {
    const defer = mk();
    createScheduleWakeV2(defer.deps)('group:1', '概率', { deferMs: 1500 });
    assert.equal(timers.at(-1).ms, 1500);

    const global = mk({ cfg: { ownerQQ: OWNER, socialV2: { enabled: true, wake: { batchWindowMs: 6000 } } } });
    createScheduleWakeV2(global.deps)('group:1', '概率');
    assert.equal(timers.at(-1).ms, 6000);

    const fromSt = mk({ st: { wakeConfig: { batchWindowMs: 3000 } }, cfg: { ownerQQ: OWNER, socialV2: { enabled: true } } });
    createScheduleWakeV2(fromSt.deps)('group:1', '概率');
    assert.equal(timers.at(-1).ms, 3000);

    const fallback = mk({ cfg: { ownerQQ: OWNER, socialV2: { enabled: true, wake: { batchWindowMs: 0 } } } });
    createScheduleWakeV2(fallback.deps)('group:1', '概率');
    assert.equal(timers.at(-1).ms, 8000);

    const priv = mk();
    createScheduleWakeV2(priv.deps)('private:5', '概率');
    assert.equal(timers.at(-1).ms, 10000);
  }
} finally {
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  S.STATE_DIR = realStateDir;
  process.chdir(realCwd);
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\nwake-schedule-rows：兜底/闸行 + 主流调度路径直测全绿');
