// test-wake-delivery.mjs —— 第 73 刀：createWakeDelivery 直测
// 覆盖：4 种投递结果（成功 / bootstrap 升级 / 拒绝 / 入队）、异常回滚、含图判断、有限潜水回滚。
import { createWakeDelivery } from '../src/bridge-wake-delivery.js';

let n = 0;
const okA = async (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

const makeDeps = (over = {}) => {
  const calls = [];
  const rec = (name) => (...a) => { calls.push([name, ...a]); };
  const deps = {
    addPendingWakeKey: rec('addPendingWakeKey'),
    armPendingWakeLease: rec('armPendingWakeLease'),
    dropPendingWakeKey: rec('dropPendingWakeKey'),
    disarmPendingWakeLease: rec('disarmPendingWakeLease'),
    deliverPrompt: async () => ({ ok: true }),
    saveSocialV2State: rec('saveSocialV2State'),
    setupSleepTimerV2: rec('setupSleepTimerV2'),
    enqueueForRetry: rec('enqueueForRetry'),
    log: (...a) => { calls.push(['log', ...a]); },
    ...over,
  };
  return { deps, calls, names: () => calls.map((c) => c[0]) };
};

const makeSt = (over = {}) => ({
  unread: [],
  recentMessages: [],
  lastVisionWokeAt: 0,
  wakeTimes: [1000],
  bootstrapSent: false,
  wakeConfig: { sleepUntil: null, infinite: true },
  ...over,
});

// 1. 成功（无 bootstrap）：只动 pending，不置 bootstrapSent
{
  const { deps, names } = makeDeps();
  const d = createWakeDelivery(deps);
  const st = makeSt();
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(names().includes('addPendingWakeKey'), '成功路径：加 pending');
  await okA(names().includes('armPendingWakeLease'), '成功路径：挂租约');
  await okA(!names().includes('dropPendingWakeKey'), '成功路径：不删 pending');
  await okA(names().includes('saveSocialV2State') === false, '成功路径：不额外落盘');
  await okA(st.bootstrapSent === false, '成功路径：bootstrapSent 保持 false');
}

// 2. bootstrap 升级：置 bootstrapSent + 落盘
{
  const { deps, names } = makeDeps();
  const d = createWakeDelivery(deps);
  const st = makeSt();
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: true });
  await okA(st.bootstrapSent === true, 'bootstrap：置真');
  await okA(names().includes('saveSocialV2State'), 'bootstrap：落盘');
}

// 3. 拒绝：删 pending、回滚 wakeTimes
{
  const { deps, names } = makeDeps({ deliverPrompt: async () => ({ ok: false, error: 'denied' }) });
  const d = createWakeDelivery(deps);
  const st = makeSt({ wakeTimes: [1000] });
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(names().includes('dropPendingWakeKey'), '拒绝：删 pending');
  await okA(names().includes('disarmPendingWakeLease'), '拒绝：摘租约');
  await okA(st.wakeTimes.length === 0, '拒绝：wakeTimes 回滚');
}

// 4. 入队：不删 pending、不置 bootstrap
{
  const { deps, names } = makeDeps({ deliverPrompt: async () => ({ queued: true }) });
  const d = createWakeDelivery(deps);
  const st = makeSt();
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(!names().includes('dropPendingWakeKey'), '入队：保留 pending');
  await okA(st.bootstrapSent === false, '入队：不置 bootstrap');
}

// 5. 异常：回滚
{
  const { deps, names } = makeDeps({ deliverPrompt: async () => { throw new Error('boom'); } });
  const d = createWakeDelivery(deps);
  const st = makeSt({ wakeTimes: [1000] });
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(names().includes('dropPendingWakeKey'), '异常：删 pending');
  await okA(st.wakeTimes.length === 0, '异常：wakeTimes 回滚');
  await okA(names().filter((x) => x === 'log').length >= 1, '异常：写日志');
}

// 6. 内联未读含图：置 lastVisionWokeAt + needVision
{
  let seen = null;
  const { deps } = makeDeps({ deliverPrompt: async (k, p, opts) => { seen = opts; return { ok: true }; } });
  const d = createWakeDelivery(deps);
  const st = makeSt({ unread: [{ hasMedia: true }] });
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(st.lastVisionWokeAt === 2000, '含图：记 lastVisionWokeAt');
  await okA(seen && seen.needVision === true, '含图：needVision=true');
}

// 7. 最近消息含图（30 分钟内、晚于上次看图轮）
{
  let seen = null;
  const { deps } = makeDeps({ deliverPrompt: async (k, p, opts) => { seen = opts; return { ok: true }; } });
  const d = createWakeDelivery(deps);
  const st = makeSt({ lastVisionWokeAt: 1000, recentMessages: [{ hasMedia: true, isSelf: false, time: 1500 }] });
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(seen && seen.needVision === true, '最近消息含图：needVision=true');
}

// 8. 超 30 分钟的旧图不算
{
  let seen = null;
  const { deps } = makeDeps({ deliverPrompt: async (k, p, opts) => { seen = opts; return { ok: true }; } });
  const d = createWakeDelivery(deps);
  const st = makeSt({ lastVisionWokeAt: 0, recentMessages: [{ hasMedia: true, isSelf: false, time: 1000 }] });
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 1000 + 31 * 60 * 1000, wakeTime: 0, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(seen && seen.needVision === false, '超 30 分钟旧图：needVision=false');
}

// 9. hadFiniteSleep 回滚：恢复 sleepUntil + 重挂定时器
{
  const { deps, names } = makeDeps({ deliverPrompt: async () => ({ ok: false }) });
  const d = createWakeDelivery(deps);
  const st = makeSt({ wakeConfig: { sleepUntil: null, infinite: false } });
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: true, prevSleepUntil: '2026-12-15T22:00:00.000Z', upgradeToBootstrap: false });
  await okA(st.wakeConfig.sleepUntil === '2026-12-15T22:00:00.000Z', '有限潜水：恢复 sleepUntil');
  await okA(st.wakeConfig.infinite === false, '有限潜水：infinite=false');
  await okA(names().includes('setupSleepTimerV2'), '有限潜水：重挂定时器');
}

// 10. hadFiniteSleep=false 不重挂定时器
{
  const { deps, names } = makeDeps({ deliverPrompt: async () => ({ ok: false }) });
  const d = createWakeDelivery(deps);
  const st = makeSt();
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(!names().includes('setupSleepTimerV2'), '无限潜水：不重挂定时器');
}

// 11. 连续成功不误删 wakeTimes
{
  const { deps } = makeDeps();
  const d = createWakeDelivery(deps);
  const st = makeSt({ wakeTimes: [1000] });
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(st.wakeTimes.length === 1 && st.wakeTimes[0] === 1000, '成功：wakeTimes 保留');
}

// 12. st 是引用：就地改写
{
  const { deps } = makeDeps({ deliverPrompt: async () => ({ ok: true }) });
  const d = createWakeDelivery(deps);
  const st = makeSt({ unread: [{ hasMedia: true }] });
  const before = st;
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  await okA(before === st && st.lastVisionWokeAt === 2000, 'st 引用不变且被就地改写');
}

// 13. 传输层断线：放回队列 + 回滚唤醒时间 + 恢复有限潜水（2026-12-23 起，这段是「断线重投」的判据）
{
  const { deps, calls, names } = makeDeps({ deliverPrompt: async () => { throw new Error('fetch failed'); } });
  const d = createWakeDelivery(deps);
  const st = makeSt({ wakeTimes: [1000], wakeConfig: { sleepUntil: null, infinite: false } });
  await d({ key: 'k', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: true, prevSleepUntil: '2026-12-15T22:00:00.000Z', upgradeToBootstrap: false });
  const enq = calls.find((c) => c[0] === 'enqueueForRetry');
  await okA(!!enq, '断线：放回队列');
  await okA(enq && enq[3] && enq[3].retryTransport === true, '断线：标记 retryTransport');
  await okA(st.wakeTimes.length === 0, '断线：wakeTimes 回滚');
  await okA(st.wakeConfig.sleepUntil === '2026-12-15T22:00:00.000Z' && names().includes('setupSleepTimerV2'), '断线：有限潜水也回滚并重挂定时器');
  await okA(!names().includes('dropPendingWakeKey') === false, '断线：释放 pending（下一轮重新挂）');
}

// 14. 连断超过 5 次：不再入队，只记放弃（避免死循环重投）
{
  const { deps, calls } = makeDeps({ deliverPrompt: async () => { throw new Error('ECONNRESET'); } });
  const d = createWakeDelivery(deps);
  const st = makeSt({ wakeTimes: [1000] });
  const run = () => d({ key: 'k2', st, reason: 'r', promptText: 'p', now: 2000, wakeTime: 1000, hadFiniteSleep: false, prevSleepUntil: null, upgradeToBootstrap: false });
  for (let i = 0; i < 6; i += 1) { st.wakeTimes = [1000]; await run(); }
  const enq = calls.filter((c) => c[0] === 'enqueueForRetry').length;
  await okA(enq === 5, `连断：前 5 次入队、第 6 次放弃（实际入队 ${enq} 次）`);
  await okA(calls.some((c) => c[0] === 'log' && String(c[1]).includes('连断')), '连断：日志写明放弃');
}

console.log(`✓ ${n} 条断言全部通过`);