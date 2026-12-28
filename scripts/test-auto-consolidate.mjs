// 后台自动 stage 判据（2026-12-05）——stage 从手动 CLI 升级为反刍后自动跑：
// 低风险(add/merge/replace)自动 accept，立场反转(reverse)留人工裁决。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  splitByRisk, runAutoConsolidate, listStaged, readStoreForTest
} from '../src/memory/memory-consolidate-lib.js';

const AT = 1764936000000;

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ac-')); }
function putStore(dir, insights, events = []) {
  const f = path.join(dir, 'sleep', 'learned-context.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ updatedAt: new Date(AT).toISOString(), insights, events }, null, 2));
  return f;
}
function getStore(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'sleep', 'learned-context.json'), 'utf8'));
}

const INSIGHT = { id: 't-aaa111', text: '他送东西我就收着。', kind: 'relation', confidence: 0.8,
  evidence: '他送东西我就收着。', at: new Date(AT - 86400000).toISOString() };

const MATERIAL = [
  '【我经历过的事】',
  '睡前贫嘴比讲道理更合他的意。',
  '先问一句再收。',
  '又开始用那个锅巴做法了。',
  '【我最近想通的】',
  '[t-aaa111] 他送东西我就收着。'
].join('\n');

// 素材里逐字存在的 evidence，且和 text 有 >=2 bigram 重叠。
const REPLY = JSON.stringify({ operations: [
  { op: 'add', text: '睡前贫嘴比讲道理更合他意', kind: 'habit', confidence: 0.9,
    evidence: '睡前贫嘴比讲道理更合他的意' },
  { op: 'merge', targetId: 't-aaa111', text: '他送东西我先问一句再收', kind: 'relation', confidence: 0.88,
    evidence: '先问一句再收' },
  { op: 'reverse', targetId: 't-aaa111', text: '现在我又开始用那个锅巴做法了', kind: 'habit', confidence: 0.9,
    evidence: '又开始用那个锅巴做法了' },
  { op: 'add', text: '这是一条低置信度的随意想法', kind: 'habit', confidence: 0.5,
    evidence: '睡前贫嘴' }
] });
const fakeChat = async () => ({ text: REPLY, usage: { total_tokens: 100 } });

test('splitByRisk：reverse 与低置信度进人工，其余进自动', () => {
  const ops = [
    { op: 'add', confidence: 0.9 },
    { op: 'merge', confidence: 0.88 },
    { op: 'replace', confidence: 0.95 },
    { op: 'reverse', confidence: 0.9 },
    { op: 'add', confidence: 0.5 }
  ];
  const { auto, manual } = splitByRisk(ops, { autoMinConfidence: 0.85 });
  assert.equal(auto.length, 3, 'add/merge/replace 高置信度自动');
  assert.equal(manual.length, 2, 'reverse 与低置信度留人工');
  assert.ok(manual.every(o => o.op === 'reverse' || o.confidence < 0.85));
});

test('全部是 reverse 时自动列表为空，不留空 stage', () => {
  const { auto, manual } = splitByRisk([
    { op: 'reverse', confidence: 0.95 }, { op: 'reverse', confidence: 0.9 }
  ], { autoMinConfidence: 0.85 });
  assert.equal(auto.length, 0);
  assert.equal(manual.length, 2);
});

test('runAutoConsolidate：低风险自动应用，reverse 留 staged 未应用', async () => {
  const dir = tmpDir();
  putStore(dir, [INSIGHT]);
  const res = await runAutoConsolidate({
    stateDir: dir, chat: fakeChat, log: () => {},
    episodes: [], recent: [], ourText: MATERIAL, at: AT
  });
  assert.equal(res.produced, 4, '模型产 4 条');
  assert.equal(res.kept, 3, '低置信度那条被 validate 丢');
  assert.equal(res.autoApplied, 2, 'add+merge 自动应用');
  assert.equal(res.manualPending, 1, 'reverse 留人工');
  const store = getStore(dir);
  assert.equal(store.insights.length, 2, '原 1 条 + add 1 条（merge 改原条）');
  assert.ok(store.insights.some(i => i.text.includes('先问一句')), 'merge 已生效');
  assert.ok(!store.insights.some(i => i.text.includes('又开始用那个锅巴')), 'reverse 未应用');
  const stages = listStaged(dir);
  const manualStage = stages.find(s => s.status === 'staged');
  assert.ok(manualStage, '留了一份 staged 报告给人工');
  assert.equal(manualStage.count, 1, 'staged 里只有那条 reverse');
});

test('runAutoConsolidate：自动应用后 events 守恒且留 backup 可回滚', async () => {
  const dir = tmpDir();
  putStore(dir, [INSIGHT], []);
  const res = await runAutoConsolidate({
    stateDir: dir, chat: fakeChat, log: () => {},
    episodes: [], recent: [], ourText: MATERIAL, at: AT
  });
  const store = getStore(dir);
  assert.equal(store.events.length, res.autoApplied, 'events 数 == 实际应用数');
  const st = listStaged(dir).find(s => s.status === 'accepted');
  assert.ok(st, '自动应用的那份 stage 标记为 accepted');
  assert.ok(fs.existsSync(path.join(dir, 'sleep', 'staging', st.id + '.backup.json')), 'accept 前留了 backup');
});

test('runAutoConsolidate：工作笔记污染不进素材', async () => {
  const dir = tmpDir();
  putStore(dir, [INSIGHT], []);
  let seenPrompt = '';
  const chat = async ({ prompt }) => { seenPrompt = prompt; return { text: REPLY, usage: {} }; };
  await runAutoConsolidate({
    stateDir: dir, chat, log: () => {},
    episodes: [
      { what: '睡前贫嘴比讲道理更合他的意。' },
      { what: '读到的清单不是随手写的脚本，是唯一真源，两个 apply 脚本都 import 它' },
      { what: '先问一句再收。' }
    ],
    recent: [], ourText: '', at: AT
  });
  assert.ok(seenPrompt.includes('睡前贫嘴'), '真实经历进素材');
  assert.ok(!seenPrompt.includes('唯一真源'), '工作笔记不进素材');
});

test('readStoreForTest：读到的账本带 events，不被吞', () => {
  const dir = tmpDir();
  putStore(dir, [INSIGHT], [{ at: AT, action: 'add', id: 'x', text: 'y' }]);
  const s = readStoreForTest(dir);
  assert.equal(s.events.length, 1);
});
