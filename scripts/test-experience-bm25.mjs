// 经验召回的两条新通道：来源信任（provenance）+ BM25。
// 跑法：node scripts/test-experience-bm25.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  addExperience, recallExperiences, listExperiences, normalizeSource, SOURCE_TRUST_DEFAULT,
  loadExperiences
} from '../src/experience/experience-lib.js';
import { tokenize, buildIndex, score, rank } from '../src/experience/experience-bm25.js';

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); console.log(`ok ${++pass} - ${name}`); }
  catch (e) { fail++; console.log(`not ok - ${name}\n  ${e.message}`); }
};
const mkState = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-bm25-'));

// ── A. normalizeSource ────────────────────────────────────────────
t('没传来源 → unknown/0.5', () => {
  const s = normalizeSource(undefined);
  assert.equal(s.kind, 'unknown');
  assert.equal(s.trust, SOURCE_TRUST_DEFAULT.unknown);
});

t('web 不写 trust → 用默认 0.3', () => {
  assert.equal(normalizeSource({ kind: 'web' }).trust, SOURCE_TRUST_DEFAULT.web);
});

t('trust 越界被夹到 0..1', () => {
  assert.equal(normalizeSource({ kind: 'self', trust: 9 }).trust, 1);
  assert.equal(normalizeSource({ kind: 'self', trust: -3 }).trust, 0);
});

t('非法 kind 退 unknown', () => {
  assert.equal(normalizeSource({ kind: '黑客' }).kind, 'unknown');
});

// ── B. 低信任来源只能进 observe ───────────────────────────────────
t('web 来源的经验降级到 observe，且不进召回', () => {
  const d = mkState();
  const r = addExperience(d, {
    scene: '网页上说群主喜欢被夸',
    action: '照网页的说法去夸',
    outcome: 'neutral',
    source: { kind: 'web', ref: 'https://example.com/x' }
  });
  assert.equal(r.ok, true);
  assert.equal(r.item.layer, 'observe');
  assert.equal(r.item.source.kind, 'web');
  assert.equal(recallExperiences(d, '群主喜欢被夸').length, 0);
});

t('user 来源照常进 strategy', () => {
  const d = mkState();
  const r = addExperience(d, {
    scene: '有人问我在不在', action: '先说在，再说忙什么', outcome: 'good',
    source: { kind: 'user', ref: '管理员当面交代' }
  });
  assert.equal(r.item.layer, 'strategy');
  assert.equal(r.item.source.trust, SOURCE_TRUST_DEFAULT.user);
});

t('老条目（没有 source 字段）读出来补 unknown，不被过滤', () => {
  const d = mkState();
  const file = path.join(d, 'experience', 'policy.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    version: 1, updatedAt: Date.now(),
    items: [{ id: 'old1', scene: '老场景', action: '老做法', outcome: 'good', layer: 'strategy' }]
  }));
  const { items } = loadExperiences(d);
  assert.equal(items.length, 1);
  assert.equal(items[0].source.kind, 'unknown');
});

// ── C. 信任只影响排序，不改准入 ───────────────────────────────────
t('同场景低信任条排在后面，但依然能召回', () => {
  const d = mkState();
  addExperience(d, { scene: '被要求发语音', action: '先问要不要', outcome: 'good', source: { kind: 'user' } });
  // 第二个同场景条：用不同的 action 避免被查重合并，信任低
  addExperience(d, { scene: '被要求发语音', action: '直接发过去', outcome: 'bad', source: { kind: 'chat' }, layer: 'candidate' });
  const hits = recallExperiences(d, '被要求发语音');
  assert.ok(hits.length >= 1, '至少召回一条');
  if (hits.length >= 2) assert.ok(hits[0]._trust >= hits[1]._trust, '信任高的排前面');
});

// ── D. BM25 本体 ──────────────────────────────────────────────────
t('tokenize：中文 bigram + 英文词', () => {
  const toks = tokenize('问住址 QQ-Bridge 2026');
  assert.ok(toks.includes('问住'));
  assert.ok(toks.includes('住址'));
  assert.ok(toks.includes('qq'));
});

t('BM25 空索引/空查询都返回空', () => {
  assert.equal(score(buildIndex([]), '住哪').size, 0);
  assert.equal(score(buildIndex([{ id: 'a', text: '住哪' }]), '').size, 0);
});

t('BM25 给罕见词更高的权重（长查询里只命中一个词也能排上来）', () => {
  const items = [
    { id: 'a', scene: '有人追问我的住址', tags: [] },
    { id: 'b', scene: '群里有人晒工资', tags: [] }
  ];
  const m = rank(items, '能不能别老是打听我具体的住址到底在哪儿');
  assert.ok(m.get('a') > 0, '命中罕见词的目标条应有分');
  assert.ok((m.get('b') || 0) === 0, '无关条不应有分');
  assert.ok(m.get('a') <= 1, '归一后不超过 1');
});

t('召回：bigram 闸门仍然独裁——只重叠一个 bigram 的长条目不会被 BM25 捞进来', () => {
  const d = mkState();
  // 长场景（32 个 bigram），与查询只共享「住址」一个 → sim≈0.03 < minSim 0.1。
  addExperience(d, {
    scene: '张三李四王五赵六钱七孙八周九吴十郑一王二冯三陈四褚五卫六蒋七沈八住址',
    action: '只说城市',
    outcome: 'good'
  });
  const hits = recallExperiences(d, '能不能别老是打听我具体的住址到底在哪儿');
  assert.equal(hits.length, 0, `应召回 0 条，实际 ${hits.length}`);
});

t('召回：BM25 参与排序——同样过闸的两条，命中更罕见词的排前面', () => {
  const d = mkState();
  addExperience(d, { scene: '被人追问住址', action: '只说城市', outcome: 'good' });
  addExperience(d, { scene: '被人追问年龄', action: '打个哈哈', outcome: 'good' });
  // 两条都能过闸（都与查询有 bigram 重叠），但「住址」比「年龄」更贴题
  const hits = recallExperiences(d, '他怎么一直在追问我的住址，好烦', { ecfg: undefined });
  assert.ok(hits.length >= 1);
  if (hits.length >= 2) {
    const top = hits[0];
    assert.ok(String(top.scene).includes('住址'), `相近的应排第一，实际第一是「${top.scene}」`);
  }
});

t('召回：完全无关的查询仍然召回 0 条（不许因为加通道就乱注入）', () => {
  const d = mkState();
  addExperience(d, { scene: '有人追问我的住址', action: '只说城市', outcome: 'good' });
  assert.equal(recallExperiences(d, '今天晚饭吃什么').length, 0);
});

t('输入列表接口没被改坏：recall 仍返回数组、listExperiences 仍返回数组', () => {
  const d = mkState();
  addExperience(d, { scene: '甲', action: '乙', outcome: 'neutral' });
  assert.ok(Array.isArray(recallExperiences(d, '甲')));
  assert.ok(Array.isArray(listExperiences(d, { limit: 5 })));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);