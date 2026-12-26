// 结果回流（B 期）回归测试。
//
// 约定同本仓库其他测试：测**真实源码**（import src/experience-feedback.js），
// 不复制实现；会写盘的部分一律 mkdtemp 隔离，跑完删掉，绝不碰生产 state/。
//
// 判据纪律：这里断言的是「设计要不要这样」，不是「代码现在怎么写」。
// 改判据必须先说清为什么设计变了，不许为了让测试变绿改期望值。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  FEEDBACK_DEFAULTS, resolveFeedbackConfig, judgeTurn, judgeUseSemantic,
  recordUsage, readUsage, scoreOfId, usagePath
} from '../src/experience/experience-feedback.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'usage-test-'));
}

test('① 没注入过就不产生信号（避免误记沉默）', () => {
  assert.equal(judgeTurn({ injected: null, text: '随便说点啥' }).signal, null);
  assert.equal(judgeTurn({ injected: { ids: [], scenes: [] }, text: '随便' }).signal, null);
});

test('② 显式否定 → bad，且归因 retrieval 不是 strategy', () => {
  const j = judgeTurn({
    injected: { ids: ['e1'], scenes: ['他熬夜还嘴硬时'] },
    text: '别这样，又来了'
  });
  assert.equal(j.signal, 'bad');
  assert.equal(j.attribution, 'retrieval');
  assert.deepEqual(j.ids, ['e1']);
  // 否定优先于场景重复：对方明确说不行，就不能判成"场景对上了"。
  const j2 = judgeTurn({
    injected: { ids: ['e2'], scenes: ['他熬夜还嘴硬时'] },
    text: '他熬夜还嘴硬时你别这样'
  });
  assert.equal(j2.signal, 'bad');
});

test('③ 同场景族复现 → repeat，并带上相似度', () => {
  const j = judgeTurn({
    injected: { ids: ['e3'], scenes: ['他熬夜还嘴硬时'] },
    text: '他熬夜还嘴硬中，我该不该管'
  });
  assert.equal(j.signal, 'repeat');
  assert.equal(j.attribution, 'strategy');
  assert.ok(j.sim >= 0.35, `相似度应过线，实际 ${j.sim}`);
});

test('④ 隔够轮数没再碰上 → silent，且不算错（attribution=none）', () => {
  const j = judgeTurn({
    injected: { ids: ['e4'], scenes: ['他熬夜还嘴硬时'] },
    text: '今天天气不错',
    roundsSince: 3
  });
  assert.equal(j.signal, 'silent');
  assert.equal(j.attribution, 'none');
  // 没到轮数、也没对上场景 → 这轮什么也不判，继续等。
  assert.equal(judgeTurn({
    injected: { ids: ['e5'], scenes: ['他熬夜还嘴硬时'] },
    text: '今天天气不错', roundsSince: 1
  }).signal, null);
});

test('⑤ 配置可关：enabled=false 时一行都不写', () => {
  const dir = tmp();
  const ecfg = resolveFeedbackConfig({ experience: { feedback: { enabled: false } } });
  const r = recordUsage(dir, { ids: ['x'], signal: 'repeat' }, { ecfg });
  assert.equal(r.ok, false);
  assert.equal(fs.existsSync(usagePath(dir)), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑥ 缺 id 或缺信号 → 拒收，不产生垃圾行', () => {
  const dir = tmp();
  assert.equal(recordUsage(dir, { ids: [], signal: 'repeat' }).ok, false);
  assert.equal(recordUsage(dir, { ids: ['a'], signal: '' }).ok, false);
  assert.equal(fs.existsSync(usagePath(dir)), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑦ 写入带归因与相似度，可读可聚合', () => {
  const dir = tmp();
  const r = recordUsage(dir, {
    at: 1000, key: 'group:1', ids: ['a', 'b'], signal: 'repeat',
    attribution: 'strategy', sim: 0.42, reason: 'scene-sim:0.42'
  });
  assert.equal(r.ok, true);
  const line = JSON.parse(fs.readFileSync(usagePath(dir), 'utf8').trim());
  assert.equal(line.attribution, 'strategy');
  assert.equal(line.sim, 0.42);
  assert.deepEqual(line.ids, ['a', 'b']);

  recordUsage(dir, { key: 'group:1', ids: ['a'], signal: 'bad', attribution: 'retrieval' });
  recordUsage(dir, { key: 'group:1', ids: ['b'], signal: 'silent', attribution: 'none' });
  const st = readUsage(dir);
  assert.equal(st.count, 3);
  assert.equal(st.repeat, 1);
  assert.equal(st.bad, 1);
  assert.equal(st.silent, 1);
  // a：1 次 repeat、1 次 bad → 净 0；b：1 次 repeat、1 次 silent → 净 1
  assert.equal(scoreOfId(st, 'a'), 0);
  assert.equal(scoreOfId(st, 'b'), 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑧ 有界：超过 maxRows 只留最后 N 行', () => {
  const dir = tmp();
  const ecfg = { ...FEEDBACK_DEFAULTS, maxRows: 100 };
  for (let i = 0; i < 130; i++) {
    recordUsage(dir, { ids: [`id${i}`], signal: 'repeat' }, { ecfg });
  }
  const lines = fs.readFileSync(usagePath(dir), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 100);
  assert.deepEqual(JSON.parse(lines[99]).ids, ['id129']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑨ 空账不崩：读一个不存在的 usage 也能给出空统计', () => {
  const dir = tmp();
  const st = readUsage(dir);
  assert.equal(st.count, 0);
  assert.equal(scoreOfId(st, 'nothing'), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑩ 误触回归：描述感受的话不算否定（2026-12-11 面板数据）', () => {
  // 线上 bad 11 次里有 2 次是「好尴尬啊刚才」触发的——那是对方在说感受，
  // 不是在否掉"刚才那个做法"。真正的否定仍然要判出来。
  const injected = { ids: ['e1'], scenes: ['他熬夜还嘴硬时'] };
  assert.notEqual(judgeTurn({ injected, text: '好尴尬啊刚才' }).signal, 'bad');
  assert.equal(judgeTurn({ injected, text: '别这样，又来了' }).signal, 'bad');
  assert.equal(judgeTurn({ injected, text: '不是这样，说错了' }).signal, 'bad');
});

test('⑪ 严格/宽松：只有"归题"的否定才算判错（2026-12-12 口径修正）', () => {
  const injected = { ids: ['e1'], scenes: ['群里有人问重启后连不上怎么办'] };
  // 同题否定：否定词周围说的就是注入那件事 → strict
  const s = judgeTurn({ injected, text: '群里有人问重启后连不上怎么办，你那个做法不对' });
  assert.equal(s.signal, 'bad');
  assert.equal(s.strict, true, '同题否定应标 strict');
  assert.ok(/@scene/.test(s.reason), `原因里要带场景相似度，实际 ${s.reason}`);
  // 不同题：群里别人在纠别的事 → 仍记 bad，但 strict:false（不进判错率）
  const l = judgeTurn({ injected, text: '明天几点集合？不对，是后天下午三点' });
  assert.equal(l.signal, 'bad');
  assert.equal(l.strict, false, '不同题的否定只能算宽松');
  assert.ok(/@loose/.test(l.reason), `宽松原因要能看出来，实际 ${l.reason}`);
  // 关掉窗口（negationWindow=0）时，几乎不可能归题——用来演示这道闸真的在起作用
  const off = judgeTurn({ injected, text: '群里有人问重启后连不上怎么办，不对不对', ecfg: { ...FEEDBACK_DEFAULTS, negationWindow: 0 } });
  assert.equal(off.strict, false, '窗口压到 0 时应判不出同题');
});

// ── 语义补判（2026-12-16 夜）──────────────────────────────────────────
// 为什么加这套：repeat 一直判不出来（scene 改写成通用句式后字面永不重合），
// candidate 就永远升不到 strategy——「用进废退」只剩废那一半。
// 这条判据把「她有没有照着做」交给语义余弦，门槛与 usage-backfill 同口径 0.55。

const mkEmbed = (vecs, onCall = () => {}) => async (args) => {
  onCall(args);
  return { vectors: vecs };
};

test('⑫ 语义补判：她回复与 action 余弦 ≥0.55 → repeat', async () => {
  const injected = { ids: ['e1'], actions: ['先问他是不是在熬夜，再顺着他的嘴硬往下接'] };
  // act / reply 方向基本一致 → 余弦 ≈0.99
  const embed = mkEmbed([[1, 0, 0], [0.95, 0.1, 0]]);
  const j = await judgeUseSemantic({ injected, selfTexts: ['你是不是又熬夜了？嘴硬也没用'], embed });
  assert.equal(j.signal, 'repeat');
  assert.equal(j.attribution, 'strategy');
  assert.ok(/^use-sim:0\.9/.test(j.reason), `原因要能看出是语义判的，实际 ${j.reason}`);
  assert.deepEqual(j.ids, ['e1']);
});

test('⑬ 语义补判：余弦不够 → 不记 repeat（宁可漏，不许把噪声当信号）', async () => {
  const injected = { ids: ['e1'], actions: ['先问他是不是在熬夜，再顺着他的嘴硬往下接'] };
  const embed = mkEmbed([[1, 0, 0], [0, 1, 0]]); // 正交 → 余弦 0
  const j = await judgeUseSemantic({ injected, selfTexts: ['今天食堂的饭好咸'], embed });
  assert.equal(j.signal, null);
});

test('⑭ 语义补判：显式否定优先，判出 bad 就不跑 embed（不浪费一次调用）', async () => {
  let called = 0;
  const injected = { ids: ['e1'], scenes: ['群里有人问重启后连不上怎么办'], actions: ['让他先看端口占用'] };
  const embed = mkEmbed([[1, 0, 0], [1, 0, 0]], () => { called += 1; });
  const j = await judgeUseSemantic({ injected, text: '你那个做法不对，重启后还是连不上', selfTexts: ['先看端口占用'], embed });
  assert.equal(j.signal, 'bad');
  assert.equal(called, 0, 'bad 是本地字面判出来的，不该再花一次 embed');
});

test('⑮ 语义补判：embed 挂了 → 退回字面结论，不丢结算', async () => {
  const injected = { ids: ['e1'], actions: ['先问他是不是在熬夜'] };
  const embed = async () => { throw new Error('network down'); };
  const j = await judgeUseSemantic({ injected, selfTexts: ['你是不是又熬夜了'], embed });
  assert.equal(j.signal, null);
});

test('⑯ 语义补判：她窗口里没说话 / 没 action → 根本不调 embed', async () => {
  let called = 0;
  const embed = mkEmbed([[1, 0, 0]], () => { called += 1; });
  assert.equal((await judgeUseSemantic({ injected: { ids: ['e1'], actions: ['先问他'] }, selfTexts: [], embed })).signal, null);
  assert.equal((await judgeUseSemantic({ injected: { ids: ['e1'] }, selfTexts: ['你是不是又熬夜了'], embed })).signal, null);
  assert.equal(called, 0);
});

test('⑰ 语义补判：门槛可配（useSim），默认 0.55 写进 FEEDBACK_DEFAULTS', () => {
  assert.equal(FEEDBACK_DEFAULTS.useSim, 0.55);
  assert.equal(FEEDBACK_DEFAULTS.useWindowMs, 30 * 60 * 1000);
  assert.equal(resolveFeedbackConfig({ experience: { feedback: { useSim: 0.5 } } }).useSim, 0.5);
});

// 2026-12-22：这条 embed 挂在主注入链路上 await，超时给多少，注入尾部就有多长。
// 6s 实测能把一次 bootstrap 单独拖满（inject-stats：bootstrap p95 5429ms），改成 1.5s。
test('⑱ 语义补判：embed 超时默认 1500ms（尾部预算），且 useTimeoutMs 能覆盖', async () => {
  let seen = null;
  const injected = { ids: ['e1'], actions: ['先问他是不是在熬夜'] };
  const embed = async (args) => { seen = args; return { vectors: [[1, 0, 0], [0.95, 0.1, 0]] }; };
  await judgeUseSemantic({ injected, selfTexts: ['你是不是又熬夜了'], embed });
  assert.equal(seen.timeoutMs, 1500, `默认超时要压在 1500ms，实际 ${seen.timeoutMs}`);
  let seen2 = null;
  const embed2 = async (args) => { seen2 = args; return { vectors: [[1, 0, 0], [0.95, 0.1, 0]] }; };
  await judgeUseSemantic({ injected, selfTexts: ['你是不是又熬夜了'], embed: embed2, ecfg: { ...FEEDBACK_DEFAULTS, useTimeoutMs: 800 } });
  assert.equal(seen2.timeoutMs, 800, '显式配的 useTimeoutMs 必须优先');
});