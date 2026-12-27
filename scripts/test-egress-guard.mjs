// 统一出口检查回归（2026-12-06）。
//
// 覆盖：凭据/密钥、本机路径、聊天记录原文、截图、手机号/地址/账号、内网、
// 审计（不落原文）、短撤回窗口、急停；以及「正常分享不该被误拦」的反向用例。
//
// 复用口径：文本主体走 outbound-guard.sanitizeOutbound，本测试同时钉住
// 「已有能力没被改坏」与「新增四类缺口确实被补上」。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveEgressConfig, egressPaths, guardEgress, scanEgressText,
  detectChatTranscript, redactAddress, redactAccount,
  openRecallWindow, recallStatus, takeBack, readEgressAudit,
  latestRecallable, egressKillSwitch
} from '../src/egress-guard-lib.js';

const T = Date.parse('2026-12-06T10:00:00+08:00');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'egress-test-'));
}

function guard(dir, text, opts = {}) {
  return guardEgress(dir, { text, who: '小吉', target: 'u1', channel: 'qq', at: T, ...opts });
}

test('① 凭据/密钥：打码，不整条丢', () => {
  const dir = tmp();
  const r = guard(dir, '配置里的 token=abcdef123456 别发出去');
  assert.equal(r.ok, true);
  assert.equal(r.verdict, 'redact');
  assert.ok(!r.text.includes('abcdef123456'));
  assert.match(r.text, /token=/);
  assert.ok(r.hits.some((h) => h.kind === '凭据'));

  const r2 = guard(dir, '我的 key 是 sk-abcdefghijklmnopqrstuvwxyz123456');
  assert.ok(!r2.text.includes('sk-abcdefghijklmnopqrstuvwxyz123456'));
  assert.match(r2.text, /\*\*\*/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('② 本机绝对路径：改写成 [本地文件]，话还能读', () => {
  const dir = tmp();
  const r = guard(dir, '我记在 /srv/\qq-bridge\\config.json 里了');
  assert.equal(r.ok, true);
  assert.ok(!r.text.includes('/srv/\qq-bridge'));
  assert.match(r.text, /\[本地文件\]/);
  assert.ok(r.hits.some((h) => h.kind === '路径'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('③ 聊天记录原文：整段导出拦下', () => {
  const dir = tmp();
  const transcript = [
    '小明：今天下午三点在楼下集合，一起去看看那家新开的店吧',
    '小红：可以啊，我正好也想买点东西，顺便把上次借的书还了',
    '小刚：那我也去，我把车停在门口等你们'
  ].join('\n');
  assert.equal(detectChatTranscript(transcript, { cfg: {} }).hit, true);
  const r = guard(dir, transcript);
  assert.equal(r.ok, false);
  assert.equal(r.blocked, true);
  assert.equal(r.reason, 'chat-transcript');
  assert.equal(r.text, '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('④ 正常分享不被误拦：单行转述、常见标签都不算聊天记录', () => {
  const dir = tmp();
  const cases = [
    '今天看了个视频，UP 主说：注意安全，别熬夜',
    '注意：带伞\n提示：早点睡\n建议：别熬夜',
    '我在长沙，这边今天下雨'
  ];
  for (const text of cases) {
    const r = guard(dir, text);
    assert.equal(r.ok, true, `误拦：${text}`);
    assert.equal(r.blocked, false, `误拦：${text}`);
    assert.equal(r.text, text, `被改写：${text}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑤ 手机号/地址/账号：打码', () => {
  const dir = tmp();
  const phone = guard(dir, '他电话 13812345678，你记一下');
  assert.ok(!phone.text.includes('13812345678'));
  assert.match(phone.text, /\*\*\*/);

  const addr = guard(dir, '我家在湖南省长沙市岳麓区麓山南路932号');
  assert.ok(!addr.text.includes('麓山南路932号'));
  assert.match(addr.text, /\[地址\]/);

  const acc = guard(dir, '他QQ 12345678，微信 abcdefg');
  assert.ok(!acc.text.includes('12345678'));
  assert.ok(!acc.text.includes('abcdefg'));
  assert.match(acc.text, /QQ \*\*\*/);
  assert.match(acc.text, /微信 \*\*\*/);

  // 反向：只有城市、普通关键词不算
  assert.equal(redactAddress('我在长沙，这边今天下雨').count, 0);
  assert.equal(redactAccount('QQ 音乐挺好用，账号设置里看看').count, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑥ 截图：没有 OCR 文本就核验不了，拦；OCR 干净才放', () => {
  const dir = tmp();
  const noOcr = guard(dir, '', { attachments: [{ kind: 'image', source: 'screenshot' }] });
  assert.equal(noOcr.ok, false);
  assert.equal(noOcr.reason, '图片缺少 OCR 文本（截图/图片不能局部打码）');

  const clean = guard(dir, '', { attachments: [{ kind: 'image', source: 'screenshot', ocrText: '今天天气不错' }] });
  assert.equal(clean.ok, true);

  const dirty = guard(dir, '', { attachments: [{ kind: 'image', source: 'screenshot', ocrText: '他电话 13812345678' }] });
  assert.equal(dirty.ok, false);
  assert.equal(dirty.reason, '图片 OCR 含隐私（图片不能局部打码）');

  const badName = guard(dir, '', { attachments: [{ kind: 'file', name: 'C:\\secret\\客户名单.xlsx' }] });
  assert.equal(badName.ok, false);
  assert.ok(!JSON.stringify(badName.audit).includes('客户名单.xlsx'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑦ 审计：谁、目标、时间、摘要都有；原文与敏感值不落盘', () => {
  const dir = tmp();
  guard(dir, '他电话 13812345678，别说出去');
  const rows = readEgressAudit(dir, { limit: 5 });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.who, '小吉');
  assert.equal(row.target, 'u1');
  assert.equal(row.at, T);
  assert.equal(row.verdict, 'redact');
  assert.ok(row.summary.includes('***'));
  assert.ok(!JSON.stringify(row).includes('13812345678'));

  // 拦截的条目连摘要都不落原文
  const transcript = '小明：今天下午三点在楼下集合，一起去看看那家新开的店吧\n小红：可以啊，我正好也想买点东西\n小刚：那我也去，我把车停在门口';
  guard(dir, transcript);
  const blocked = readEgressAudit(dir, { limit: 5 }).pop();
  assert.equal(blocked.verdict, 'block');
  assert.equal(blocked.summary, '');
  assert.ok(!JSON.stringify(blocked).includes('下午三点在楼下集合'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑧ 急停：冻结后一律拦，解冻后恢复', () => {
  const dir = tmp();
  const kill = egressKillSwitch(dir, {});
  assert.equal(kill.freeze({ at: T, stateDir: dir }), true);
  const frozen = guard(dir, '今天天气不错', { kill });
  assert.equal(frozen.ok, false);
  assert.equal(frozen.reason, 'kill-switch');
  assert.equal(kill.unfreeze({ at: T + 1000, stateDir: dir }), true);
  const back = guard(dir, '今天天气不错', { kill });
  assert.equal(back.ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑨ 短撤回窗口：窗口内可撤回，过期/撤回后不可', async () => {
  const dir = tmp();
  const w = openRecallWindow(dir, { messageId: 'm1', target: 'u1', channel: 'qq', at: T });
  assert.equal(w.ok, true);
  assert.equal(w.until, T + 120000);
  assert.equal(recallStatus(dir, { messageId: 'm1', at: T + 60000 }).canRecall, true);

  let called = 0;
  const done = await takeBack(dir, { messageId: 'm1', at: T + 60000, unsend: async () => { called++; } });
  assert.equal(done.ok, true);
  assert.equal(called, 1);
  assert.equal(recallStatus(dir, { messageId: 'm1', at: T + 61000 }).reason, 'already-recalled');

  openRecallWindow(dir, { messageId: 'm2', at: T });
  assert.equal(recallStatus(dir, { messageId: 'm2', at: T + 120001 }).reason, 'window-expired');

  // 「撤回」要找这个会话最近一条还在窗口内的
  openRecallWindow(dir, { messageId: 'm3', target: 'u9', channel: 'qq', at: T });
  const latest = latestRecallable(dir, { target: 'u9', channel: 'qq', at: T + 1000 });
  assert.equal(latest.found, true);
  assert.equal(latest.messageId, 'm3');
  assert.equal(latestRecallable(dir, { target: 'u9', channel: 'qq', at: T + 120001 }).found, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑩ 正常内容不被改坏（避免过度拦截）', () => {
  const dir = tmp();
  const normal = [
    '今天吃了两碗白饭，好撑',
    '订单号 123456789012345',
    '11-03 那天画了张看月亮，132 万赞',
    '这个模型 4.7-flash 挺快',
    '三点了，我先去睡',
    '1.8 GB 显存'
  ];
  for (const text of normal) {
    const r = guard(dir, text);
    assert.equal(r.ok, true, `误拦：${text}`);
    assert.equal(r.text, text, `被改写：${text} → ${r.text}`);
    assert.equal(r.verdict, 'allow');
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑪ 混合内容：能改的改，改完仍然安全才放', () => {
  const dir = tmp();
  const r = guard(dir, '我记在 /srv/\notes\\日记.md，电话 13812345678');
  assert.equal(r.ok, true);
  assert.equal(r.verdict, 'redact');
  assert.ok(!r.text.includes('/srv/\notes'));
  assert.ok(!r.text.includes('13812345678'));
  assert.match(r.text, /\[本地文件\]/);
  assert.match(r.text, /\*\*\*/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑫ 配置可关时只审计不拦（保留回滚路径）', () => {
  const dir = tmp();
  const r = guard(dir, '他电话 13812345678', { cfg: { egress: { enabled: false } } });
  assert.equal(r.ok, true);
  assert.equal(r.text, '他电话 13812345678');
  const row = readEgressAudit(dir, { limit: 1 })[0];
  assert.equal(row.reason, 'guard-disabled');
  assert.equal(resolveEgressConfig({ egress: { enabled: false } }).enabled, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
