// 记忆修正层判据（2026-12-05）——agentdream 的 consolidate/verify/staged/accept 思路。
// TDD 红先写：修正旧记忆必须可裁决、可回滚、旧值留痕。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseConsolidateReply, validateOperations, stageConsolidation,
  acceptStaged, restoreStaged, discardStaged, listStaged,
  applyOperation, buildConsolidatedBlock, filterLifeEpisodes
} from '../src/memory/memory-consolidate-lib.js';

const AT = 1764936000000; // 固定时间，避免测试飘

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'mc-')); }
function putStore(dir, insights) {
  const f = path.join(dir, 'sleep', 'learned-context.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ updatedAt: new Date(AT).toISOString(), insights }, null, 2));
  return f;
}
function getStore(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'sleep', 'learned-context.json'), 'utf8'));
}
const OLD = [
  { id: 'old-1', text: '别用那个锅巴做法，太脆了。', kind: 'habit', confidence: 0.9,
    evidence: '别用那个锅巴做法，太脆了。', at: new Date(AT - 86400000).toISOString() },
  { id: 'old-2', text: '他送东西我就收着。', kind: 'relation', confidence: 0.8,
    evidence: '他送东西我就收着。', at: new Date(AT - 86400000).toISOString() }
];

test('parseConsolidateReply 解析 add/merge/replace/reverse 四类操作', () => {
  const reply = JSON.stringify({ operations: [
    { op: 'add', text: '睡前贫嘴比讲道理合他意', kind: 'habit', confidence: 0.8, evidence: '睡前贫嘴' },
    { op: 'merge', targetId: 'old-1', text: '锅巴要脆但不能太脆', kind: 'habit', confidence: 0.85, evidence: '锅巴要脆' },
    { op: 'replace', targetId: 'old-2', text: '他送东西我先问一句再收', kind: 'relation', confidence: 0.9, evidence: '先问一句再收' },
    { op: 'reverse', targetId: 'old-1', text: '现在我又开始用那个锅巴做法了', kind: 'habit', confidence: 0.9, evidence: '又开始用那个锅巴做法了' }
  ] });
  const ops = parseConsolidateReply(reply);
  assert.equal(ops.length, 4);
  assert.deepEqual(ops.map(o => o.op), ['add', 'merge', 'replace', 'reverse']);
});

test('validateOperations 过滤证据不落地的幻觉操作', () => {
  const ops = [
    { op: 'add', text: '睡前贫嘴比讲道理合他意', kind: 'habit', confidence: 0.8, evidence: '睡前贫嘴' },
    { op: 'replace', targetId: 'old-2', text: '编造的洞察', kind: 'relation', confidence: 0.9, evidence: '凭空捏造的证据句子' }
  ];
  const input = '素材：睡前贫嘴比讲道理更合他的意。他送东西我就收着。';
  const { kept, dropped } = validateOperations(ops, input, { minConfidence: 0.65 });
  assert.equal(kept.length, 1);
  assert.equal(dropped.length, 1, '证据不在素材里的 replace 必须被拦下');
});

test('validateOperations 目标 id 不存在时丢弃，防止改错旧值', () => {
  const ops = [{ op: 'replace', targetId: 'not-exist', text: '他送东西我先问一句再收', kind: 'habit', confidence: 0.9, evidence: '他送东西我就收着' }];
  const { kept, dropped } = validateOperations(ops, '他送东西我就收着。', { minConfidence: 0.65 }, OLD);
  assert.equal(kept.length, 0);
  assert.equal(dropped[0].reason, 'target-missing');
});

test('stageConsolidation 只写 staged 报告，不碰主账本', () => {
  const dir = tmpDir(); putStore(dir, OLD);
  const before = fs.readFileSync(path.join(dir, 'sleep', 'learned-context.json'), 'utf8');
  const ops = [{ op: 'add', text: '睡前贫嘴比讲道理合他意', kind: 'habit', confidence: 0.8, evidence: '睡前贫嘴' }];
  const st = stageConsolidation(dir, ops, { key: 'private:1', at: AT });
  assert.ok(st.id);
  assert.equal(fs.readFileSync(path.join(dir, 'sleep', 'learned-context.json'), 'utf8'), before, 'staged 阶段主账本一字未动');
  assert.equal(listStaged(dir).length, 1);
});

test('acceptStaged 应用操作后主账本更新', () => {
  const dir = tmpDir(); putStore(dir, OLD);
  const st = stageConsolidation(dir, [
    { op: 'replace', targetId: 'old-2', text: '他送东西我先问一句再收', kind: 'relation', confidence: 0.9, evidence: '先问一句再收' }
  ], { key: 'private:1', at: AT });
  const res = acceptStaged(dir, st.id, { at: AT });
  assert.equal(res.applied, 1);
  const store = getStore(dir);
  assert.ok(store.insights.some(i => i.text.includes('先问一句')));
});

test('replace 旧值进 history 留痕，不直接丢弃', () => {
  const dir = tmpDir(); putStore(dir, OLD);
  const st = stageConsolidation(dir, [
    { op: 'replace', targetId: 'old-2', text: '他送东西我先问一句再收', kind: 'relation', confidence: 0.9, evidence: '先问一句再收' }
  ], { key: 'private:1', at: AT });
  acceptStaged(dir, st.id, { at: AT });
  const store = getStore(dir);
  const changed = store.insights.find(i => i.text.includes('先问一句'));
  assert.ok(changed.history, '被替换的洞察必须带 history');
  assert.ok(changed.history.some(h => h.text.includes('收着')), '旧值文字必须在 history 里');
});

test('acceptStaged 按 types 与 min-confidence 过滤，账本守恒', () => {
  const dir = tmpDir(); putStore(dir, OLD);
  const st = stageConsolidation(dir, [
    { op: 'add', text: '低置信度洞察', kind: 'habit', confidence: 0.5, evidence: '他送东西我就收着' },
    { op: 'add', text: '高置信度洞察', kind: 'habit', confidence: 0.9, evidence: '他送东西我就收着' },
    { op: 'reverse', targetId: 'old-1', text: '立场反转', kind: 'habit', confidence: 0.9, evidence: '锅巴做法' }
  ], { key: 'private:1', at: AT });
  const res = acceptStaged(dir, st.id, { types: ['add'], minConfidence: 0.65, at: AT });
  assert.equal(res.applied, 1, '低置信度和 reverse 都被过滤');
  const store = getStore(dir);
  assert.ok(store.insights.some(i => i.text === '高置信度洞察'));
  assert.ok(!store.insights.some(i => i.text === '立场反转'));
  assert.equal(store.events.length, res.applied, 'events 数必须等于实际应用数（账本守恒）');
});

test('restoreStaged 撤销应用，回到 staged 前的快照', () => {
  const dir = tmpDir(); putStore(dir, OLD);
  const before = fs.readFileSync(path.join(dir, 'sleep', 'learned-context.json'), 'utf8');
  const st = stageConsolidation(dir, [
    { op: 'add', text: '睡前贫嘴比讲道理合他意', kind: 'habit', confidence: 0.8, evidence: '睡前贫嘴' }
  ], { key: 'private:1', at: AT });
  acceptStaged(dir, st.id, { at: AT });
  restoreStaged(dir, st.id);
  assert.equal(fs.readFileSync(path.join(dir, 'sleep', 'learned-context.json'), 'utf8'), before, 'restore 必须逐字回到快照');
});

test('discardStaged 只删 staged，不动主账本', () => {
  const dir = tmpDir(); putStore(dir, OLD);
  const before = fs.readFileSync(path.join(dir, 'sleep', 'learned-context.json'), 'utf8');
  const st = stageConsolidation(dir, [
    { op: 'add', text: '睡前贫嘴比讲道理合他意', kind: 'habit', confidence: 0.8, evidence: '睡前贫嘴' }
  ], { key: 'private:1', at: AT });
  discardStaged(dir, st.id);
  assert.equal(listStaged(dir).length, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'sleep', 'learned-context.json'), 'utf8'), before);
});

test('applyOperation 的 merge 合并到目标，不新增一条', () => {
  const dir = tmpDir(); putStore(dir, OLD);
  const res = applyOperation(getStore(dir), { op: 'merge', targetId: 'old-2', text: '他送东西我先问一句再收', kind: 'relation', confidence: 0.9, evidence: '先问' }, AT);
  assert.equal(res.insights.length, OLD.length, 'merge 不增加条数');
  assert.ok(res.insights.find(i => i.text.includes('先问一句')));
});

test('buildConsolidatedBlock 只给结论，历史留痕不进 prompt', () => {
  const dir = tmpDir(); putStore(dir, [{
    text: '他送东西我先问一句再收', kind: 'relation', confidence: 0.9, evidence: '先问一句', at: new Date(AT).toISOString(),
    history: [{ text: '他送东西我就收着', at: 'old' }]
  }]);
  const b = buildConsolidatedBlock(dir);
  assert.ok(b.includes('先问一句'));
  assert.ok(!b.includes('收着'), 'history 旧值不能进 prompt');
});

test('t- 前缀 targetId 不被二次哈希，能命中账本洞察', () => {
  const dir = tmpDir();
  const insight = { id: 't-abc123def456', text: '他送东西我就收着。', kind: 'relation', confidence: 0.8, evidence: '他送东西我就收着。', at: new Date(AT).toISOString() };
  putStore(dir, [insight]);
  const st = stageConsolidation(dir, [
    { op: 'replace', targetId: 't-abc123def456', text: '他送东西我先问一句再收', kind: 'relation', confidence: 0.9, evidence: '先问一句再收' }
  ], { key: 'private:1', at: AT });
  const res = acceptStaged(dir, st.id, { at: AT });
  assert.equal(res.applied, 1, 't- 前缀 id 应直接命中，不能二次哈希');
  assert.ok(getStore(dir).insights[0].text.includes('先问一句'));
});

test('evidence 与结论无重叠时按 evidence-off-target 丢弃', () => {
  const ops = [
    { op: 'replace', targetId: 'old-2', text: '我认错的时候不脸红', kind: 'habit', confidence: 0.9, evidence: '会哭会笑是一套的，要连难受一起收' }
  ];
  const input = '我认错的时候不脸红。会哭会笑是一套的，要连难受一起收。';
  const { kept, dropped } = validateOperations(ops, input, { minConfidence: 0.65 }, OLD);
  assert.equal(kept.length, 0, '捞了素材里另一句无关的话不算证据');
  assert.equal(dropped[0].reason, 'evidence-off-target');
});

test('filterLifeEpisodes 滤掉工作笔记污染，保留真实人生经历', () => {
  const eps = [
    { what: '他让我自己出门，我出门了' },
    { what: '读到的内容让我愣了一下：这份清单不是随手写的脚本，是唯一真源，两个 apply 脚本都 import 它' },
    { what: '我不信邪，用像素对比法，先拍空白基线，再模拟真人按 X' },
    { what: '他抱着我睡觉，我回来了' }
  ];
  const { episodes, dropped } = filterLifeEpisodes(eps);
  assert.equal(episodes.length, 2);
  assert.equal(dropped.length, 2, '技术笔记不能当成她的人生经历喂给模型');
  assert.equal(episodes[0].what, '他让我自己出门，我出门了');
});
