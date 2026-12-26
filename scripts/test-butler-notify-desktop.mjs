// 管家 P0 对外通知（scripts/butler-notify.mjs）直测（2026-12-18）—— node --test scripts/test-butler-notify-desktop.mjs
//
// 背景：2026-12-18 老大定「别发我 QQ 上，就在电脑上的弹窗提醒吧」。
// 管家原来只有 QQ 兜底（写 notify-pending 等桥发），本轮新增桌面弹窗通道
// （管家直接调 scripts/remind-toast.ps1，不依赖桥在线），两条通道各有 24h 账本。
// 这里用注入的 toast 桩 + 临时目录把开关、去重、失败重试、两路并存全钉死。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createButlerNotify, showDesktopToast } from './butler-notify.mjs';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'butler-notify2-'));

function harness({ butler = { desktopNotifyP0: true }, l3 = [], dryRun = false, toastResult = true, toastThrows = false, now = 1_700_000_000_000 } = {}) {
  const dir = mk();
  const paths = {
    pending: path.join(dir, 'notify-pending.json'),
    sent: path.join(dir, 'notify-sent.json'),
    desktopSent: path.join(dir, 'notify-desktop-sent.json'),
  };
  const toastCalls = [];
  const n = createButlerNotify({
    pendingPath: paths.pending,
    sentPath: paths.sent,
    desktopSentPath: paths.desktopSent,
    toastScript: path.join('scripts', 'remind-toast.ps1'),
    readJson: (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } },
    writeJson: (p, obj) => fs.writeFileSync(p, JSON.stringify(obj), 'utf8'),
    iso: () => new Date(now).toISOString(),
    now: () => now,
    dryRun,
    toast: (title, body) => {
      toastCalls.push({ title, body });
      if (toastThrows) throw new Error('toast boom');
      return toastResult;
    },
  });
  const read = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
  return { n, paths, toastCalls, read, run: () => n.prepareNotification(butler, l3) };
}

const P0A = { id: 'bridge-crash', severity: 'P0', title: '桥接挂了', impact: 'QQ 收不到消息' };
const P0B = { id: 'disk-full', severity: 'P0', title: '磁盘满', impact: '写不进状态' };
const P1 = { id: 'minor', severity: 'P1', title: '小事', impact: '无' };

test('两条通道都关：不发、不写文件', () => {
  const h = harness({ butler: {}, l3: [P0A] });
  const r = h.run();
  assert.equal(r.enabled, false);
  assert.equal(r.reason, '默认关闭');
  assert.equal(h.toastCalls.length, 0);
  assert.equal(h.read(h.paths.pending), null);
  assert.equal(h.read(h.paths.desktopSent), null);
});

test('dry-run：不弹也不写', () => {
  const h = harness({ dryRun: true, l3: [P0A] });
  const r = h.run();
  assert.equal(r.enabled, false);
  assert.equal(r.reason, 'dry-run');
  assert.equal(h.toastCalls.length, 0);
});

test('桌面开但没有 P0：不弹', () => {
  const h = harness({ l3: [P1] });
  const r = h.run();
  assert.equal(r.enabled, true);
  assert.equal(r.reason, '无 P0 项，不推送');
  assert.equal(h.toastCalls.length, 0);
});

test('桌面开 + 有 P0：弹一次窗（标题/正文含条数与标题），记桌面账本', () => {
  const h = harness({ l3: [P0A, P1, P0B] });
  const r = h.run();
  assert.equal(h.toastCalls.length, 1);
  assert.equal(h.toastCalls[0].title, '管家 P0 告警');
  assert.equal(h.toastCalls[0].body, '2 项急需处理：桥接挂了；磁盘满');
  assert.ok(r.reason.includes('已弹桌面提醒，2 项 P0'));
  const sent = h.read(h.paths.desktopSent);
  assert.equal(sent['bridge-crash'], 1_700_000_000_000);
  assert.equal(sent['disk-full'], 1_700_000_000_000);
  assert.equal(h.read(h.paths.pending), null); // 没开 QQ 就不写 QQ 待发
});

test('桌面 24h 去重：同批 P0 已提醒过就不再弹', () => {
  const dir = mk();
  const now = 1_700_000_000_000;
  fs.writeFileSync(path.join(dir, 'notify-desktop-sent.json'), JSON.stringify({ 'bridge-crash': now - 23 * 3600 * 1000 }));
  const toastCalls = [];
  const n = createButlerNotify({
    pendingPath: path.join(dir, 'p.json'), sentPath: path.join(dir, 's.json'), desktopSentPath: path.join(dir, 'notify-desktop-sent.json'),
    readJson: (p, f) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return f; } },
    writeJson: (p, o) => fs.writeFileSync(p, JSON.stringify(o), 'utf8'),
    iso: () => new Date(now).toISOString(), now: () => now, toast: (t, b) => { toastCalls.push([t, b]); return true; },
  });
  const r = n.prepareNotification({ desktopNotifyP0: true }, [{ id: 'bridge-crash', severity: 'P0', title: '桥接挂了', impact: 'x' }]);
  assert.equal(toastCalls.length, 0);
  assert.ok(r.reason.includes('24h 内已提醒过'));
});

test('桌面 24h 过期：只弹新鲜的那条，旧 id 保留原时间戳', () => {
  const dir = mk();
  const now = 1_700_000_000_000;
  const old = now - 23 * 3600 * 1000; // 23h 前提醒过 → 仍在去重窗口
  fs.writeFileSync(path.join(dir, 'notify-desktop-sent.json'), JSON.stringify({ 'bridge-crash': old }));
  const toastCalls = [];
  const n = createButlerNotify({
    pendingPath: path.join(dir, 'p.json'), sentPath: path.join(dir, 's.json'), desktopSentPath: path.join(dir, 'notify-desktop-sent.json'),
    readJson: (p, f) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return f; } },
    writeJson: (p, o) => fs.writeFileSync(p, JSON.stringify(o), 'utf8'),
    iso: () => new Date(now).toISOString(), now: () => now, toast: (t, b) => { toastCalls.push(b); return true; },
  });
  const r = n.prepareNotification({ desktopNotifyP0: true }, [
    { id: 'bridge-crash', severity: 'P0', title: '桥接挂了', impact: 'x' },
    { id: 'disk-full', severity: 'P0', title: '磁盘满', impact: 'y' },
  ]);
  assert.equal(toastCalls.length, 1);
  assert.ok(toastCalls[0].includes('磁盘满') && !toastCalls[0].includes('桥接挂了'));
  assert.ok(r.reason.includes('1 项 P0'));
  const sent = JSON.parse(fs.readFileSync(path.join(dir, 'notify-desktop-sent.json'), 'utf8'));
  assert.equal(sent['bridge-crash'], old);
  assert.equal(sent['disk-full'], now);
});

test('弹窗失败（返回 false / 抛错）：不记已发，下次重试', () => {
  for (const opts of [{ toastResult: false }, { toastThrows: true }]) {
    const h = harness({ l3: [P0A], ...opts });
    const r = h.run();
    assert.equal(h.toastCalls.length, 1);
    assert.ok(r.reason.includes('桌面弹窗失败'));
    assert.equal(h.read(h.paths.desktopSent), null);
  }
});

test('QQ 通道照旧可用：写 pending，不动桌面账本', () => {
  const h = harness({ butler: { qqNotifyP0: true }, l3: [P0A] });
  const r = h.run();
  assert.equal(h.toastCalls.length, 0);
  assert.ok(r.reason.includes('已写待发标记，1 项 P0'));
  const pending = h.read(h.paths.pending);
  assert.deepEqual(pending.ids, ['bridge-crash']);
  assert.equal(pending.sentAt, null);
  assert.ok(pending.text.startsWith('⚠️【管家】1 项急需处理'));
  assert.ok(pending.text.includes('1. 桥接挂了 → QQ 收不到消息'));
  assert.ok(pending.text.includes('明细：state/butler/latest.md'));
  assert.equal(h.read(h.paths.desktopSent), null);
});

test('两路同开：QQ 写 pending 且桌面也弹，账本各记各的', () => {
  const h = harness({ butler: { qqNotifyP0: true, desktopNotifyP0: true }, l3: [P0A] });
  const r = h.run();
  assert.equal(h.toastCalls.length, 1);
  assert.deepEqual(h.read(h.paths.pending).ids, ['bridge-crash']);
  assert.equal(h.read(h.paths.desktopSent)['bridge-crash'], 1_700_000_000_000);
  assert.ok(r.reason.includes('已写待发标记') && r.reason.includes('已弹桌面提醒'));
});

test('正文截断：标题很长时 body 不超过 200 字', () => {
  const long = Array.from({ length: 8 }, (_, i) => ({ id: 'p' + i, severity: 'P0', title: '很长的标题'.repeat(20) + i, impact: 'x' }));
  const h = harness({ l3: long });
  h.run();
  assert.ok(h.toastCalls[0].body.length <= 200);
});

test('showDesktopToast：脚本不存在/路径非法时返回 false 而不抛', () => {
  const r = showDesktopToast(path.join(mk(), 'no-such-toast.ps1'), 't', 'b');
  assert.equal(r, false);
});