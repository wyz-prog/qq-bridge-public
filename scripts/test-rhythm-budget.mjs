// 节律预算判据（2026-12-07）：把「每天 8 跳、上午烧完、下午起躺平」改成
// 令牌桶 —— 白天缓慢补点、夜间更慢、最多攒 burst 点，用 1 点做一件事。
// 同时锁住日界：必须按本地日期翻篇（原来按 UTC，北京 08:00 就重置一天）。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as lib from '../src/autonomous/autonomous-scheduler-lib.js';

const {
  RHYTHM_DEFAULTS, resolveRhythmConfig, localDayKey, rhythmRate,
  refillCredit, rolloverHops, decideTick, nextIdleState
} = lib;

const local = (y, m, d, hh = 12, mm = 0) => new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
const baseCfg = (rhythm = {}) => ({
  autonomous: { scheduler: { rhythm: { enabled: true, hourly: 0.75, nightHourly: 0.25, burst: 2, wakeHour: 8, sleepHour: 23, ...rhythm } } }
});

// R① 导出与默认值
test('R① 节律预算函数已导出且默认值安全', () => {
  assert.equal(typeof resolveRhythmConfig, 'function');
  assert.equal(typeof localDayKey, 'function');
  assert.equal(typeof refillCredit, 'function');
  assert.equal(typeof rhythmRate, 'function');
  const d = resolveRhythmConfig({});
  assert.equal(d.enabled, true);
  assert.ok(d.hourly > d.nightHourly, '白天恢复速率必须高于夜间');
  assert.ok(d.burst >= 1 && d.burst <= 24);
});

// R② 日界按本地日期，不按 UTC
test('R② localDayKey 用本地日期（UTC 会差一天的时刻也判对）', () => {
  const at = local(2026, 12, 7, 0, 30); // 本地 00:30 = UTC 前一天 16:30
  assert.equal(localDayKey(at), '2026-12-07');
});

// R③ 跨本地日归零，并保留 credit / 重拨补点起点
test('R③ rolloverHops 跨本地日归零且 lastRefillAt 拨到此刻', () => {
  const at = local(2026, 12, 7, 0, 30);
  const out = rolloverHops({ hops: 8, idleRounds: 2, restStreak: 1, day: '2026-12-06', credit: 1.4, lastRefillAt: at - 3600000 }, at);
  assert.equal(out.hops, 0);
  assert.equal(out.idleRounds, 0);
  assert.equal(out.restStreak, 0);
  assert.equal(out.day, '2026-12-07');
  assert.equal(out.credit, 1.4, '攒下的节律点跨天保留');
  assert.equal(out.lastRefillAt, at, '避免把整夜重复补一遍');
});

// R④ 白天补点 + 上限封顶
test('R④ refillCredit 白天 0.75/h，最多攒到 burst', () => {
  const t0 = local(2026, 12, 7, 10, 0);
  const cfg = baseCfg();
  const one = refillCredit({ state: { credit: 0, lastRefillAt: t0 }, at: t0 + 3600000, cfg });
  assert.equal(one.credit, 0.75, '1h 补 0.75 点');
  const many = refillCredit({ state: { credit: 0, lastRefillAt: t0 }, at: t0 + 10 * 3600000, cfg });
  assert.equal(many.credit, 2, '再久也只攒到 burst=2');
});

// R⑤ 夜间补得更慢
test('R⑤ 夜间 0.25/h：同样是 4h，补得比白天少', () => {
  const t2 = local(2026, 12, 7, 2, 0);
  const cfg = baseCfg();
  const night = refillCredit({ state: { credit: 0, lastRefillAt: t2 }, at: t2 + 4 * 3600000, cfg });
  assert.equal(night.credit, 1, '夜间 4h 只补 1 点');
  assert.equal(rhythmRate({ at: t2, cfg }), 0.25);
  assert.equal(rhythmRate({ at: local(2026, 12, 7, 14, 0), cfg }), 0.75);
});

// R⑥ 旧状态没有 credit → 平滑迁移成一桶满额度
test('R⑥ 旧 hops 文件无 credit 字段时初始化为 burst', () => {
  const at = local(2026, 12, 7, 9, 0);
  const out = refillCredit({ state: { hops: 8, day: '2026-12-07' }, at, cfg: baseCfg() });
  assert.equal(out.credit, 2);
});

// R⑦ 预算不足 → 停派，且原因可读
test('R⑦ credit < 1 时 decideTick 停派并给 throttled 标记', () => {
  const at = local(2026, 12, 7, 14, 0);
  const cfg = { ...baseCfg({ hourly: 0.75 }), autonomous: { ...baseCfg().autonomous, enabled: true } };
  const sc = lib.resolveSchedulerConfig(cfg);
  const no = decideTick({ hops: 0, presence: 'PRESENT', enabled: true, cfg: sc, at, mood: 0.1, credit: 0.4 });
  assert.equal(no.tick, false);
  assert.equal(no.throttled, true);
  assert.match(no.reason, /节律预算不足/);
  const yes = decideTick({ hops: 0, presence: 'PRESENT', enabled: true, cfg: sc, at, mood: 0.1, credit: 1.2 });
  assert.equal(yes.tick, true, '攒够 1 点就恢复派活');
});

// R⑧ 不传 credit 的旧调用行为不变
test('R⑧ 不传 credit 时保持旧行为（现有调用零回归）', () => {
  const cfg = { enabled: true, maxHops: 8, idleSilentRounds: 3, heartbeatMs: 1800000 };
  const r = decideTick({ hops: 0, presence: 'PRESENT', enabled: true, cfg, mood: 0.1 });
  assert.equal(r.tick, true);
  assert.equal(r.throttled, undefined);
});

// R⑨ 节律关闭 → 不设预算闸，credit 直接满
test('R⑨ rhythm.enabled=false 时不拦派活', () => {
  const at = local(2026, 12, 7, 14, 0);
  const cfg = baseCfg({ enabled: false });
  const sc = lib.resolveSchedulerConfig({ autonomous: { enabled: true, scheduler: cfg.autonomous.scheduler } });
  const r = decideTick({ hops: 0, presence: 'PRESENT', enabled: true, cfg: sc, at, mood: 0.1, credit: 0 });
  assert.equal(r.tick, true, '关闭节律后回到旧语义');
  assert.equal(refillCredit({ state: { credit: 0 }, at, cfg: sc }).credit, RHYTHM_DEFAULTS.burst);
});

// R⑩ 静默只静默一轮：撞空转门禁后计数清零，下轮能重新评估
test('R⑩ 空转静默后 idleRounds 归零，不会把一天静默死', () => {
  const out = nextIdleState({ idleRounds: 3, decision: { silent: true }, restStreak: 1 });
  assert.equal(out.idleRounds, 0, '静默一次就清零');
  assert.equal(out.restStreak, 1, '静默不算休息，连歇不动');
});

// R⑪ 自主选择休息 → 连歇 +1；做了事 → 双清零
test('R⑪ 休息累加连歇，真做事后连歇与空转都归零', () => {
  assert.deepEqual(nextIdleState({ idleRounds: 0, decision: { rest: true }, restStreak: 2 }), { idleRounds: 0, restStreak: 3 });
  assert.deepEqual(nextIdleState({ idleRounds: 2, didWork: true, restStreak: 3 }), { idleRounds: 0, restStreak: 0 });
});

// R⑫ 资源暂停 / 冻结不算她的空转
test('R⑫ paused / frozen 不累加 idleRounds', () => {
  assert.equal(nextIdleState({ idleRounds: 2, outcome: 'paused' }).idleRounds, 2);
  assert.equal(nextIdleState({ idleRounds: 2, outcome: 'frozen' }).idleRounds, 2);
  assert.equal(nextIdleState({ idleRounds: 2, outcome: 'denied' }).idleRounds, 3, '被策略拒绝才计一次空转');
  assert.equal(nextIdleState({ idleRounds: 2, outcome: 'failed' }).idleRounds, 3, '执行失败也计一次');
});

// R⑬ 跨天补点起点只拨一次：翻篇后心跳必须把新状态写回，否则第二天永远补不上
// （2026-12-08 线上事故：预算不足的 SKIP 不落盘 → day 停在昨天 → 每次心跳都重拨起点）
test('R⑬ 跨天翻篇一次后能按速率攒够 1 点，不会永远停在旧 credit', () => {
  const cfg = baseCfg();
  const t1 = local(2026, 12, 8, 9, 0); // 本地 09:00，跨天后的第一次心跳
  const stale = { hops: 9, credit: 0.106, lastRefillAt: local(2026, 12, 7, 23, 55), day: '2026-12-07', idleRounds: 0, restStreak: 0 };
  const first = refillCredit({ state: rolloverHops(stale, t1), at: t1, cfg });
  assert.equal(first.day, '2026-12-08', '翻篇到本地今天');
  assert.equal(first.credit, 0.106, '首次只翻篇、不把整夜重复补一遍');
  assert.equal(first.lastRefillAt, t1);
  // 心跳把 first 写回磁盘后，3 小时后的下一次心跳应正常攒点（0.75/h → 封顶 burst=2）
  const t2 = t1 + 3 * 3600000;
  const second = refillCredit({ state: rolloverHops(first, t2), at: t2, cfg });
  assert.equal(second.day, '2026-12-08');
  assert.ok(second.credit >= 1, `3 小时后应攒够能干活的一整点，实际 ${second.credit}`);
  assert.equal(second.credit, 2, '按 0.75/h 攒满上限');
});

