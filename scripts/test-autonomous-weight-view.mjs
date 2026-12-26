// T4 权重变化解释卡判据（体验层只读投影）。
// 铁律：每张卡必须点回真实 ep-<hash8> 来源；无源不显示；体验层零写审计。
// TDD：先红（buildWeightCards 不存在 / 字段缺失），再实现，再反向验证。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendAudit, verifyAudit } from '../src/autonomous/autonomous-audit-lib.js';
import { appendEpisode, buildEpisode, listDeltas } from '../src/autonomous/autonomous-interest-lib.js';

const vmod = await import('../src/autonomous/autonomous-view-lib.js');
const { resolveViewConfig, buildView, writeView, buildWeightCards = () => [] } = vmod;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t4-'));
const j = (o) => JSON.stringify(o);

function makeEpisode(root, { at, action = 'write_playground', reason = '想试试写点东西', deltas = { curiosity: 0.12 } } = {}) {
  const ep = buildEpisode({
    intent: { action, target: '/home/user\\DSH-Playground\\note.md', reason },
    execution: { outcome: 'ok' }, at, weightSource: () => deltas
  });
  const added = appendEpisode(root, ep, {});
  assert.equal(added.ok, true, `episode 必须真实落账: ${added.reason}`);
  return ep;
}

test('T4① 配置有界：maxWeightCards 默认存在且放大配置被 clamp', () => {
  const d = resolveViewConfig({});
  assert.ok(Number.isInteger(d.maxWeightCards) && d.maxWeightCards >= 1 && d.maxWeightCards <= 60,
    `默认上限异常: ${d.maxWeightCards}`);
  const c = resolveViewConfig({ autonomous: { view: { maxWeightCards: 999999 } } });
  assert.ok(c.maxWeightCards <= 60, '配置不能放大到无界');
});

test('T4② 无经历不编造：空 episodic → 权重卡为空', () => {
  const root = tmp();
  assert.deepEqual(listDeltas(root, {}), []);
  assert.deepEqual(buildWeightCards(path.join(root, 'state'), {}), []);
});

test('T4③ 真实经历 → 卡片带 ep-id / theme / δ / 方向 / 来源动作 / 当时理由', () => {
  const root = tmp();
  const ep = makeEpisode(root, { at: 1796500000000, deltas: { curiosity: 0.12, order: -0.05 } });
  const cards = buildWeightCards(path.join(root, 'state'), {});
  assert.equal(cards.length, 2, `δ 数=${cards.length}`);
  const c = cards.find((x) => x.theme === 'curiosity');
  assert.equal(c.episodeId, ep.id, '点回源 episode id');
  assert.match(c.episodeId, /^ep-[0-9a-f]{8}$/);
  assert.equal(c.delta, 0.12);
  assert.equal(c.direction, 'up');
  assert.equal(cards.find((x) => x.theme === 'order').direction, 'down');
  assert.equal(c.action, 'write_playground');
  assert.equal(c.decision, '想试试写点东西');
  assert.ok(c.at && c.source === 'episodic');
});

test('T4④ 脏 δ 独立防线：坏 ep-id / 非数字 / NaN / 零 / 超范围 / 空主题全过滤', () => {
  const dirty = [
    { episodeId: 'not-an-id', theme: 'x', delta: 0.1, reason: 'r' },
    { episodeId: 'ep-12345678', theme: '', delta: 0.1, reason: 'r' },
    { episodeId: 'ep-12345678', theme: 'x', delta: '0.1', reason: 'r' },
    { episodeId: 'ep-12345678', theme: 'x', delta: NaN, reason: 'r' },
    { episodeId: 'ep-12345678', theme: 'x', delta: 0, reason: 'r' },
    { episodeId: 'ep-12345678', theme: 'x', delta: 0.9, reason: 'r' },
    { episodeId: 'ep-12345678', theme: 'x', delta: -2, reason: 'r' },
    null
  ];
  assert.deepEqual(buildWeightCards(tmp(), {}, dirty), [], '脏数据一张都不显示');
});

test('T4⑤ 理由按有界长度截断，不把整段长文塞进卡片', () => {
  const root = tmp();
  const long = '很长'.repeat(300);
  makeEpisode(root, { at: 1796500000001, reason: long });
  const cards = buildWeightCards(path.join(root, 'state'), { autonomous: { view: { maxReasonChars: 40 } } });
  assert.equal(cards.length, 1);
  assert.ok(cards[0].decision.length <= 40, `长度=${cards[0].decision.length}`);
  assert.ok(cards[0].decision.endsWith('…'));
});

test('T4⑥ 卡片数有界，按时间倒序', () => {
  const root = tmp();
  for (let i = 0; i < 5; i++) makeEpisode(root, { at: 1796500000000 + i * 1000, action: `act-${i}` });
  const all = buildWeightCards(path.join(root, 'state'), {}, null);
  assert.equal(all.length, 5);
  const bounded = buildWeightCards(path.join(root, 'state'), { autonomous: { view: { maxWeightCards: 2 } } }, null);
  assert.equal(bounded.length, 2, '上限生效');
  assert.ok((Date.parse(bounded[0].at) || 0) >= (Date.parse(bounded[1].at) || 0), '倒序');
});

test('T4⑦ buildView 含 weights，writeView 独立写 view/weights.json + manifest 留痕', () => {
  const root = tmp();
  const state = path.join(root, 'state');
  makeEpisode(root, { at: 1796500000000 });
  appendAudit(state, { module: 'intent', event: 'DECIDE', detail: { reason: 'x' } }, { at: 1000 });
  const v = buildView(state, {});
  assert.ok(Array.isArray(v.weights) && v.weights.length === 1, '视图含权重卡');
  const paths = writeView(state, v, {});
  assert.ok(paths.weights && paths.weights.includes('view') && !paths.weights.includes('audit.jsonl'));
  const written = JSON.parse(fs.readFileSync(paths.weights, 'utf8'));
  assert.equal(written.count, 1);
  assert.equal(written.items[0].episodeId, v.weights[0].episodeId);
  const manifest = JSON.parse(fs.readFileSync(paths.manifest, 'utf8'));
  assert.ok(manifest.files.includes('weights'), 'manifest 登记 weights');
  assert.equal(manifest.source, 'read-only-projection');
});

test('T4⑧ 投影前后 audit 字节 / verifyAudit 结果不变（零写审计）', () => {
  const root = tmp();
  const state = path.join(root, 'state');
  makeEpisode(root, { at: 1796500000000 });
  appendAudit(state, { module: 'intent', event: 'DECIDE', detail: { reason: 'x' } }, { at: 1000 });
  const before = verifyAudit(state, { hmacKey: null });
  const bytes = fs.readFileSync(path.join(state, 'audit.jsonl'), 'utf8');
  writeView(state, buildView(state, {}), {});
  assert.deepEqual(verifyAudit(state, { hmacKey: null }), before, '校验结果不变');
  assert.equal(fs.readFileSync(path.join(state, 'audit.jsonl'), 'utf8'), bytes, '审计字节不变');
});

test('T4⑨ 投影库源码无写审计接口', () => {
  const src = fs.readFileSync(new URL('../src/autonomous/autonomous-view-lib.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /appendAudit\s*\(/, '无 appendAudit 调用');
  assert.doesNotMatch(src, /auditFilePath\s*\(/, '无审计路径写调用');
  assert.doesNotMatch(src, /writeFileSync\([^)]*audit\.jsonl/, '无直写 audit.jsonl');
});

test('T4⑩ 与 T3 listDeltas 同源：每条卡都能点回真实 episode', () => {
  const root = tmp();
  const ep = makeEpisode(root, { at: 1796500000000, deltas: { curiosity: 0.2 } });
  const deltas = listDeltas(root, {});
  const cards = buildWeightCards(path.join(root, 'state'), {});
  assert.equal(deltas.length, cards.length);
  assert.deepEqual(cards.map((c) => c.episodeId), deltas.map((d) => d.episodeId));
  assert.equal(cards[0].episodeId, ep.id);
});

test('T4⑪ 只读接口已带 weights 字段', () => {
  // 2026-12-14 第50刀：自主只读观测七端点已从 bridge.js 搬到 console-routes-autonomous.js，
  // 断言跟着搬——否则测的是「文件里还有没有这段字」，不是「接口还在不在」。
  const src = fs.readFileSync(new URL('../src/console-routes/console-routes-autonomous.js', import.meta.url), 'utf8');
  const i = src.indexOf('/api/autonomous/view');
  assert.ok(i >= 0, '接口存在');
  const block = src.slice(i, i + 1200);
  assert.match(block, /weights:\s*view\.weights/, 'API 返回权重卡');
  assert.match(block, /weights:\s*view\.weights\.length|weights:\s*\d/, 'API 返回计数');
});

test('T4⑫ 控制台权重卡区块 + 点回源按钮已就位', () => {
  const src = fs.readFileSync(new URL('../public/console.html', import.meta.url), 'utf8');
  assert.match(src, /id="autoViewWeights"/, '权重卡容器');
  assert.match(src, /data-weight-episode/, '每条 δ 可点回源');
  assert.match(src, /权重变化/, '区块标题');
  assert.match(src, /renderWeightCards/, '渲染函数已接线');
});
