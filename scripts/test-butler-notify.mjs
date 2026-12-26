// 管家 QQ P0 兜底通知的桥侧消费函数直测（2026-12-18）—— node --test scripts/test-butler-notify.mjs
//
// 为什么要测：scripts/butler.mjs 只把 P0 告警写进 state/butler/notify-pending.json，
// 真正发到 QQ 的是桥里的 flushButlerNotification（src/bridge-flush-butler-notification.js）。
// 这条路默认关（butler.qqNotifyP0=false），开启前从没被任何测试走过——若开关坏了，
// 表面上是「已开启」，实际要么不发、要么 24h 去重失效反复刷屏。
//
// 全部 mkdtemp 隔离：临时 ROOT（config.json）与临时 STATE_DIR（butler/*.json）；
// sendToQQ 一律是桩，不碰真实 QQ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createFlushButlerNotification } from '../src/bridge-flush-butler-notification.js';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'butler-notify-'));

function harness({ cfg = { butler: { qqNotifyP0: true }, ownerQQ: '10001' }, pending, sent, sendResult = true, throwOnSend = false } = {}) {
  const root = mk();
  const stateDir = mk();
  const dir = path.join(stateDir, 'butler');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify(cfg), 'utf8');
  if (pending !== undefined) fs.writeFileSync(path.join(dir, 'notify-pending.json'), JSON.stringify(pending), 'utf8');
  if (sent !== undefined) fs.writeFileSync(path.join(dir, 'notify-sent.json'), JSON.stringify(sent), 'utf8');

  const calls = [];
  const logs = [];
  const flush = createFlushButlerNotification({
    path,
    log: (m) => logs.push(String(m)),
    sendToQQ: async (target, text) => {
      calls.push({ target, text });
      if (throwOnSend) throw new Error('boom');
      return sendResult;
    },
    readJsonSafe: (file, fallback) => {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
    },
    ROOT: root,
    STATE_DIR: stateDir,
    atomicWriteJson: (file, obj) => fs.writeFileSync(file, JSON.stringify(obj), 'utf8'),
  });
  const read = (name) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return null; }
  };
  return { flush, calls, logs, pendingPath: path.join(dir, 'notify-pending.json'), sentPath: path.join(dir, 'notify-sent.json'), read };
}

const PENDING = { at: '2026-12-18T00:00:00.000Z', text: '⚠️【管家】P0 告警', ids: ['bridge-crash', 'disk-full'], sentAt: null };

test('开关关闭：不发、不写任何文件', async () => {
  const h = harness({ cfg: { butler: { qqNotifyP0: false }, ownerQQ: '10001' }, pending: PENDING });
  await h.flush();
  assert.equal(h.calls.length, 0);
  assert.equal(h.read('notify-pending.json').sentAt, null);
  assert.equal(h.read('notify-sent.json'), null);
});

test('开关关闭（缺 butler 段）：不发', async () => {
  const h = harness({ cfg: { ownerQQ: '10001' }, pending: PENDING });
  await h.flush();
  assert.equal(h.calls.length, 0);
});

test('开关开启 + 无待发：不发', async () => {
  const h = harness({});
  await h.flush();
  assert.equal(h.calls.length, 0);
});

test('开关开启 + 待发文本为空：不发', async () => {
  const h = harness({ pending: { ...PENDING, text: '' } });
  await h.flush();
  assert.equal(h.calls.length, 0);
});

test('开关开启 + 没有 ownerQQ：不发（宁可漏发也不发错人）', async () => {
  const h = harness({ cfg: { butler: { qqNotifyP0: true } }, pending: PENDING });
  await h.flush();
  assert.equal(h.calls.length, 0);
  assert.equal(h.read('notify-pending.json').sentAt, null);
});

test('常态：发到 private:<ownerQQ> 原文，写 sent 账本与 pending.sentAt，并留日志', async () => {
  const h = harness({ pending: PENDING });
  await h.flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].target, 'private:10001');
  assert.equal(h.calls[0].text, '⚠️【管家】P0 告警');
  const sent = h.read('notify-sent.json');
  assert.ok(sent['bridge-crash'] > 0 && sent['disk-full'] > 0);
  assert.ok(Date.parse(h.read('notify-pending.json').sentAt) > 0);
  assert.ok(h.logs.some((l) => l.includes('[butler] QQ P0 兜底通知已发送（2 项）')));
});

test('24h 去重：同批 id 昨天已发过 → 今天不再发，只补 sentAt', async () => {
  const old = Date.now() - 23 * 3600 * 1000;
  const h = harness({ pending: PENDING, sent: { 'bridge-crash': old, 'disk-full': old } });
  await h.flush();
  assert.equal(h.calls.length, 0);
  assert.ok(Date.parse(h.read('notify-pending.json').sentAt) > 0);
});

test('24h 过期：只发新 id 对应批次（有任一新鲜就整条发）', async () => {
  const old = Date.now() - 25 * 3600 * 1000;
  const h = harness({ pending: PENDING, sent: { 'bridge-crash': old, 'disk-full': old } });
  await h.flush();
  assert.equal(h.calls.length, 1);
  const sent = h.read('notify-sent.json');
  assert.ok(Date.now() - sent['bridge-crash'] < 60 * 1000);
});

test('发送失败（返回 false）：不标 sentAt、不写 sent，等下次再试', async () => {
  const h = harness({ pending: PENDING, sendResult: false });
  await h.flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.read('notify-pending.json').sentAt, null);
  assert.equal(h.read('notify-sent.json'), null);
});

test('发送抛错：吞掉异常只留日志，不标 sentAt', async () => {
  const h = harness({ pending: PENDING, throwOnSend: true });
  await h.flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.read('notify-pending.json').sentAt, null);
  assert.ok(h.logs.some((l) => l.includes('[butler] QQ 兜底通知失败：boom')));
});

test('已标 sentAt 的 pending：幂等不再发', async () => {
  const h = harness({ pending: { ...PENDING, sentAt: '2026-12-18T01:00:00.000Z' } });
  await h.flush();
  assert.equal(h.calls.length, 0);
});