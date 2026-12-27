#!/usr/bin/env node
// her-qq-send 出站收口回归（2026-12-21）：私聊纯文本先走桥接统一记账链，兜底直打。
//
// 现场根因：插件出口原来直打 OneBot 3000，绕过桥接 /api/socialV2/send-message，
// 自己说过的话不回写 recentMessages、不占冷却/额度/去重 → 上下文缺事实重启旧话题、
// 直打路径重复漏发。收口后：纯文本走统一链（桥接记账/去重/一张嘴/回写）；
// 业务闸拒绝不回退（不绕过闸门）；通道不可达才回退直打；含图片段仍直打。
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'egress-'));
const cfg = join(dir, 'config.json');
const state = join(dir, 'state');
mkdirSync(state, { recursive: true });
writeFileSync(cfg, JSON.stringify({ ownerQQ: <qq-id>, consolePort: 3100, snowluma: { httpUrl: 'http://127.0.0.1:3000' } }));
writeFileSync(join(state, 'identity-token.json'), JSON.stringify({ token: 'a'.repeat(64) }));

// 被测插件不在本仓（在 DSH 插件目录），所以先探活：本机没装就 SKIP。
// 不 SKIP 的代价：CI/别的机器上这个 import 直接抛，红得跟产品缺陷一样 —— 环境缺失不是产品缺陷。
// 路径不写死盘符：`/agent-data/.dsh` 在 Windows 上按当前盘根解析、在 Linux 上就是根下那份；
// 想指到别处用 DSH_ROOT 覆盖。把盘符写进代码会被 fixture-hostpath 闸判红（测试要能在 Linux runner 跑）。
const DSH_ROOT = process.env.DSH_ROOT ?? '/agent-data/.dsh';
const PLUGIN = pathToFileURL(join(DSH_ROOT, 'plugins', 'her-qq-send', 'lib', 'index.js')).href;
let mod;
try {
  mod = await import(PLUGIN);
} catch (error) {
  console.log(`SKIP 本机没有 her-qq-send 插件（${PLUGIN}）：${error.code ?? error.message}`);
  console.log('\n插件出站收口：SKIP（环境缺失，不是失败）');
  process.exit(0);
}

let calls = [];
const mockFetch = (handler) => {
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    return handler(String(url), init);
  };
};
const okBridge = { ok: true, json: async () => ({ ok: true, sent: 1 }) };
const denyBridge = { ok: true, json: async () => ({ ok: false, error: '这一小时说得够多了' }) };
const okOneBot = { ok: true, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 123 } }) };

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`  ✓ ${name}`); } catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); } };

await t('1. 纯文本走桥接统一链成功，不回退直打', async () => {
  calls = []; mockFetch(() => okBridge);
  const r = await mod.sendPrivate([mod.textSegment('在画呢，别催')], { configPath: cfg, stateDir: state, to: <qq-id> });
  assert.equal(r.via, 'bridge');
  assert.equal(calls.length, 1, '只调一次统一链，没直打 OneBot');
  assert.match(calls[0].url, /3100\/api\/socialV2\/send-message/);
});

await t('2. 统一链业务拒绝（额度）→ 抛错且不回退直打', async () => {
  calls = []; mockFetch(() => denyBridge);
  await assert.rejects(() => mod.sendPrivate([mod.textSegment('再说一句')], { configPath: cfg, stateDir: state, to: <qq-id> }), /桥接统一通道拦下/);
  assert.equal(calls.length, 1, '业务拒绝不回退，OneBot 不被调');
});

await t('3. 统一链不可达 → 回退直打兜底', async () => {
  calls = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes('3100')) throw new Error('connect ECONNREFUSED 3100');
    calls.push({ url: String(url), init: {} });
    return okOneBot;
  };
  const r = await mod.sendPrivate([mod.textSegment('兜底一句')], { configPath: cfg, stateDir: state, to: <qq-id> });
  assert.equal(r.via, 'qq');
  assert.equal(r.messageId, 123);
  assert.equal(calls.filter((c) => /3000\/send_private_msg/.test(c.url)).length, 1, '回退直打只调一次 OneBot（重复直打＝给真人发两遍，必须拦住）');
});

await t('4. 含图片段 → 不碰统一链，直接直打，并回流记账', async () => {
  calls = []; mockFetch(() => okOneBot);
  const img = mod.imageSegment(new Uint8Array([1, 2, 3]));
  const r = await mod.sendPrivate([mod.textSegment('看图'), img], { configPath: cfg, stateDir: state, to: <qq-id> });
  assert.equal(r.via, 'qq');
  // 一次直打 OneBot + 一次回流 sent-ack
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /3000\/send_private_msg/);
  const ack = calls.find((c) => /3100\/api\/socialV2\/sent-ack/.test(c.url));
  assert.ok(ack, '直打成功后回流 sent-ack');
  assert.match(ack.init.headers['x-agent-token'], /^[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse(ack.init.body), { key: 'private:<qq-id>', messages: ['看图'] });
});

await t('5. 统一链 200 但非 JSON/空 body → 不判成功，回退直打', async () => {
  calls = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes('3100')) return { status: 200, ok: true, json: async () => { throw new Error('not json'); } };
    calls.push({ url: String(url), init: {} });
    return okOneBot;
  };
  const r = await mod.sendPrivate([mod.textSegment('空响应一句')], { configPath: cfg, stateDir: state, to: <qq-id> });
  assert.equal(r.via, 'qq');
  assert.equal(r.messageId, 123);
  assert.equal(calls.filter((c) => /3000\/send_private_msg/.test(c.url)).length, 1, '回退直打只调一次 OneBot，没误报成功');
});

await t('6. 统一链 502 空 body → 通道故障，回退直打', async () => {
  calls = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes('3100')) return { status: 502, ok: false, json: async () => null };
    calls.push({ url: String(url), init: {} });
    return okOneBot;
  };
  const r = await mod.sendPrivate([mod.textSegment('网关抖动一句')], { configPath: cfg, stateDir: state, to: <qq-id> });
  assert.equal(r.via, 'qq');
  assert.equal(calls.filter((c) => /3000\/send_private_msg/.test(c.url)).length, 1, '回退直打只调一次 OneBot');
});

await t('7. 统一链 500 + ok:false → 业务拒绝，不回退直打', async () => {
  calls = []; mockFetch(() => ({ status: 500, ok: false, json: async () => ({ ok: false, error: '内部错' }) }));
  await assert.rejects(() => mod.sendPrivate([mod.textSegment('被拒一句')], { configPath: cfg, stateDir: state, to: <qq-id> }), /桥接统一通道拦下/);
  assert.equal(calls.length, 1, '业务拒绝不回退，OneBot 不被调');
});

await t('8. ok:true 但 sent=0（全被闸丢）→ 业务拒绝，不回退直打', async () => {
  calls = []; mockFetch(() => ({ status: 200, ok: true, json: async () => ({ ok: true, sent: 0, failed: 1 }) }));
  await assert.rejects(() => mod.sendPrivate([mod.textSegment('全丢一句')], { configPath: cfg, stateDir: state, to: <qq-id> }), /桥接统一通道拦下/);
  assert.equal(calls.length, 1, '全丢不回退，OneBot 不被调');
});

await t('9. 部分成功（sent>0, failed>0）→ 记成功并透出 partial/failed', async () => {
  calls = []; mockFetch(() => ({ status: 200, ok: true, json: async () => ({ ok: true, sent: 1, failed: 1 }) }));
  const r = await mod.sendPrivate([mod.textSegment('部分一句')], { configPath: cfg, stateDir: state, to: <qq-id> });
  assert.equal(r.via, 'bridge');
  assert.equal(r.partial, true);
  assert.equal(r.failed, 1);
  assert.equal(calls.length, 1);
});

await t('10. 403 且响应体非 JSON → 业务拒绝，不回退直打', async () => {
  calls = []; mockFetch(() => ({ status: 403, ok: false, json: async () => { throw new Error('html'); } }));
  await assert.rejects(() => mod.sendPrivate([mod.textSegment('被403一句')], { configPath: cfg, stateDir: state, to: <qq-id> }), /桥接统一通道拦下/);
  assert.equal(calls.length, 1, '403 非 JSON 也不回退，OneBot 不被调');
});

await t('11. 401 且响应体非 JSON → 凭证失效，业务拒绝，不回退直打', async () => {
  calls = []; mockFetch(() => ({ status: 401, ok: false, json: async () => { throw new Error('html'); } }));
  await assert.rejects(() => mod.sendPrivate([mod.textSegment('被401一句')], { configPath: cfg, stateDir: state, to: <qq-id> }), /桥接统一通道拦下/);
  assert.equal(calls.length, 1, '401 非 JSON 也不回退，OneBot 不被调');
});

await t('12. 群聊直打成功 → 回流 sent-ack，key 为 group: 前缀', async () => {
  calls = []; mockFetch(() => okOneBot);
  const r = await mod.sendGroup(<group-id>, [mod.textSegment('群里一句')], { configPath: cfg, stateDir: state });
  assert.equal(r.via, 'qq-group');
  assert.equal(calls.filter((c) => /3000\/send_group_msg/.test(c.url)).length, 1, '直打群 OneBot 只调一次');
  const ack = calls.find((c) => /3100\/api\/socialV2\/sent-ack/.test(c.url));
  assert.equal(calls.filter((c) => /3100\/api\/socialV2\/sent-ack/.test(c.url)).length, 1, '群聊直打后恰好回流一条 sent-ack');
  assert.deepEqual(JSON.parse(ack.init.body), { key: 'group:<group-id>', messages: ['群里一句'] });
});

await t('13. 纯图片段无文本 → 不发回流 sent-ack', async () => {
  calls = []; mockFetch(() => okOneBot);
  const img = mod.imageSegment(new Uint8Array([9, 9, 9]));
  await mod.sendPrivate([img], { configPath: cfg, stateDir: state, to: <qq-id> });
  assert.ok(!calls.some((c) => /sent-ack/.test(c.url)), '纯图段无可记账文本，不回写');
});

console.log(`\n插件出站收口：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
