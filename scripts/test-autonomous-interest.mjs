// T3 经历→兴趣 δ · TDD 判据
// 铁律：δ 必须来自注入的真实权重源；无源留空不编造；每条 δ 带 ep-<hash8> 来源；
// 经历账 episodic.jsonl 独立于审计链，写经历不得改动 audit.jsonl（分层契约）。
// 全部在临时夹具跑，不碰真实 state/autonomous。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mod = await import('../src/autonomous/autonomous-interest-lib.js').catch(() => null);
const {
  episodeId, buildEpisode, appendEpisode, readEpisodes,
  listDeltas, validateEpisode, recordInterestDelta, resolveInterestConfig, recordAttempt
} = mod ?? {};

const T0 = Date.parse('2026-12-05T14:00:00+08:00');
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-interest-'));
  fs.mkdirSync(path.join(d, 'state', 'autonomous'), { recursive: true });
  return d;
}
const INTENT = {
  action: 'write_playground',
  target: '/home/user\\DSH-Playground\\paint.txt',
  reason: '空闲且过冷却，试一下新画笔',
  tier: 'T2'
};

// ---------- ① 模块存在 + 配置默认 ----------
test('T3① 模块存在，默认无权重源（fail-closed 不编造）', () => {
  assert.ok(mod, 'autonomous-interest-lib.js 必须存在');
  const c = resolveInterestConfig({});
  assert.equal(c.enabled, false, '总闸默认关');
  assert.equal(typeof c.weightSource, 'function', 'weightSource 必须是函数');
  assert.deepEqual(c.weightSource(INTENT), {}, '默认权重源返回空对象，绝不编造 δ');
});

// ---------- ② episode id 确定性 ----------
test('T3② episodeId 确定性 + ep-<hash8> 格式 + 输入不同则 id 不同', () => {
  assert.ok(mod);
  const a = episodeId({ at: T0, intent: INTENT, outcome: 'ok' });
  const b = episodeId({ at: T0, intent: INTENT, outcome: 'ok' });
  const c = episodeId({ at: T0 + 1, intent: INTENT, outcome: 'ok' });
  assert.match(a, /^ep-[0-9a-f]{8}$/);
  assert.equal(a, b, '同输入同 id（幂等）');
  assert.notEqual(a, c, '时间不同则 id 不同');
});

// ---------- ③ 无源留空 ----------
test('T3③ buildEpisode 无权重源 → interest_delta 空、不编造', () => {
  assert.ok(mod);
  const ep = buildEpisode({
    intent: INTENT, execution: { outcome: 'ok', target: INTENT.target },
    at: T0, weightSource: null
  });
  assert.equal(ep.kind, 'autonomous');
  assert.equal(ep.outcome, 'ok');
  assert.equal(ep.decision_reason, INTENT.reason, 'decision_reason 来自 intent，不现场编造');
  assert.match(ep.id, /^ep-[0-9a-f]{8}$/);
  assert.deepEqual(ep.interest_delta, {}, '无源时 δ 必须是空对象');
  assert.equal(ep.consolidated, false);
});

// ---------- ④ 有源用真实值 ----------
test('T3④ buildEpisode 有注入权重源 → δ 来自源真实返回值', () => {
  assert.ok(mod);
  const weightSource = (ep) => ({ draw: 0.06, rest: -0.02 });
  const ep = buildEpisode({
    intent: INTENT, execution: { outcome: 'ok', target: INTENT.target },
    at: T0, weightSource
  });
  assert.equal(ep.interest_delta.draw, 0.06);
  assert.equal(ep.interest_delta.rest, -0.02);
});

// ---------- ⑤ 坏源不写假值 ----------
test('T3⑤ 权重源返回非数字/NaN/超范围 → δ 被过滤，不写假值', () => {
  assert.ok(mod);
  const dirty = (ep) => ({ draw: 0.05, bad: NaN, txt: '很多', big: 99, zero: 0 });
  const ep = buildEpisode({
    intent: INTENT, execution: { outcome: 'ok', target: INTENT.target },
    at: T0, weightSource: dirty
  });
  assert.equal(ep.interest_delta.draw, 0.05, '合法小 δ 保留');
  assert.equal(ep.interest_delta.bad, undefined, 'NaN 过滤');
  assert.equal(ep.interest_delta.txt, undefined, '字符串过滤');
  assert.equal(ep.interest_delta.big, undefined, '超范围过滤');
  assert.equal(ep.interest_delta.zero, undefined, '零 δ 无意义，过滤');
});

// ---------- ⑥ δ 关联 episode id ----------
test('T3⑥ listDeltas 每条 δ 带 ep-<hash8> 来源，可点回源 episode', () => {
  assert.ok(mod);
  const root = tmp();
  const c = { weightSource: () => ({ draw: 0.06 }) };
  recordInterestDelta(root, {
    intent: INTENT, execution: { outcome: 'ok', target: INTENT.target }, at: T0, cfg: c
  });
  const eps = readEpisodes(root);
  const deltas = listDeltas(root);
  assert.equal(eps.length, 1);
  assert.equal(deltas.length, 1);
  assert.equal(deltas[0].episodeId, eps[0].id);
  assert.match(deltas[0].episodeId, /^ep-[0-9a-f]{8}$/);
  assert.equal(deltas[0].theme, 'draw');
  assert.equal(deltas[0].delta, 0.06);
});

// ---------- ⑦ 只追加不覆盖 ----------
test('T3⑦ appendEpisode 只追加，读回顺序保留', () => {
  assert.ok(mod);
  const root = tmp();
  const e1 = buildEpisode({ intent: INTENT, execution: { outcome: 'ok' }, at: T0 });
  const e2 = buildEpisode({ intent: { ...INTENT, reason: '再试一次' }, execution: { outcome: 'ok' }, at: T0 + 60000 });
  appendEpisode(root, e1);
  appendEpisode(root, e2);
  const eps = readEpisodes(root);
  assert.equal(eps.length, 2);
  assert.equal(eps[0].id, e1.id);
  assert.equal(eps[1].id, e2.id);
});

// ---------- ⑧ 校验器 ----------
test('T3⑧ validateEpisode 拒绝缺字段/坏 id/伪造 δ', () => {
  assert.ok(mod);
  const good = buildEpisode({ intent: INTENT, execution: { outcome: 'ok' }, at: T0 });
  assert.equal(validateEpisode(good).ok, true);
  assert.equal(validateEpisode({ ...good, id: 'bad-id' }).ok, false, '坏 id 拒绝');
  assert.equal(validateEpisode({ ...good, decision_reason: '' }).ok, false, '无决策原因拒绝');
  assert.equal(validateEpisode({ ...good, interest_delta: { draw: NaN } }).ok, false, '脏 δ 拒绝');
});

// ---------- ⑨ 只记录真实经历 ----------
test('T3⑨ 执行失败/拒绝 → 不产生 interest_delta（无经历留空）', () => {
  assert.ok(mod);
  const root = tmp();
  const c = { weightSource: () => ({ draw: 0.06 }) };
  recordInterestDelta(root, {
    intent: INTENT, execution: { outcome: 'failed', reason: '写盘失败' }, at: T0, cfg: c
  });
  const eps = readEpisodes(root);
  assert.equal(eps.length, 0, '失败经历不入账');
  assert.deepEqual(listDeltas(root), [], '无经历时 δ 为空，不编造');
});

// ---------- ⑩ 分层契约 ----------
test('T3⑩ 写经历账不改动 audit.jsonl（审计层不可隐匿、不受污染）', () => {
  assert.ok(mod);
  const root = tmp();
  const audit = path.join(root, 'state', 'autonomous', 'audit.jsonl');
  fs.writeFileSync(audit, '{"seq":1,"event":"EXECUTE"}\n', 'utf8');
  const before = fs.readFileSync(audit, 'utf8');
  recordInterestDelta(root, {
    intent: INTENT, execution: { outcome: 'ok', target: INTENT.target }, at: T0,
    cfg: { weightSource: () => ({ draw: 0.06 }) }
  });
  assert.equal(fs.readFileSync(audit, 'utf8'), before, 'audit.jsonl 字节不变');
  assert.ok(fs.existsSync(path.join(root, 'state', 'autonomous', 'episodic.jsonl')), '经历账独立落盘');
});

// ---------- ⑪⑫ MvpRunner 接线 ----------
const { MvpRunner } = await import('../src/autonomous/autonomous-exec-lib.js');
function runnerCfg(root, interestCfg = null) {
  const autonomous = {
    whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
    egress: { allow: false }
  };
  if (interestCfg) autonomous.interest = interestCfg;
  return { autonomous };
}

test('T3⑪ MvpRunner 默认不写经历账（总闸关，无 δ 编造）', () => {
  assert.ok(mod);
  const root = tmp();
  const runner = new MvpRunner({ root, cfg: runnerCfg(root) });
  runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  assert.deepEqual(readEpisodes(root), [], '默认关：无经历账');
});

test('T3⑫ MvpRunner 显式开 interest → EXECUTE 成功后落账，δ 关联 ep-id', () => {
  assert.ok(mod);
  const root = tmp();
  const cfg = runnerCfg(root, { enabled: true, weightSource: () => ({ draw: 0.06 }) });
  const runner = new MvpRunner({ root, cfg });
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  assert.equal(r.execution.outcome, 'ok', '执行成功');
  const eps = readEpisodes(root);
  assert.equal(eps.length, 1, '落一条经历');
  assert.equal(eps[0].decision_reason, r.decision.reason || eps[0].decision_reason);
  const deltas = listDeltas(root);
  assert.equal(deltas.length, 1);
  assert.equal(deltas[0].episodeId, eps[0].id, 'δ 关联真实 episode');
  assert.equal(r.audit.ok, true, '审计链仍完整');
});

// ---------- ⑬ 失败尝试的时间窗要有方向（审查 3da2423 收低，2026-12-25 修） ----------
// 背景：判定「最近试过」原用 Math.abs(at - t)，时间戳落在未来的记录也会命中。
// 基于 Date 的时间受系统时钟调整影响、并不单调（W3C High Resolution Time），差值可以为负。
test('T3⑬ 未来时间戳不占 cooldown，真正 1 分钟前的记录仍要压住', () => {
  assert.ok(mod);
  // ① 账上先有一条「3 小时后」的失败记录（时钟回拨/乱序写入）
  const d = tmp();
  const future = recordAttempt(d, { intent: INTENT, execution: { outcome: 'failed' }, at: T0 + 3 * 3600 * 1000, cfg: {} });
  assert.equal(future.recorded, true, '未来那条本身照记');
  // ② 在「现在」记同一动作：未来时间戳不该把它压掉
  const r = recordAttempt(d, { intent: INTENT, execution: { outcome: 'failed' }, at: T0, cfg: {} });
  assert.equal(r.recorded, true, '未来时间戳不该让本次尝试被判 cooldown 吞掉');

  // ③ 反向守：真正的「1 分钟前」记录必须仍然压住，别把限流改没了
  const d2 = tmp();
  recordAttempt(d2, { intent: INTENT, execution: { outcome: 'failed' }, at: T0, cfg: {} });
  const r2 = recordAttempt(d2, { intent: INTENT, execution: { outcome: 'failed' }, at: T0 + 60_000, cfg: {} });
  assert.equal(r2.recorded, false, '1 分钟前刚试过仍要限流');
  assert.equal(r2.reason, 'cooldown');
});
