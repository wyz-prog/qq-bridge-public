// 2026-12-25：失败/被拒的尝试也进经历账（recordAttempt）
// 判据：① 只接 failed/denied，ok 明确拒绝；② 写进去的 δ 恒为空，兴趣权重不受影响；
// ③ 同一动作 6 小时内只记一条（防撞墙刷屏）；④ 只追加、幂等、不碰 audit.jsonl。
// 全部在临时夹具跑，不碰真实 state/autonomous。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mod = await import('../src/autonomous/autonomous-interest-lib.js').catch(() => null);
const { recordAttempt, readEpisodes, aggregateWeights } = mod ?? {};

const T0 = Date.parse('2026-12-25T10:00:00+08:00');
const H = 3600 * 1000;

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-attempt-'));
  fs.mkdirSync(path.join(d, 'state', 'autonomous'), { recursive: true });
  return d;
}
const cfg = (root) => ({ autonomous: { interest: { enabled: true, episodicFile: path.join(root, 'state', 'autonomous', 'episodic.jsonl') } } });
const INTENT = { action: 'draw', target: 'paint.png', reason: '想画一只锅巴', tier: 'T2' };

test('recordAttempt 存在且是函数', () => {
  assert.equal(typeof recordAttempt, 'function');
});

test('failed 首次入账，interest_delta 恒为空对象', () => {
  const root = tmp();
  const r = recordAttempt(root, { intent: INTENT, execution: { outcome: 'failed', reason: '生图服务没开' }, at: T0, cfg: cfg(root) });
  assert.equal(r.recorded, true);
  assert.deepEqual(r.episode.interest_delta, {});
  assert.equal(r.episode.outcome, 'failed');
  assert.equal(r.episode.decision_reason, '想画一只锅巴');
  const eps = readEpisodes(root, cfg(root));
  assert.equal(eps.length, 1);
});

test('denied 也入账（另一动作）', () => {
  const root = tmp();
  const r = recordAttempt(root, {
    intent: { action: 'sing', reason: '想唱一首' },
    execution: { outcome: 'denied', reason: '没权限' }, at: T0, cfg: cfg(root)
  });
  assert.equal(r.recorded, true);
  assert.equal(r.episode.outcome, 'denied');
});

test('同一动作 6 小时内只记一条（cooldown）', () => {
  const root = tmp();
  const c = cfg(root);
  assert.equal(recordAttempt(root, { intent: INTENT, execution: { outcome: 'failed' }, at: T0, cfg: c }).recorded, true);
  const r2 = recordAttempt(root, { intent: INTENT, execution: { outcome: 'failed' }, at: T0 + H, cfg: c });
  assert.equal(r2.recorded, false);
  assert.equal(r2.reason, 'cooldown');
  // 超过 6 小时可以再记
  assert.equal(recordAttempt(root, { intent: INTENT, execution: { outcome: 'failed' }, at: T0 + 7 * H, cfg: c }).recorded, true);
  assert.equal(readEpisodes(root, c).length, 2);
});

test('outcome=ok 不进这一路（not-an-attempt），避免和成功经历重复记账', () => {
  const root = tmp();
  const r = recordAttempt(root, { intent: INTENT, execution: { outcome: 'ok' }, at: T0, cfg: cfg(root) });
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'not-an-attempt');
  assert.equal(readEpisodes(root, cfg(root)).length, 0);
});

test('写失败账不会污染兴趣权重（aggregateWeights 仍为空）', () => {
  const root = tmp();
  const c = cfg(root);
  recordAttempt(root, { intent: INTENT, execution: { outcome: 'failed' }, at: T0, cfg: c });
  assert.deepEqual(aggregateWeights(root, c), {});
});

test('只追加：不碰 audit.jsonl，且坏数据不入账', () => {
  const root = tmp();
  const c = cfg(root);
  const audit = path.join(root, 'state', 'audit.jsonl');
  fs.writeFileSync(audit, '{"keep":1}\n', 'utf8');
  recordAttempt(root, { intent: INTENT, execution: { outcome: 'failed' }, at: T0, cfg: c });
  assert.equal(fs.readFileSync(audit, 'utf8'), '{"keep":1}\n');
  // 没有决策原因的尝试被 validateEpisode 拒掉
  const bad = recordAttempt(root, { intent: { action: 'draw' }, execution: { outcome: 'failed' }, at: T0 + 8 * H, cfg: c });
  assert.equal(bad.recorded, false);
});