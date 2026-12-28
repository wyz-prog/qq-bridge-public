// A2 外发执行器回归（2026-12-06）：dm / upload / publish / comment。
//
// 守四件事：
//   ① 走 OneBot 对应接口，且真正 await 到平台结果（不假装成功）；
//   ② 执行前过 egress guard 与现有策略（egress 配置关闭 / 内容命中 / 缺字段都要拒）；
//   ③ 审计落 autonomous audit + egress audit；
//   ④ 平台没有对应接口时 fail-closed，明确报不支持（generic provider 没有 Qzone 接口）。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createEgressExecutors } from '../src/autonomous/autonomous-egress-exec-lib.js';
import { A2Runner } from '../src/autonomous/autonomous-a2-exec-lib.js';
import { executeAction } from '../src/autonomous/autonomous-exec-lib.js';
import { resolvePolicyConfig, actionIntrusiveness } from '../src/autonomous/autonomous-policy-lib.js';
import { createKillSwitch } from '../src/autonomous/autonomous-kill-lib.js';
import { readAudit } from '../src/autonomous/autonomous-audit-lib.js';
import { readEgressAudit, latestRecallable, takeBack } from '../src/egress-guard-lib.js';

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-egress-'));
  fs.mkdirSync(path.join(root, 'playground'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  return root;
}

function makeCfg(root, { provider = 'snowluma', egress = {} } = {}) {
  return {
    onebotProvider: provider,
    autonomous: {
      enabled: true,
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      egress: { dm: true, upload: true, publish: true, comment: true, publishUgcRight: 64, uploadAllowExt: ['.txt', '.md', '.png'], ...egress }
    },
    egress: { enabled: true }
  };
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}');
    calls.push({ url: String(url), body, headers: opts.headers || {} });
    const r = handler(String(url), body) || {};
    return {
      ok: r.ok !== false,
      status: r.status ?? 200,
      json: async () => r.body ?? { status: 'ok', retcode: 0, data: {} }
    };
  };
  fn.calls = calls;
  return fn;
}

function okOneBot(data = {}) {
  return { body: { status: 'ok', retcode: 0, data } };
}

async function call({ root, cfg, execs, intent, presence = { state: 'PRESENT' }, at = Date.now() }) {
  const stateDir = path.join(root, 'state');
  const kill = createKillSwitch(cfg, { stateDir });
  return executeAction({
    intent,
    cfg: resolvePolicyConfig(cfg),
    stateDir,
    kill,
    at,
    executors: execs,
    presence
  });
}

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`✔ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`✘ ${name}\n  ${String(e?.message ?? e)}`);
  }
}

console.log('[A2 外发执行器]');

await test('dm：走 send_private_msg、审计、撤回窗口', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const fetchImpl = fakeFetch(() => okOneBot({ message_id: 'm-dm-1' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'dm', target: '123456789', to: '123456789', content: '你好，今天过得怎么样' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'ok');
  assert.equal(r.meta.messageId, 'm-dm-1');
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].url, /\/send_private_msg$/);
  assert.equal(fetchImpl.calls[0].body.user_id, 123456789);
  assert.equal(fetchImpl.calls[0].body.message[0].data.text, intent.content);
  assert.equal(fetchImpl.calls[0].headers.authorization, 'Bearer t');
  const egress = readEgressAudit(stateDir, { limit: 5 }).at(-1);
  assert.equal(egress.action, 'dm');
  assert.equal(egress.verdict, 'allow');
  const hit = latestRecallable(stateDir, { target: '<qq-id>', channel: 'qq' });
  assert.equal(hit.found, true);
  assert.equal(hit.messageId, 'm-dm-1');
  assert.ok(readAudit(stateDir).some((x) => x.event === 'EXECUTE' && x.detail?.action === 'dm'));
  fs.rmSync(root, { recursive: true, force: true });
});

await test('dm：内容命中聊天记录原文 → 拦下，不发请求', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const fetchImpl = fakeFetch(() => okOneBot({ message_id: 'should-not-send' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = {
    action: 'dm', target: '123456789', to: '123456789',
    content: '聊天记录\n小明：今天去吗\n小红：去吧\n小刚：我也去'
  };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /出口检查拦截/);
  assert.equal(fetchImpl.calls.length, 0);
  const egress = readEgressAudit(stateDir, { limit: 5 }).at(-1);
  assert.equal(egress.action, 'dm');
  assert.equal(egress.verdict, 'block');
  fs.rmSync(root, { recursive: true, force: true });
});

await test('dm：egress 配置关闭 → 策略拒，不发请求', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root, { egress: { dm: false } });
  const stateDir = path.join(root, 'state');
  const fetchImpl = fakeFetch(() => okOneBot({ message_id: 'nope' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'dm', target: '123456789', to: '123456789', content: '你好' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'denied');
  assert.match(r.reason, /egress 动作默认禁止：dm/);
  assert.equal(fetchImpl.calls.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

await test('dm：动作是安静档，在场也可执行', async () => {
  assert.equal(actionIntrusiveness('dm'), 'quiet');
  assert.equal(actionIntrusiveness('publish'), 'quiet');
  assert.equal(actionIntrusiveness('comment'), 'quiet');
  assert.equal(actionIntrusiveness('upload'), 'quiet');
});

await test('upload：走 upload_private_file、文件名审计、无 message_id 不伪造撤回', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const file = path.join(root, 'playground', 'note.txt');
  fs.writeFileSync(file, '这是一份正常的笔记，今天天气不错。', 'utf8');
  const fetchImpl = fakeFetch(() => okOneBot({ file_id: 'f-1' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'upload', target: file, to: '223456789', fileName: 'note.txt' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'ok');
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].url, /\/upload_private_file$/);
  assert.equal(fetchImpl.calls[0].body.user_id, 223456789);
  assert.equal(fetchImpl.calls[0].body.file, file);
  assert.equal(fetchImpl.calls[0].body.name, 'note.txt');
  const egress = readEgressAudit(stateDir, { limit: 5 }).at(-1);
  assert.equal(egress.action, 'upload');
  assert.equal(egress.verdict, 'allow');
  assert.equal(latestRecallable(stateDir, { target: '<qq-id>', channel: 'qq' }).found, false);
  fs.rmSync(root, { recursive: true, force: true });
});

await test('upload：文本文件内容命中聊天记录 → 拦下，不发请求', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const file = path.join(root, 'playground', 'note.md');
  fs.writeFileSync(file, '聊天记录\n小明：今天去吗\n小红：去吧\n小刚：我也去', 'utf8');
  const fetchImpl = fakeFetch(() => okOneBot({ file_id: 'nope' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'upload', target: file, to: '223456789', fileName: 'note.md' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /文件内容含隐私/);
  assert.equal(fetchImpl.calls.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

await test('upload：图片没有 OCR 文本 → 拦下；给了干净 OCR 才放', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const img = path.join(root, 'playground', 'shot.png');
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const fetchImpl = fakeFetch(() => okOneBot({ file_id: 'f-img' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });

  const blocked = await call({ root, cfg, execs, intent: { action: 'upload', target: img, to: '223456789', fileName: 'shot.png' } });
  assert.equal(blocked.outcome, 'failed');
  assert.match(blocked.reason, /截图|OCR/);
  assert.equal(fetchImpl.calls.length, 0);

  const allowed = await call({ root, cfg, execs, intent: { action: 'upload', target: img, to: '223456789', fileName: 'shot.png', ocrText: '一张干净的风景图' } });
  assert.equal(allowed.outcome, 'ok');
  assert.equal(fetchImpl.calls.length, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

await test('publish：走 send_qzone_msg、默认仅自己可见、tid 记撤回窗口', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const fetchImpl = fakeFetch(() => okOneBot({ tid: 'tid-123', time: 123 }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'publish', target: 'qzone', content: '今天天气不错' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'ok');
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].url, /\/send_qzone_msg$/);
  assert.equal(fetchImpl.calls[0].body.content, '今天天气不错');
  assert.equal(fetchImpl.calls[0].body.ugc_right, 64);
  const egress = readEgressAudit(stateDir, { limit: 5 }).at(-1);
  assert.equal(egress.action, 'publish');
  assert.equal(egress.verdict, 'allow');
  const hit = latestRecallable(stateDir, { target: 'qzone', channel: 'qzone' });
  assert.equal(hit.found, true);
  assert.equal(hit.messageId, 'tid-123');
  fs.rmSync(root, { recursive: true, force: true });
});

await test('publish：generic provider 没有 Qzone 接口 → fail-closed 明确报不支持', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root, { provider: 'generic' });
  const stateDir = path.join(root, 'state');
  const fetchImpl = fakeFetch(() => okOneBot({ tid: 'should-not-send' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'publish', target: 'qzone', content: '今天天气不错' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /平台不支持 publish/);
  assert.equal(fetchImpl.calls.length, 0);
  const egress = readEgressAudit(stateDir, { limit: 5 }).at(-1);
  assert.equal(egress.action, 'publish');
  assert.equal(egress.verdict, 'block');
  assert.match(egress.reason, /unsupported/);
  fs.rmSync(root, { recursive: true, force: true });
});

await test('comment：走 comment_qzone、审计', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const fetchImpl = fakeFetch(() => okOneBot({ comment_id: 'c-1' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'comment', target: 'tid-123', tid: 'tid-123', targetUin: '<qq-id>', content: '说得好' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'ok');
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].url, /\/comment_qzone$/);
  assert.equal(fetchImpl.calls[0].body.tid, 'tid-123');
  assert.equal(fetchImpl.calls[0].body.target_uin, <qq-id>);
  assert.equal(fetchImpl.calls[0].body.content, '说得好');
  const egress = readEgressAudit(stateDir, { limit: 5 }).at(-1);
  assert.equal(egress.action, 'comment');
  assert.equal(egress.verdict, 'allow');
  fs.rmSync(root, { recursive: true, force: true });
});

await test('comment：缺 tid → 策略 fail-closed，不发请求', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const fetchImpl = fakeFetch(() => okOneBot({ comment_id: 'nope' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'comment', targetUin: '<qq-id>', content: '说得好' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'denied');
  assert.match(r.reason, /comment 缺少说说 tid/);
  assert.equal(fetchImpl.calls.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

await test('A2Runner.runEgressOnce：走 executeAction 的冻结/策略/审计链', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  let called = 0;
  const runner = new A2Runner({
    root,
    cfg,
    executors: {
      dm: async ({ intent }) => {
        called += 1;
        return { target: intent.to, meta: { messageId: 'm-runner' } };
      }
    }
  });
  const r = await runner.runEgressOnce({ action: 'dm', to: '423456789', content: '你好' });
  assert.equal(r.execution.outcome, 'ok');
  assert.equal(r.execution.meta.messageId, 'm-runner');
  assert.equal(called, 1);
  assert.ok(r.events.includes('EXECUTE'));
  fs.rmSync(root, { recursive: true, force: true });
});

await test('A2Runner.runEgressOnce：冻结态 → frozen，不调用执行器', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  let called = 0;
  const runner = new A2Runner({
    root,
    cfg,
    executors: { dm: async () => { called += 1; return { target: 'x' }; } }
  });
  runner.kill.freeze({ stateDir: path.join(root, 'state'), at: Date.now() });
  const r = await runner.runEgressOnce({ action: 'dm', to: '423456789', content: '你好' });
  assert.equal(r.execution.outcome, 'frozen');
  assert.equal(called, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

await test('撤回：dm 的 recall 窗口能交给 takeBack', async () => {
  const root = mkRoot();
  const cfg = makeCfg(root);
  const stateDir = path.join(root, 'state');
  const fetchImpl = fakeFetch(() => okOneBot({ message_id: 'm-take-back' }));
  const execs = createEgressExecutors({ cfg, stateDir, auth: { baseUrl: 'http://fake.local', token: 't' }, fetchImpl });
  const intent = { action: 'dm', target: '323456789', to: '323456789', content: '这条会被撤回' };
  const r = await call({ root, cfg, execs, intent });
  assert.equal(r.outcome, 'ok');
  const hit = latestRecallable(stateDir, { target: '<qq-id>', channel: 'qq' });
  assert.equal(hit.found, true);
  const tb = await takeBack(stateDir, { messageId: hit.messageId, unsend: async () => {} });
  assert.equal(tb.ok, true);
  fs.rmSync(root, { recursive: true, force: true });
});

console.log(`\nA2 外发执行器：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
