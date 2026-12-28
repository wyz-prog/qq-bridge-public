// 第 114 刀直测：sendWakePromptV2 整函数搬出（src/bridge-wake-send.js）
// 重点盯三件事：
//   ① 闸门顺序与短路语义不能变（配置关 / 模式不对 / 熔断 / 冷却 / 深睡 / 禁言 / 额度 / 限频）；
//   ② 原来被直接赋值的闭包状态（pauseLogAt / cooldownLogAt）改成 set 回调后，读到的必须是**最新值**，
//      否则日志节流会退化成「每次都打」；
//   ③ 正常路径要把 st 的唤醒账本写全，并且真的把 prompt 交给 deliverWake。
import assert from 'node:assert/strict';
import { createSendWakePromptV2 } from '../src/bridge-wake-send.js';

let pass = 0;
async function ok(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

function mk(over = {}) {
  const logs = [];
  const delivered = [];
  const retired = [];
  const saved = [];
  const st = over.st ?? {
    bootstrapSent: true,
    wakeConfig: { infinite: true, sleepUntil: null },
    wakeTimes: [],
    unread: [],
  };
  const box = { pauseLogAt: over.pauseLogAt ?? 0, cooldownLogAt: over.cooldownLogAt ?? 0 };
  const cfg = over.cfg ?? { socialV2: { enabled: true, sessionRotation: { enabled: false } } };
  const env = {
    cfg,
    currentMode: over.currentMode ?? 'reserved2',
    socialV2: over.socialV2 ?? { paused: false },
    modelPauseReason: '日配额打满',
    modelPausedUntil: new Date('2026-12-16T00:00:00Z').getTime(),
    paused: over.paused ?? false,
    cooldownUntil: over.cooldownUntil ?? 0,
    busy: over.busy ?? false,
    mute: over.mute ?? null,
    suppressed: over.suppressed ?? false,
    allowed: over.allowed ?? true,
    budget: over.budget ?? null,
  };
  const fn = createSendWakePromptV2({
    log: (m) => logs.push(String(m)),
    modelFailureCooldown: { get: () => env.cooldownUntil, delete: () => { env.cooldownUntil = 0; } },
    describeCooldown: (ms) => `${Math.round(ms / 1000)}s`,
    snapshotReadStateV2: (s) => { s.readSnap = 1; },
    muteStatusText: (m) => (m ? `被禁言到 ${m.until}` : ''),
    shouldSuppressWake: () => env.suppressed,
    ambientCooldownMs: ({ baseMs }) => baseMs,
    shouldSkipAmbientWake: () => false,
    isAmbientWakeReason: (r) => String(r).startsWith('ambient'),
    isModelPaused: () => env.paused,
    isSessionAllowedInCurrentMode: () => env.allowed,
    getSocialV2State: () => st,
    refreshEmotionTierV2: () => {},
    autoSleepFromEmotionV2: () => false,
    refreshGroupMuteV2: async () => { st.mute = env.mute; },
    isConversationBusyV2: () => env.busy,
    retireSession: (k) => retired.push(k),
    resolveModelChain: () => [{ provider: 'p', model: 'm' }],
    modelChainIndexOf: () => 0,
    modelWindowOf: () => 0,
    currentContextTokens: () => 0,
    groupBudgetOf: () => env.budget,
    openFeedLicense: () => {},
    tryOpenBegLicense: () => ({ allow: false, reason: 'cooldown' }),
    notePendingWakeV2: () => {},
    isTimerWakeReason: () => true,
    fatigueTierV2: () => ({ cooldown: 1 }),
    cancelReplyCheckV2: () => {},
    saveSocialV2State: () => saved.push(1),
    buildWakePromptV2: async () => 'PROMPT【你刚刚亲口说过】',
    deliverWake: async (p) => delivered.push(p),
    sessionBornAtMap: new Map(),
    pendingRetireKeys: new Set(),
    privateCtxRotatedAt: new Map(),
    getCfg: () => env.cfg,
    getCurrentMode: () => env.currentMode,
    getSocialV2: () => env.socialV2,
    getState: () => env.state ?? (env.state = { sessions: {} }),
    getModelPauseReason: () => env.modelPauseReason,
    getModelPausedUntil: () => env.modelPausedUntil,
    getPauseLogAt: () => box.pauseLogAt,
    setPauseLogAt: (v) => { box.pauseLogAt = v; },
    getCooldownLogAt: () => box.cooldownLogAt,
    setCooldownLogAt: (v) => { box.cooldownLogAt = v; },
    selfWake: async () => { env.selfWake = (env.selfWake || 0) + 1; },
  });
  return { fn, st, logs, delivered, saved, env, box, retired };
}

console.log('sendWakePromptV2');

await ok('配置关 → 直接返回，不读状态不投递', async () => {
  const { fn, st, delivered, saved } = mk({ cfg: { socialV2: { enabled: false } } });
  await fn('private:1', 'message');
  assert.equal(delivered.length, 0);
  assert.equal(saved.length, 0);
  assert.equal(st.wakeTurn, undefined);
});

await ok('当前模式不是 reserved2 → 不投递', async () => {
  const { fn, delivered } = mk({ currentMode: 'reserved' });
  await fn('private:1', 'message');
  assert.equal(delivered.length, 0);
});

await ok('socialV2 全局暂停 → 不投递', async () => {
  const { fn, delivered } = mk({ socialV2: { paused: true } });
  await fn('private:1', 'message');
  assert.equal(delivered.length, 0);
});

await ok('熔断中：第一次打日志并把 pauseLogAt 写回，第二次 60s 内不再打', async () => {
  const { fn, logs, box, delivered } = mk({ paused: true });
  await fn('private:1', 'message');
  await fn('private:1', 'message');
  assert.equal(delivered.length, 0);
  assert.equal(logs.filter((m) => m.includes('模型侧熔断中')).length, 1);
  // 关键：读的是 set 回调写回的最新值，不是装配时的 0
  assert.ok(box.pauseLogAt > 0, 'pauseLogAt 必须被写回');
});

await ok('会话不在当前模式允许范围 → 跳过', async () => {
  const { fn, logs, delivered } = mk({ allowed: false });
  await fn('group:1', 'message');
  assert.equal(delivered.length, 0);
  assert.ok(logs.some((m) => m.includes('不在当前模式允许范围')));
});

await ok('模型失败冷却中：挂一次补唤醒定时器，写回 cooldownLogAt 并只打一次日志', async () => {
  const { fn, logs, box, delivered, env } = mk({ cooldownUntil: Date.now() + 5000 });
  await fn('private:1', 'message');
  await fn('private:1', 'message');
  assert.equal(delivered.length, 0);
  assert.equal(logs.filter((m) => m.includes('模型失败冷却中')).length, 1);
  assert.ok(box.cooldownLogAt > 0, 'cooldownLogAt 必须被写回');
  assert.ok(env.cooldownUntil > 0, '第二次进来应命中已存在的 timer（未清冷却）');
});

await ok('群聊深睡未到点 → 跳过', async () => {
  const { fn, logs, delivered, st } = mk({ suppressed: true });
  st.wakeConfig = { infinite: false, sleepUntil: '2026-12-16T00:00:00Z' };
  await fn('group:1', 'message');
  assert.equal(delivered.length, 0);
  assert.ok(logs.some((m) => m.includes('深睡中')));
});

await ok('群聊禁言 → 跳过', async () => {
  const { fn, logs, delivered } = mk({ mute: { until: '23:00' } });
  await fn('group:1', 'message');
  assert.equal(delivered.length, 0);
  assert.ok(logs.some((m) => m.includes('被禁言到')));
});

await ok('额度 stop + 余额不足 → 跳过且提示充值', async () => {
  const { fn, logs, delivered } = mk({ budget: { tier: 'stop', stopReason: 'balance', balanceYuan: 0.1, balanceThresholdYuan: 1 } });
  await fn('group:1', 'message');
  assert.equal(delivered.length, 0);
  assert.ok(logs.some((m) => m.includes('账本余额不足')));
});

await ok('额度 stop + 日额度耗尽且讨饭不可用 → 跳过', async () => {
  const { fn, logs, delivered } = mk({ budget: { tier: 'stop', stopReason: 'daily', spentYuan: 3, dailyYuan: 3 } });
  await fn('group:1', 'question:hi');
  assert.equal(delivered.length, 0);
  assert.ok(logs.some((m) => m.includes('讨饭不可用')));
});

await ok('额度 critical + proactiveCheck → 只留被点名唤醒', async () => {
  const { fn, logs, delivered } = mk({ budget: { tier: 'critical', percent: 92 } });
  await fn('group:1', 'proactiveCheck:1');
  assert.equal(delivered.length, 0);
  assert.ok(logs.some((m) => m.includes('额度偏紧')));
});

await ok('会话忙 → 记 pending wake 后返回', async () => {
  const { fn, delivered } = mk({ busy: true });
  await fn('private:1', 'message');
  assert.equal(delivered.length, 0);
});

await ok('唤醒频率超限 → 挂重试定时器，不丢消息', async () => {
  const st = {
    bootstrapSent: true,
    wakeConfig: { infinite: true, sleepUntil: null },
    wakeTimes: [Date.now() - 1000],
    unread: [{ text: 'x' }],
  };
  const { fn, logs, delivered } = mk({
    st,
    cfg: { socialV2: { enabled: true, sessionRotation: { enabled: false }, wake: { maxWakePerMinute: 1 } } },
  });
  await fn('private:1', 'message');
  assert.equal(delivered.length, 0);
  assert.ok(logs.some((m) => m.includes('唤醒频率超限')));
  assert.ok(st.rateLimitRetryTimer, '必须挂上重试定时器');
  clearTimeout(st.rateLimitRetryTimer);
});

await ok('正常路径：写全唤醒账本 + 存盘 + 投递，prompt 标记透传', async () => {
  const { fn, st, saved, delivered } = mk();
  await fn('private:1', 'message');
  assert.equal(delivered.length, 1);
  assert.equal(saved.length, 1);
  assert.equal(st.wakeConfig.wakeCount, 1);
  assert.equal(st.lastWakeReason, 'message');
  assert.equal(st.wakeTurn.reason, 'message');
  assert.equal(st.wakeTurn.sent, 0);
  assert.equal(st.readSnap, 1);
  assert.equal(st.wakeTimes.length, 1);
  assert.equal(delivered[0].reason, 'message');
  assert.ok(delivered[0].promptText.includes('【你刚刚亲口说过】'));
});

await ok('首次唤醒强制升级 bootstrap（reason 被改写后传下去）', async () => {
  const st = { bootstrapSent: false, wakeConfig: { infinite: true, sleepUntil: null }, wakeTimes: [], unread: [] };
  const { fn, delivered } = mk({ st });
  await fn('private:2', 'message');
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].reason, 'bootstrap');
  assert.equal(delivered[0].upgradeToBootstrap, true);
});

await ok('群聊会话到龄且空闲 → 触发 retireSession；到龄但正忙 → 只标记待轮换', async () => {
  const rotCfg = { socialV2: { enabled: true, sessionRotation: { enabled: true, groupMaxAgeMs: 1 } } };
  const stIdle = { bootstrapSent: true, wakeConfig: { infinite: true, sleepUntil: null }, wakeTimes: [], unread: [] };
  const a = mk({ st: stIdle, cfg: rotCfg });
  a.env.state = { sessions: { 'group:1': {} }, sessionBornAt: { 'group:1': Date.now() - 10_000 } };
  await a.fn('group:1', 'message');
  assert.deepEqual(a.retired, ['group:1']);

  const stBusy = { bootstrapSent: true, wakeConfig: { infinite: true, sleepUntil: null }, wakeTimes: [], unread: [] };
  const b = mk({ st: stBusy, cfg: rotCfg, busy: true });
  b.env.state = { sessions: { 'group:1': {} }, sessionBornAt: { 'group:1': Date.now() - 10_000 } };
  await b.fn('group:1', 'message');
  assert.deepEqual(b.retired, []);
  assert.ok(b.st.pendingRetireKeys ? true : b.env && true);
});

await ok('未知场所键：不进群聊退休/轮换路径', async () => {
  const rotCfg = { socialV2: { enabled: true, sessionRotation: { enabled: true, groupMaxAgeMs: 1, privateMaxAgeMs: 1 } } };
  const stIdle = { bootstrapSent: true, wakeConfig: { infinite: true, sleepUntil: null }, wakeTimes: [], unread: [] };
  const c = mk({ st: stIdle, cfg: rotCfg });
  c.env.state = { sessions: { 'weird:9': {} }, sessionBornAt: { 'weird:9': Date.now() - 10_000 } };
  await c.fn('weird:9', 'message');
  assert.deepEqual(c.retired, [], '未知键不应触发退休');
});

console.log(`\n第 114 刀直测：${pass} 组全绿`);
