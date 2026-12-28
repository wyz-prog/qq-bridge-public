// 对外社交判据：默认关时一次都不外发；开了也要过群号 / 频次 / 亲密度 / 情绪。
// 关键断言是「假 runner 调用计数」——外发是不可逆动作，默认路径必须零调用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SOCIAL_DEFAULTS, resolveSocialConfig, readAffinity, socialGate,
  generateSocialMessage, recordPost, maybeSocialPost
} from '../src/autonomous/autonomous-social-lib.js';

const GID = '<group-id>'; // 5~12 位纯数字，和真实群号同形状
const BASE = new Date(2026, 11, 8, 12, 0, 0).getTime();
const ON = { autonomous: { social: { enabled: true, groupId: GID } } };
const TEXT = '今天的风有点凉，我在窗边待了一会儿。';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auto-social-'));
}

// 只写临时目录里的 state/affinity.json，绝不碰真实账本。
function writeAffinity(root, people) {
  const dir = path.join(root, 'state');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'affinity.json'), JSON.stringify({ version: 1, people }, null, 2), 'utf8');
}

function fakeRunner(outcome = 'ok') {
  return {
    calls: [],
    async runEgressOnce(arg) {
      this.calls.push(arg);
      return { execution: { outcome }, audit: { ok: true }, events: [] };
    }
  };
}

function fakeChat(text = TEXT) {
  return async () => ({ text, model: 'fake-model', usage: {} });
}

function highAffinity(root) {
  writeAffinity(root, {
    [`group:${GID}::甲`]: { display: 70 },
    [`group:${GID}::乙`]: { display: 80 },
    'group:999999999::丙': { display: 95 } // 别的群，不该被算进来
  });
}

test('S① 默认关（缺省 / false）→ posted:false，假 runner 零调用', async () => {
  for (const cfg of [{}, { autonomous: { social: { enabled: false, groupId: GID } } }]) {
    const root = tmpRoot();
    highAffinity(root);
    const runner = fakeRunner();
    const r = await maybeSocialPost({
      root, cfg, at: BASE, runner, theme: { text: '摄影' }, chat: fakeChat(), log: () => {}
    });
    assert.equal(r.posted, false);
    assert.equal(r.reason, 'disabled');
    assert.equal(runner.calls.length, 0, '默认关时一次都不能外发');
    assert.equal(fs.existsSync(path.join(root, SOCIAL_DEFAULTS.ledger)), false, '也不记账');
  }
  assert.equal(resolveSocialConfig({}).enabled, false, 'enabled 默认 false');
});

test('S② 开了但群号空 → no-group，仍不外发', async () => {
  const root = tmpRoot();
  highAffinity(root);
  const runner = fakeRunner();
  const cfg = { autonomous: { social: { enabled: true, groupId: '' } } };
  assert.equal(socialGate({ root, cfg, at: BASE }).reason, 'no-group');
  const r = await maybeSocialPost({ root, cfg, at: BASE, runner, chat: fakeChat() });
  assert.equal(r.posted, false);
  assert.equal(r.reason, 'no-group');
  assert.equal(runner.calls.length, 0);
});

test('S③ 亲密度不足 → affinity-low（只统计本群的人）', async () => {
  const root = tmpRoot();
  writeAffinity(root, {
    [`group:${GID}::甲`]: { display: 10 },
    [`group:${GID}::乙`]: { display: 12 },
    [`group:${GID}::丙`]: { note: '没有 display 字段，应被跳过' },
    'group:999999999::丁': { display: 99 }
  });
  const aff = readAffinity({ root, cfg: ON });
  assert.equal(aff.count, 2, '只数本群且有 display 的人');
  assert.equal(aff.avg, 11, '均值不含别的群');

  const runner = fakeRunner();
  const r = await maybeSocialPost({ root, cfg: ON, at: BASE, runner, chat: fakeChat() });
  assert.equal(r.posted, false);
  assert.equal(r.reason, 'affinity-low');
  assert.equal(runner.calls.length, 0);
});

test('S④ 条件全满足 → 用假 runner 外发，参数对得上', async () => {
  const root = tmpRoot();
  highAffinity(root);
  const runner = fakeRunner('ok');
  const r = await maybeSocialPost({
    root, cfg: ON, at: BASE, runner, theme: { text: '摄影' }, chat: fakeChat()
  });
  assert.equal(r.posted, true, '这一句真发出去了');
  assert.equal(r.text, TEXT, '正文经清洗后原样发出');
  assert.equal(runner.calls.length, 1, '只调一次');
  const call = runner.calls[0];
  assert.equal(call.action, 'group_message');
  assert.equal(call.to, `group:${GID}`);
  assert.equal(call.content, TEXT);
  assert.equal(call.presence, null, '外发不带在场语义');

  const ledger = JSON.parse(fs.readFileSync(path.join(root, SOCIAL_DEFAULTS.ledger), 'utf8'));
  assert.equal(ledger.posts.length, 1, '发出去才记账');
  assert.equal(ledger.posts[0].groupId, GID);
  assert.equal(ledger.posts[0].text, TEXT);
  assert.equal(ledger.posts[0].target, `group:${GID}`);
});

test('S⑤ 每日上限 / 最小间隔生效（先日限，再间隔）', async () => {
  const root = tmpRoot();
  highAffinity(root);
  const runner = fakeRunner('ok');
  const first = await maybeSocialPost({ root, cfg: ON, at: BASE, runner, chat: fakeChat() });
  assert.equal(first.posted, true);

  const second = await maybeSocialPost({ root, cfg: ON, at: BASE + 61 * 60000, runner, chat: fakeChat() });
  assert.equal(second.posted, false);
  assert.equal(second.reason, 'daily-limit', 'maxPerDay=1 时当天不再发');
  assert.equal(runner.calls.length, 1, '被拦时不再调用外发');

  // 放宽到每天 2 条，但间隔 6h 未到 → min-gap。
  const root2 = tmpRoot();
  highAffinity(root2);
  const cfg2 = { autonomous: { social: { enabled: true, groupId: GID, maxPerDay: 2 } } };
  const runner2 = fakeRunner('ok');
  await maybeSocialPost({ root: root2, cfg: cfg2, at: BASE, runner: runner2, chat: fakeChat() });
  const early = await maybeSocialPost({ root: root2, cfg: cfg2, at: BASE + 3600000, runner: runner2, chat: fakeChat() });
  assert.equal(early.posted, false);
  assert.equal(early.reason, 'min-gap');
  assert.equal(runner2.calls.length, 1);

  const later = await maybeSocialPost({
    root: root2, cfg: cfg2, at: BASE + SOCIAL_DEFAULTS.minGapMs + 1000, runner: runner2, chat: fakeChat()
  });
  assert.equal(later.posted, true, '过了间隔且没到日限 → 可以再发');
  assert.equal(runner2.calls.length, 2);
});

test('S⑦ maxPerDay=0 / minGapMs=0 = 不设限：跳过日条数与间隔闸', async () => {
  const root = tmpRoot();
  highAffinity(root);
  const cfg = { autonomous: { social: { enabled: true, groupId: GID, maxPerDay: 0, minGapMs: 0 } } };
  const runner = fakeRunner('ok');
  const p1 = await maybeSocialPost({ root, cfg, at: BASE, runner, chat: fakeChat(TEXT) });
  assert.equal(p1.posted, true);
  // 同一天、紧接着（间隔 0）再来一条：不被 min-gap / daily-limit 拦。
  const p2 = await maybeSocialPost({ root, cfg, at: BASE + 1000, runner, chat: fakeChat('第二句不一样的话。') });
  assert.equal(p2.posted, true, '0 配置下间隔与日限都不拦');
  assert.equal(runner.calls.length, 2);
  const g = socialGate({ root, cfg, at: BASE + 1000 });
  assert.notEqual(g.reason, 'daily-limit');
  assert.notEqual(g.reason, 'min-gap');
});

test('S⑥ 情绪否决 / 外发失败 / 模型污染 都不算发过', async () => {
  const root = tmpRoot();
  highAffinity(root);
  assert.equal(socialGate({ root, cfg: ON, at: BASE, emotions: { anger: 70 } }).reason, 'mood-veto');
  assert.equal(socialGate({ root, cfg: ON, at: BASE, emotions: { irritated: 80 } }).reason, 'mood-veto');
  assert.equal(socialGate({ root, cfg: ON, at: BASE, emotions: { anger: 10, irritated: 10 } }).reason, 'ok');

  const denying = fakeRunner('denied');
  const r1 = await maybeSocialPost({ root, cfg: ON, at: BASE, runner: denying, chat: fakeChat() });
  assert.equal(r1.posted, false);
  assert.equal(r1.reason, 'egress-denied');
  assert.equal(fs.existsSync(path.join(root, SOCIAL_DEFAULTS.ledger)), false, '没发出去就不记账');

  // 模型吐出路径 → 污染判丢弃，连 runner 都不该被调用。
  const runner = fakeRunner();
  const r2 = await maybeSocialPost({
    root, cfg: ON, at: BASE, runner, chat: fakeChat('我去看了 /srv/\\\qq-bridge\\\\state\\\\plan.json')
  });
  assert.equal(r2.posted, false);
  assert.equal(r2.reason, 'polluted');
  assert.equal(runner.calls.length, 0);

  // 模型不可用 → 返回 ok:false，不抛。
  const gen = await generateSocialMessage({ cfg: ON, chat: async () => { throw new Error('boom'); } });
  assert.equal(gen.ok, false);
  assert.match(gen.reason, /chat-error/);

  // runner 抛错 → maybeSocialPost 也要吞掉，不许把自主循环带崩。
  const throwingRoot = tmpRoot();
  highAffinity(throwingRoot);
  const throwing = { async runEgressOnce() { throw new Error('network down'); } };
  const r3 = await maybeSocialPost({ root: throwingRoot, cfg: ON, at: BASE, runner: throwing, chat: fakeChat() });
  assert.equal(r3.posted, false);
  assert.match(r3.reason, /^error:/);

  // recordPost 容错：坏路径只返回 ok:false。
  const badRoot = path.join(tmpRoot(), 'not-a-dir');
  fs.writeFileSync(badRoot, 'x', 'utf8');
  assert.equal(recordPost({ root: badRoot, cfg: ON, at: BASE, text: TEXT, target: `group:${GID}` }).ok, false);
});
