// M8 生产链路判据：真正跑的 A2Runner（不是测试用 MvpRunner）必须在 EXECUTE 成功后落经历账。
// 分层契约：经历账 episodic.jsonl 独立于 audit.jsonl，写经历不得破坏审计链。
// 全部在临时夹具跑，不碰真实 state。
// TDD 先红：当前 A2Runner 未接 recordInterestDelta，M8②④ 必红。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { A2Runner } = await import('../src/autonomous/autonomous-a2-exec-lib.js').catch(() => ({}));
const { readEpisodes, listDeltas, pickTheme } = await import('../src/autonomous/autonomous-interest-lib.js').catch(() => ({}));
const { executeAction } = await import('../src/autonomous/autonomous-exec-lib.js').catch(() => ({}));
const { resolvePolicyConfig } = await import('../src/autonomous/autonomous-policy-lib.js').catch(() => ({}));

const T0 = Date.parse('2026-12-05T14:00:00+08:00');
const AWAY = { state: 'AWAY', idleMs: 30 * 60000 };

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-interest-'));
  fs.mkdirSync(path.join(d, 'playground'), { recursive: true });
  fs.mkdirSync(path.join(d, 'state'), { recursive: true });
  fs.mkdirSync(path.join(d, 'state', 'autonomous'), { recursive: true });
  return d;
}
function cfg(root, interest = null) {
  const autonomous = {
    enabled: true,
    sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
    whitelist: { roots: [path.join(root, 'playground')], apps: [] },
    egress: { send_message: false, upload: false, delete_file: false },
    beat: { idleMs: 600000, minGapMs: 900000 }
  };
  if (interest) autonomous.interest = interest;
  // 真实 config 无 projectRoot；若设成 root，isSensitiveRoot 会把其下 playground 滤掉导致 denied。
  return { autonomous };
}

// ---------- ① 默认关：无经历账，不编造 ----------
test('M8① A2Runner 默认不写经历账（interest 关）', () => {
  assert.ok(A2Runner, 'A2Runner 必须存在');
  const root = tmp();
  const runner = new A2Runner({ root, cfg: cfg(root) });
  runner.runOnce({ presence: AWAY, at: T0 });
  assert.equal(runner.a2.enabled, true, '自主总闸开');
  assert.deepEqual(readEpisodes(root), [], '默认 interest 关：无经历账');
});

// ---------- ② 开 interest：EXECUTE 成功后落真实经历，δ 关联 ep-id ----------
test('M8② A2Runner 开 interest → EXECUTE 成功后落账，δ 关联真实 episode', () => {
  assert.ok(A2Runner);
  const root = tmp();
  const c = cfg(root, { enabled: true, weightSource: () => ({ draw: 0.06 }) });
  const runner = new A2Runner({ root, cfg: c });
  const out = runner.runOnce({ presence: AWAY, at: T0 });
  assert.equal(out.execution.outcome, 'ok', '执行成功');
  const eps = readEpisodes(root);
  assert.equal(eps.length, 1, 'A2Runner 必须落一条经历');
  assert.equal(eps[0].outcome, 'ok');
  assert.equal(eps[0].decision_reason, out.decision.reason, '原因来自真实决策，不现场编造');
  const deltas = listDeltas(root);
  assert.equal(deltas.length, 1, '有源时落一条 δ');
  assert.equal(deltas[0].episodeId, eps[0].id, 'δ 关联 ep-id，可点回源');
  assert.equal(deltas[0].delta, 0.06);
});

// ---------- ③ 在场语义（2026-12-06 修正）：安静动作在场也落账 ----------
test('M8③ 在场安静动作成功落账；只有真实成功执行才入账', () => {
  assert.ok(A2Runner);
  const root = tmp();
  const c = cfg(root, { enabled: true, weightSource: () => ({ draw: 0.06 }) });
  const runner = new A2Runner({ root, cfg: c });
  const out = runner.runOnce({ presence: { state: 'PRESENT', idleMs: 0 }, at: T0 });
  // 在场也能写笔记（不抢窗口鼠标），tier=light，成功执行 → 落账。
  assert.equal(out.execution.outcome, 'ok', '在场安静动作可执行');
  assert.equal(out.decision.tier, 'light', '在场是轻档');
  assert.equal(out.decision.intrusiveAllowed, false, '在场不许可侵入动作');
  assert.equal(readEpisodes(root).length, 1, '在场真实成功执行也落账');
});

test('M8③b 在场侵入动作被策略层挡下 → 无执行、无经历', () => {
  assert.ok(A2Runner);
  const root = tmp();
  const c = cfg(root, { enabled: true, weightSource: () => ({ draw: 0.06 }) });
  const c2 = JSON.parse(JSON.stringify(c));
  c2.autonomous.allowedActions = ['screenshot'];
  const runner = new A2Runner({ root, cfg: c2 });
  // 生产 buildA2Intent 固定写 write_playground；这里直接调 executeAction 注入侵入 intent 验闸门。
  const out = executeAction({
    intent: { action: 'open_app', app: 'notepad.exe', target: path.join(root, 'playground', 'x.md') },
    cfg: resolvePolicyConfig(c2),
    stateDir: path.join(root, 'state'),
    kill: runner.kill,
    at: T0,
    presence: { state: 'PRESENT', idleMs: 0 }
  });
  assert.equal(out.outcome, 'denied', '在场侵入动作被拒');
  assert.match(out.reason, /在场不可执行侵入动作/);
});

// ---------- ④ 分层契约：经历账不破坏审计链 ----------
test('M8④ A2Runner 落经历后 audit.jsonl 仍完整（分层契约）', () => {
  assert.ok(A2Runner);
  const root = tmp();
  const c = cfg(root, { enabled: true, weightSource: () => ({ draw: 0.06 }) });
  const runner = new A2Runner({ root, cfg: c });
  const out = runner.runOnce({ presence: AWAY, at: T0 });
  assert.equal(out.audit.ok, true, '审计链 verifyAudit ok');
  assert.ok(fs.existsSync(path.join(root, 'state', 'autonomous', 'episodic.jsonl')), '经历账独立落盘');
  assert.ok(fs.existsSync(path.join(root, 'state', 'audit.jsonl')), '审计照常落盘');
});

// ---------- ⑤ 真实主题挑选：内容可见且可追溯，不编造 ----------
test('M8⑤ pickTheme 从真实 interest-seeds.json 的 hits 排序挑主题', () => {
  assert.ok(typeof pickTheme === 'function', 'pickTheme 必须导出');
  const root = tmp();
  const seedFile = path.join(root, 'state', 'interest-seeds.json');
  fs.writeFileSync(seedFile, JSON.stringify({
    _ranking: [
      { seed: '锅局记账', hits: 48 },
      { seed: '鲸鱼娘身份', hits: 24 },
      { seed: '抖音听声音', hits: 18 }
    ]
  }), 'utf8');
  const c = { autonomous: { interest: { seedsFile: seedFile } } };
  const t1 = pickTheme(root, c);
  assert.equal(t1.text, '锅局记账', '按真实 hits 最高挑');
  assert.equal(t1.hits, 48);
  assert.ok(t1.source.includes('interest-seeds.json'), '来源可追溯');
});

// ---------- ⑥ 无种子源时留空，不编造主题 ----------
test('M8⑥ 无 interest-seeds.json → pickTheme 返回 null，不编造', () => {
  assert.ok(typeof pickTheme === 'function');
  const root = tmp();
  assert.equal(pickTheme(root, {}), null, '无源留空');
});

// ---------- ⑦ 内容可见：笔记写入真实主题，非纯时间戳模板 ----------
test('M8⑦ A2Runner 开 interest+种子源 → 笔记 content 含真实主题', () => {
  assert.ok(A2Runner);
  const root = tmp();
  const seedFile = path.join(root, 'state', 'interest-seeds.json');
  fs.writeFileSync(seedFile, JSON.stringify({
    _ranking: [{ seed: '锅局记账', hits: 48 }, { seed: '鲸鱼娘身份', hits: 24 }]
  }), 'utf8');
  const c = cfg(root, {
    enabled: true,
    seedsFile: seedFile,
    weightSource: () => ({ draw: 0.06 })
  });
  const runner = new A2Runner({ root, cfg: c });
  const out = runner.runOnce({ presence: AWAY, at: T0 });
  assert.equal(out.execution.outcome, 'ok');
  const body = fs.readFileSync(out.execution.target, 'utf8');
  assert.match(body, /锅局记账/, '笔记正文含真实兴趣主题，不再只是时间戳');
  assert.match(body, /48/, 'hits 真实数字可追溯');
});

// ---------- ⑧ C5：摸过的真实主题写进 self.md 第二段（24h 节流） ----------
test('M8⑧ A2Runner 摸过 playground 后写进 self.md 第二段，且 24h 内不重复写', () => {
  assert.ok(A2Runner);
  const root = tmp();
  const seedFile = path.join(root, 'state', 'interest-seeds.json');
  fs.writeFileSync(seedFile, JSON.stringify({
    _ranking: [{ seed: '锅局记账', hits: 48 }, { seed: '鲸鱼娘身份', hits: 24 }]
  }), 'utf8');
  const c = cfg(root, { enabled: true, seedsFile: seedFile, weightSource: () => ({ draw: 0.06 }) });
  const runner = new A2Runner({ root, cfg: c });
  const out = runner.runOnce({ presence: AWAY, at: T0 });
  assert.equal(out.execution.outcome, 'ok');
  assert.equal(out.execution.selfInterest.ok, true, 'C5 写入成功');
  const md = fs.readFileSync(path.join(root, 'state', 'self', 'self.md'), 'utf8');
  assert.match(md, /二、喜欢和不喜欢/);
  assert.match(md, /最近在琢磨锅局记账/, '第二段含真实主题');
  const second = runner.runOnce({ presence: AWAY, at: T0 + 3600_000 });
  assert.equal(second.execution.outcome, 'ok');
  assert.equal(second.execution.selfInterest.reason, 'throttled', '24h 内不重复写');
});

// ---------- ⑨ 没有兴趣源：不写 self.md，不编造主题 ----------
test('M8⑨ 没有兴趣源时不写 self.md，不编造主题', () => {
  const root = tmp();
  const c = cfg(root, { enabled: true, weightSource: () => ({ draw: 0.06 }) });
  const runner = new A2Runner({ root, cfg: c });
  const out = runner.runOnce({ presence: AWAY, at: T0 });
  assert.equal(out.execution.outcome, 'ok');
  assert.equal(out.execution.selfInterest.reason, 'not-a-touch');
  assert.equal(fs.existsSync(path.join(root, 'state', 'self', 'self.md')), false, '无主题不落 self.md');
});
