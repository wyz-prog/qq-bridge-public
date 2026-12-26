// 注意力单通道（2026-12-09）：她不忙就理；忙的时候由"她自己"决定要不要放下
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveAttentionConfig, readFocus, beginFocus, endFocus, sweepStaleFocus,
  evaluateInterrupt, queueDeferred, drainDeferred, formatInterruptFacts
} from '../src/autonomous/autonomous-attention-lib.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'attn-'));
const now = Date.now();

test('A① 主人私聊一定回（唯一硬规则，只是慢）', () => {
  const focus = { activity: 'watch-video', cost: 1, startedAt: now, expectedMs: 1800000 };
  const r = evaluateInterrupt({ focus, kind: 'private', owner: true, cfg: {}, at: now });
  assert.equal(r.decision, 'attend');
  assert.equal(r.reason, 'owner-always');
});

test('A② 手头没事 → 立刻理', () => {
  assert.equal(evaluateInterrupt({ focus: null, kind: 'group', cfg: {}, at: now }).decision, 'attend');
});

test('A③ 在忙、她还没表态 → ask，把事实递给她，代码不替她选', () => {
  const focus = { activity: 'watch-video', title: '看鉴宝视频', cost: 0.8, startedAt: now, expectedMs: 20 * 60000 };
  const r = evaluateInterrupt({ focus, kind: 'private', owner: false, cfg: {}, at: now });
  assert.equal(r.decision, 'ask');
  assert.equal(r.reason, 'needs-her-call');
  assert.equal(r.facts.focusCost, 0.8, '她的投入度要原样带给她');
});

test('A④ 她自己说"值得" → attend（陌生人私聊也可能被她优先）', () => {
  const focus = { activity: 'watch-video', cost: 0.8, startedAt: now, expectedMs: 20 * 60000 };
  const r = evaluateInterrupt({ focus, kind: 'private', owner: false, judgement: { decision: 'attend' }, cfg: {}, at: now });
  assert.equal(r.decision, 'attend');
  assert.equal(r.reason, 'her-call');
});

test('A⑤ 她自己说"不理" → skip；说"等会儿" → defer，且不超过上限', () => {
  const focus = { activity: 'watch-video', cost: 0.8, startedAt: now, expectedMs: 60 * 60000 };
  const skip = evaluateInterrupt({ focus, kind: 'group', judgement: { decision: 'skip' }, cfg: {}, at: now });
  assert.equal(skip.decision, 'skip');
  const defer = evaluateInterrupt({ focus, kind: 'group', judgement: { decision: 'defer', delayMs: 99999999 }, cfg: {}, at: now });
  assert.equal(defer.decision, 'defer');
  assert.ok(defer.delayMs <= 30 * 60000);
});

test('A⑥ 她只给了价值/成本两个数 → 用她自己的数比，不套我们的表', () => {
  const focus = { activity: 'watch-video', cost: 0.5, startedAt: now, expectedMs: 20 * 60000 };
  const worth = evaluateInterrupt({ focus, kind: 'group', judgement: { value: 0.9, cost: 0.4 }, cfg: {}, at: now });
  assert.equal(worth.decision, 'attend');
  const not = evaluateInterrupt({ focus, kind: 'group', judgement: { value: 0.2, cost: 0.8 }, cfg: {}, at: now });
  assert.equal(not.decision, 'defer');
});

test('A⑦ focus 落盘/读取/超时/结束', () => {
  const root = tmp();
  beginFocus({ root, cfg: {}, activity: 'watch-video', title: '看一个鉴宝视频', cost: 0.8, expectedMs: 10 * 60000, at: now });
  assert.equal(readFocus({ root, cfg: {}, at: now + 60000 }).cost, 0.8);
  assert.equal(readFocus({ root, cfg: {}, at: now + 60 * 60000 }), null, '超时太久视为已结束');
  endFocus({ root, cfg: {}, at: now + 2 * 60000 });
  assert.equal(readFocus({ root, cfg: {}, at: now + 3 * 60000 }), null, '结束后的 focus 不算数');
  fs.rmSync(root, { recursive: true, force: true });
});

test('A⑧ 延后的消息进队列，事做完取出后清空', () => {
  const root = tmp();
  queueDeferred({ root, cfg: {}, at: now, kind: 'group', from: '衣衣', text: '在吗' });
  queueDeferred({ root, cfg: {}, at: now + 1000, kind: 'group', from: '白饭', text: '看这个' });
  assert.equal(drainDeferred({ root, cfg: {} }).length, 2);
  assert.equal(drainDeferred({ root, cfg: {} }).length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('A⑨ 递给她的那段话只讲事实，不下结论', () => {
  const focus = { activity: 'watch-video', title: '刷视频', cost: 0.8, startedAt: now - 12 * 60000, expectedMs: 20 * 60000 };
  const text = formatInterruptFacts({ focus, kind: 'private', from: '3847', text: '在吗', at: now });
  assert.ok(text.includes('已经 12 分钟'));
  assert.ok(text.includes('你自己定'));
  assert.ok(!/一定|必须|不能/.test(text), '不能替她下结论');
});

test('A⑩ 她没给投入度 → 沿用她自己同类活动的历史自评（不是我们给分）', () => {
  const root = tmp();
  beginFocus({ root, cfg: {}, activity: 'watch-video', title: '刷视频', cost: 0.8, expectedMs: 10 * 60000, at: now });
  endFocus({ root, cfg: {}, at: now + 5 * 60000 });
  const again = beginFocus({ root, cfg: {}, activity: 'watch-video', title: '又刷', expectedMs: 10 * 60000, at: now + 60 * 60000 });
  assert.equal(again.cost, 0.8, '该用她上次的自评');
  assert.equal(again.costSource, 'her-history');
  const fresh = beginFocus({ root, cfg: {}, activity: 'never-done', title: '没做过的事', expectedMs: 10 * 60000, at: now });
  assert.equal(fresh.cost, null, '没有历史也不许我们替她填');
  fs.rmSync(root, { recursive: true, force: true });
});

test('A⑪ 配置：关掉即全放行，越界值夹回安全区间', () => {
  const off = { autonomous: { attention: { enabled: false } } };
  assert.equal(resolveAttentionConfig(off).enabled, false);
  assert.equal(evaluateInterrupt({ focus: { cost: 1 }, kind: 'group', cfg: off }).decision, 'attend');
  const c = resolveAttentionConfig({ autonomous: { attention: { threshold: 99, maxDeferMs: -1 } } });
  assert.equal(c.threshold, 1);
  assert.ok(c.maxDeferMs >= 60000);
});

test('A⑫ 她没说投入度：focus 里就是 null，裁决仍 ask（不替她猜）', () => {
  const root = tmp();
  beginFocus({ root, cfg: {}, activity: 'watch-video', title: '随手看看', at: now });
  const rec = readFocus({ root, cfg: {}, at: now });
  assert.equal(rec.cost, null, '她没给投入度，代码不许填一个数');
  const r = evaluateInterrupt({ focus: rec, kind: 'group', cfg: {}, at: now });
  assert.equal(r.decision, 'ask');
  assert.equal(r.facts.focusCost, null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('A⑬ 她自己给的投入度原样落盘，结束即失效', () => {
  const root = tmp();
  beginFocus({ root, cfg: {}, activity: 'write-note', title: '写一张便签', cost: 0.65, at: now });
  assert.equal(readFocus({ root, cfg: {}, at: now }).cost, 0.65);
  assert.equal(endFocus({ root, cfg: {}, at: now + 1000 }), true);
  assert.equal(readFocus({ root, cfg: {}, at: now + 2000 }), null, '做完就当她空下来了');
  fs.rmSync(root, { recursive: true, force: true });
});


test('A⑭ 到点自动结账：超点 12 分钟还没收尾 → 补 endedAt = 预计终点', () => {
  const root = tmp();
  const t0 = now;
  beginFocus({ root, cfg: {}, activity: 'read-file', title: '翻翻旧日记', expectedMs: 15 * 60000, at: t0 });
  const expectedEnd = t0 + 15 * 60000;
  // 超点 5 分钟：账还有效，不结
  assert.equal(sweepStaleFocus({ root, cfg: {}, at: expectedEnd + 5 * 60000 }).settled, false);
  // 超点 12 分钟：过了 attention 的 10 分钟失效线，结掉
  const sw = sweepStaleFocus({ root, cfg: {}, at: expectedEnd + 12 * 60000 });
  assert.equal(sw.settled, true);
  assert.equal(sw.expectedEnd, expectedEnd);
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'state', 'autonomous', 'focus.json'), 'utf8'));
  assert.equal(raw.endedAt, expectedEnd, '结账时间写预计终点，不是现在');
  assert.equal(raw.endedBy, 'sweep');
  // 结过就不要再结一次
  assert.equal(sweepStaleFocus({ root, cfg: {}, at: expectedEnd + 20 * 60000 }).settled, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('A⑮ 结账不碰 priors / 投入度 / 已结束', () => {
  const root = tmp();
  beginFocus({ root, cfg: {}, activity: 'write-note', title: '写便签', cost: 0.7, expectedMs: 10 * 60000, at: now });
  sweepStaleFocus({ root, cfg: {}, at: now + 30 * 60000 });
  assert.equal(fs.existsSync(path.join(root, 'state', 'autonomous', 'priors.json')), false, '自动结账不算她自评过投入度');
  assert.equal(sweepStaleFocus({ root, cfg: {}, at: now + 40 * 60000 }).why, 'done');
  assert.equal(sweepStaleFocus({ root, cfg: {}, at: now }).settled , false, '没有 focus 也不抛');
  fs.rmSync(root, { recursive: true, force: true });
});
