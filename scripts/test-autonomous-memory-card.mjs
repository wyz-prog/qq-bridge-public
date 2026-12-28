// T5 可观察记忆卡墙判据：来源标签 / 首次时间 / 修正留痕 / 隐私脱敏 / 前端折叠。
// 铁律：体验层只读投影，零写审计；脱敏走既有 softenLocalPaths，不另造一套。
// TDD：先红（buildMemoryCards 不存在），再实现，再反向验证。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendAudit, verifyAudit } from '../src/autonomous/autonomous-audit-lib.js';

const vmod = await import('../src/autonomous/autonomous-view-lib.js');
const { buildView, writeView, buildMemoryCards = () => [] } = vmod;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t5-'));
const j = (o) => JSON.stringify(o);

function stateWith(state, { insights = [], seeds = [], persona = [], episodes = [] } = {}) {
  fs.mkdirSync(path.join(state, 'sleep'), { recursive: true });
  fs.mkdirSync(path.join(state, 'offline-rollup'), { recursive: true });
  fs.mkdirSync(path.join(state, 'life-line'), { recursive: true });
  fs.writeFileSync(path.join(state, 'sleep', 'learned-context.json'), j({ insights }));
  fs.writeFileSync(path.join(state, 'offline-rollup', 'seeds.json'), j({ seeds }));
  fs.writeFileSync(path.join(state, 'persona.json'), j({ items: persona }));
  fs.writeFileSync(path.join(state, 'life-line', 'store.json'), j({ episodes }));
}

test('T5① 四类来源标签：洞察 / 感知种子 / 人格 / 经历', () => {
  const state = path.join(tmp(), 'state');
  stateWith(state, {
    insights: [{ id: 'i1', text: '认错不脸红', evidence: '早教过', at: '2026-12-05T05:00:00Z', history: [] }],
    seeds: [{ text: '被惦记的30分钟', source: 'insight', at: '2026-12-05T06:00:00Z' }],
    persona: [{ text: '验锅分工', createdAt: 1796007552486 }],
    episodes: [{ id: 'ep-12345678', what: '湖边坐了坐', kind: 'rest', when: '2026-12-05T07:00:00Z' }]
  });
  const cards = buildMemoryCards(state, {});
  const labels = new Set(cards.map((c) => c.sourceLabel));
  assert.ok(labels.has('洞察') && labels.has('感知种子') && labels.has('人格') && labels.has('经历'),
    `标签=${[...labels]}`);
  assert.equal(cards.length, 4);
});

test('T5② 首次时间 + 修正次数来自真实字段，不编造"被触碰次数"', () => {
  const state = path.join(tmp(), 'state');
  stateWith(state, { insights: [{
    id: 'i1', text: 'x', evidence: 'e', at: '2026-12-05T05:00:00Z',
    history: [{ reason: 'replace', at: 't1' }, { reason: '修正', at: 't2' }]
  }] });
  const c = buildMemoryCards(state, {})[0];
  assert.equal(c.firstAt, '2026-12-05T05:00:00Z');
  assert.equal(c.revisions, 2);
  assert.equal(c.history.length, 2);
  assert.equal(c.history[0].at, 't1');
});

test('T5③ evidence 走既有脱敏：本地路径不原样出现在投影里', () => {
  const state = path.join(tmp(), 'state');
  const p = '/home/user\\private\\日记.md';
  stateWith(state, { insights: [{ id: 'i1', text: 'x', evidence: `早教过 ${p}`, at: 't', history: [] }] });
  const c = buildMemoryCards(state, {})[0];
  assert.ok(!String(c.evidence).includes(p), `证据泄漏原路径: ${c.evidence}`);
  assert.notEqual(c.evidence, '', '脱敏后仍有可读内容');
});

test('T5④ history.reason 同样脱敏', () => {
  const state = path.join(tmp(), 'state');
  const p = '/home/user\\secret\\note.md';
  stateWith(state, { insights: [{ id: 'i1', text: 'x', evidence: '', at: 't', history: [{ reason: `改过 ${p}`, at: 't1' }] }] });
  const c = buildMemoryCards(state, {})[0];
  assert.ok(!String(c.history[0].reason).includes(p), `留痕泄漏原路径: ${c.history[0].reason}`);
});

test('T5⑤ 文本本身也脱敏', () => {
  const state = path.join(tmp(), 'state');
  const p = '/srv/\qq-bridge\\private\\chat.md';
  stateWith(state, { insights: [{ id: 'i1', text: `她说 ${p}`, evidence: '', at: 't', history: [] }] });
  const c = buildMemoryCards(state, {})[0];
  assert.ok(!String(c.text).includes(p), `文本泄漏原路径: ${c.text}`);
});

test('T5⑥ 折叠判定：无证据无留痕的卡不可展开', () => {
  const state = path.join(tmp(), 'state');
  stateWith(state, {
    insights: [{ id: 'bare', text: '无证据', at: 't', history: [] }],
    seeds: [{ text: '有证据', at: 't' }]
  });
  const cards = buildMemoryCards(state, {});
  assert.equal(cards.find((c) => c.id === 'bare').expandable, false);
  assert.equal(cards.find((c) => c.source === 'seed').expandable, false, '种子卡没有 evidence 就不可展开');
});

test('T5⑦ 坏文件容错 + 有界', () => {
  const state = path.join(tmp(), 'state');
  stateWith(state, {});
  fs.writeFileSync(path.join(state, 'sleep', 'learned-context.json'), '{bad');
  assert.deepEqual(buildMemoryCards(state, {}), [], '坏 JSON 不抛错');
  stateWith(state, { insights: Array.from({ length: 5 }, (_, i) => ({ id: `i${i}`, text: `t${i}`, at: 't', history: [] })) });
  assert.equal(buildMemoryCards(state, { autonomous: { view: { maxMemory: 2 } } }).length, 2);
});

test('T5⑧ buildView 含 memoryCards，writeView 独立落 memory-cards.json', () => {
  const state = path.join(tmp(), 'state');
  stateWith(state, { insights: [{ id: 'i1', text: 'x', evidence: 'e', at: 't', history: [] }] });
  const v = buildView(state, {});
  assert.ok(Array.isArray(v.memoryCards) && v.memoryCards.length === 1);
  const paths = writeView(state, v, {});
  assert.ok(paths['memory-cards'] && paths['memory-cards'].includes('view'));
  const written = JSON.parse(fs.readFileSync(paths['memory-cards'], 'utf8'));
  assert.equal(written.count, 1);
  assert.equal(written.items[0].sourceLabel, v.memoryCards[0].sourceLabel);
  const manifest = JSON.parse(fs.readFileSync(paths.manifest, 'utf8'));
  assert.ok(manifest.files.includes('memory-cards'));
});

test('T5⑨ 投影前后 audit 字节 / verifyAudit 不变', () => {
  const state = path.join(tmp(), 'state');
  stateWith(state, { insights: [{ id: 'i1', text: 'x', at: 't', history: [] }] });
  appendAudit(state, { module: 'intent', event: 'DECIDE', detail: { reason: 'x' } }, { at: 1000 });
  const before = verifyAudit(state, { hmacKey: null });
  const bytes = fs.readFileSync(path.join(state, 'audit.jsonl'), 'utf8');
  writeView(state, buildView(state, {}), {});
  assert.deepEqual(verifyAudit(state, { hmacKey: null }), before);
  assert.equal(fs.readFileSync(path.join(state, 'audit.jsonl'), 'utf8'), bytes);
});

test('T5⑩ 源码无写审计接口', () => {
  const src = fs.readFileSync(new URL('../src/autonomous/autonomous-view-lib.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /appendAudit\s*\(/);
  assert.doesNotMatch(src, /auditFilePath\s*\(/);
});

test('T5⑪ 只读接口返回 memoryCards + 计数', () => {
  // 2026-12-14 第50刀：七端点已搬出 bridge.js，断言指向新文件（路由行为不变）。
  const src = fs.readFileSync(new URL('../src/console-routes/console-routes-autonomous.js', import.meta.url), 'utf8');
  const i = src.indexOf('/api/autonomous/view');
  assert.ok(i >= 0, '接口存在');
  const block = src.slice(i, i + 1400);
  assert.match(block, /memoryCards:\s*view\.memoryCards/);
  assert.match(block, /memoryCards:\s*view\.memoryCards\.length/);
});

test('T5⑫ 前端折叠区块 + 脱敏标注就位', () => {
  const src = fs.readFileSync(new URL('../public/console.html', import.meta.url), 'utf8');
  assert.match(src, /autoViewMemory/, '容器');
  assert.match(src, /renderMemoryCards/, '渲染函数');
  assert.match(src, /<details/, '折叠');
  assert.match(src, /修正留痕/, 'history 展开');
  assert.match(src, /已按本机规则脱敏/, '脱敏标注');
});
