// 能力记忆内核判据（2026-12-14）：照 test-autonomous-recall.mjs 的路子，
// 全部在临时目录造假数据，绝不碰真实 state / playground。
// 自带 assert、跑完打印 ok/fail 计数、有失败退出码非 0。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as lib from '../src/autonomous/autonomous-capability-lib.js';

const {
  CAPABILITY_SEEDS,
  resolveCapabilityConfig,
  loadCapabilities,
  recordCapabilityResult,
  orderActionsByCapability,
  buildCapabilityBlock,
  capabilitySummary
} = lib;

let okCount = 0;
let failCount = 0;
function check(name, fn) {
  try {
    fn();
    okCount += 1;
    console.log(`ok   - ${name}`);
  } catch (e) {
    failCount += 1;
    console.log(`FAIL - ${name}\n       ${e.message}`);
  }
}

const dirs = [];
function makeRoot(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `cap-${tag}-`));
  dirs.push(d);
  fs.mkdirSync(path.join(d, 'state', 'autonomous'), { recursive: true });
  return d;
}
process.on('exit', () => {
  for (const d of dirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清不掉不影响判据 */ }
  }
  console.log(`\n${okCount} ok / ${failCount} fail`);
  process.exitCode = failCount ? 1 : 0;
});

const T0 = Date.parse('2026-12-14T20:00:00+08:00');

// ---------- C① 配置解析 ----------
check('C① 默认值；false / enabled:false 都能关；数值夹安全区间', () => {
  const d = resolveCapabilityConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.injectTopK, 3);
  assert.equal(d.biasEnabled, true);
  assert.equal(d.failCooldownMs, 21600000);
  assert.equal(d.maxItemChars, 110);
  assert.equal(d.fallbackFull, true);
  assert.equal(d.file, 'state/autonomous/capabilities.json');

  assert.equal(resolveCapabilityConfig({ autonomous: { capabilityMemory: false } }).enabled, false);
  assert.equal(resolveCapabilityConfig({ autonomous: { capabilityMemory: { enabled: false } } }).enabled, false);

  const c = resolveCapabilityConfig({
    autonomous: { capabilityMemory: { injectTopK: 99, failCooldownMs: -5, maxItemChars: 1, fallbackFull: false } }
  });
  assert.equal(c.injectTopK, 10, 'injectTopK 上限 10');
  assert.equal(c.failCooldownMs, 0, '冷却取下限 0');
  assert.equal(c.maxItemChars, 10, '单条长度下限 10');
  assert.equal(c.fallbackFull, false, 'fallbackFull 可关');
});

// ---------- C② 空仓库 loadCapabilities 返回 8 条全零 ----------
check('C② 空仓库 loadCapabilities 返回 8 条全零种子', () => {
  const root = makeRoot('empty');
  const r = loadCapabilities({ root, cfg: {} });
  assert.equal(r.version, 1);
  assert.equal(Object.keys(r.items).length, CAPABILITY_SEEDS.length, '恰好 8 条');
  for (const seed of CAPABILITY_SEEDS) {
    const it = r.items[seed.action];
    assert.ok(it, `缺种子动作 ${seed.action}`);
    assert.equal(it.action, seed.action);
    assert.equal(it.name, seed.name);
    assert.equal(it.can, seed.can);
    assert.equal(it.limits, seed.limits);
    assert.equal(it.ok, 0);
    assert.equal(it.failed, 0);
    assert.equal(it.denied, 0);
    assert.equal(it.consecFails, 0);
    assert.equal(it.lastOutcome, null);
    assert.equal(it.lastAt, 0);
    assert.equal(it.firstAt, 0);
    assert.equal(it.lastMs, 0);
    assert.equal(it.lastError, '');
  }
});

// ---------- C③ 计数与落盘 ----------
check('C③ recordCapabilityResult 三类计数、consecFails、lastOutcome、lastMs 正确，文件是合法 JSON', () => {
  const root = makeRoot('record');
  let r = recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'ok', ms: 1400, at: T0 });
  assert.equal(r.ok, true);
  assert.equal(r.item.ok, 1);
  assert.equal(r.item.lastOutcome, 'ok');
  assert.equal(r.item.lastMs, 1400);
  assert.equal(r.item.consecFails, 0);
  assert.equal(r.item.firstAt, T0);

  r = recordCapabilityResult({ root, cfg: {}, action: 'draw', outcome: 'failed', ms: 300, at: T0 + 100, error: '生图服务没开' });
  assert.equal(r.ok, true);
  assert.equal(r.item.failed, 1);
  assert.equal(r.item.consecFails, 1);
  assert.equal(r.item.lastOutcome, 'failed');
  assert.equal(r.item.lastError, '生图服务没开');

  r = recordCapabilityResult({ root, cfg: {}, action: 'open_app', outcome: 'denied', ms: 0, at: T0 + 200, error: '主人在电脑前' });
  assert.equal(r.ok, true);
  assert.equal(r.item.denied, 1);
  assert.equal(r.item.consecFails, 1);
  assert.equal(r.item.lastOutcome, 'denied');

  // 再失败一次：consecFails 累到 2；成功后清零
  recordCapabilityResult({ root, cfg: {}, action: 'draw', outcome: 'failed', at: T0 + 300, error: '还是没开' });
  let st = loadCapabilities({ root, cfg: {} });
  assert.equal(st.items.draw.consecFails, 2);
  assert.equal(st.items.draw.failed, 2);
  recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'ok', ms: 900, at: T0 + 400 });
  st = loadCapabilities({ root, cfg: {} });
  assert.equal(st.items.web_read.ok, 2);
  assert.equal(st.items.web_read.consecFails, 0, '成功后连续失败清零');
  assert.equal(st.items.web_read.lastError, '', '成功后清错误');

  // 坏 outcome 拒收
  const bad = recordCapabilityResult({ root, cfg: {}, action: 'draw', outcome: 'banana', at: T0 + 500 });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'bad-outcome');

  // 落盘文件是合法 JSON，结构固定
  const abs = path.join(root, 'state', 'autonomous', 'capabilities.json');
  const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
  assert.equal(parsed.version, 1);
  assert.ok(typeof parsed.updatedAt === 'number');
  assert.ok(parsed.items.web_read.ok === 2);
});

// ---------- C④ 失败冷却 ----------
check('C④ failed 后冷却期内 dropped，冷却期外不再 dropped', () => {
  const root = makeRoot('cooldown');
  const cfg = { autonomous: { capabilityMemory: { failCooldownMs: 60000 } } };
  recordCapabilityResult({ root, cfg, action: 'web_read', outcome: 'failed', at: T0, error: '连不上' });

  let res = orderActionsByCapability({ root, cfg, actions: ['web_read', 'write_playground'], at: T0 + 1000 });
  assert.equal(res.dropped.length, 1);
  assert.equal(res.dropped[0].action, 'web_read');
  assert.equal(res.dropped[0].reason, '刚失败过，先换一件');
  assert.ok(res.actions.includes('write_playground'));

  // 冷却期外：不再 dropped
  res = orderActionsByCapability({ root, cfg, actions: ['web_read', 'write_playground'], at: T0 + 61000 });
  assert.deepEqual(res.dropped, []);
  assert.ok(res.actions.includes('web_read'));
});

// ---------- C⑤ consecFails>=2 ----------
check('C⑤ consecFails>=2 且 24 小时内 dropped', () => {
  const root = makeRoot('consec');
  const cfg = { autonomous: { capabilityMemory: { failCooldownMs: 0 } } };
  recordCapabilityResult({ root, cfg, action: 'draw', outcome: 'failed', at: T0, error: '第一次' });
  recordCapabilityResult({ root, cfg, action: 'draw', outcome: 'failed', at: T0 + 1000, error: '第二次' });

  const res = orderActionsByCapability({ root, cfg, actions: ['draw', 'sing'], at: T0 + 2000 });
  assert.equal(res.dropped.length, 1);
  assert.equal(res.dropped[0].action, 'draw');
  assert.match(res.dropped[0].reason, /连续失败/);
  assert.ok(res.actions.includes('sing'));
});

// ---------- C⑥ 全 dropped 时原顺序照给 ----------
check('C⑥ 全部被 dropped 时返回原顺序，dropped 照实给出', () => {
  const root = makeRoot('alldrop');
  const cfg = { autonomous: { capabilityMemory: { failCooldownMs: 60000 } } };
  recordCapabilityResult({ root, cfg, action: 'web_read', outcome: 'failed', at: T0, error: 'a' });
  recordCapabilityResult({ root, cfg, action: 'draw', outcome: 'failed', at: T0, error: 'b' });
  const res = orderActionsByCapability({ root, cfg, actions: ['web_read', 'draw'], at: T0 + 1000 });
  assert.deepEqual(res.actions, ['web_read', 'draw'], '原顺序不重排');
  assert.equal(res.dropped.length, 2, '两条都照实进 dropped');
});

// ---------- C⑦ 探索偏置：没用过的排前面 ----------
check('C⑦ 没用过的排在用过的前面，用过的保持传入顺序', () => {
  const root = makeRoot('explore');
  recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'ok', at: T0 });
  const res = orderActionsByCapability({ root, cfg: {}, actions: ['web_read', 'write_playground', 'draw'], at: T0 + 1000 });
  assert.deepEqual(res.dropped, []);
  assert.equal(res.actions[0], 'write_playground', '第一个没用过的排最前');
  assert.equal(res.actions[1], 'draw', '第二个没用过的跟上');
  assert.ok(res.actions.includes('web_read'), '用过的仍在列表里');
});

// ---------- C⑧ biasEnabled / enabled 关闭 ----------
check('C⑧ enabled:false 或 biasEnabled:false 时原样返回、dropped 为空', () => {
  const root = makeRoot('off');
  recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'failed', at: T0, error: 'x' });
  const cfgOff = { autonomous: { capabilityMemory: { enabled: false } } };
  let res = orderActionsByCapability({ root, cfg: cfgOff, actions: ['web_read', 'draw'], at: T0 + 1000 });
  assert.deepEqual(res.actions, ['web_read', 'draw']);
  assert.deepEqual(res.dropped, []);

  const cfgBias = { autonomous: { capabilityMemory: { biasEnabled: false } } };
  res = orderActionsByCapability({ root, cfg: cfgBias, actions: ['web_read', 'draw'], at: T0 + 1000 });
  assert.deepEqual(res.actions, ['web_read', 'draw']);
  assert.deepEqual(res.dropped, []);
});

// ---------- C⑨ buildCapabilityBlock ----------
check('C⑨ theme 命中的条目排最前、条数不超过 injectTopK；enabled:false 返回空串', () => {
  const root = makeRoot('block');
  recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'ok', ms: 1400, at: T0 });

  const cfg = { autonomous: { capabilityMemory: { injectTopK: 3 } } };
  const text = buildCapabilityBlock({ root, cfg, theme: '我想上网查资料看一页网页', at: T0 + 1000 });
  assert.ok(text.startsWith('你会的几件小事'), '固定抬头');
  const lines = text.split('\n').slice(1);
  assert.ok(lines.length >= 1 && lines.length <= 3, `条数在 injectTopK 内，实际 ${lines.length}`);
  assert.ok(lines[0].includes('上网看一页'), 'theme 命中的 web_read 排最前');
  assert.ok(lines[0].includes('成功'), '带上次成败描述');

  // action 指定的那条直接排最前
  const forced = buildCapabilityBlock({ root, cfg, action: 'sing', at: T0 + 1000 });
  assert.ok(forced.split('\n')[1].includes('唱歌'), 'action 指定的 sing 排最前');

  // 没用过的写「还没试过」
  assert.ok(forced.includes('还没试过'), '未试过条目带「还没试过」');

  // 失败描述：原因说人话；英文/命令/路径片段必须洗掉（2026-12-14 修）
  recordCapabilityResult({ root, cfg, action: 'draw', outcome: 'failed', at: T0 + 2000, error: '生图服务没开' });
  const failText = buildCapabilityBlock({ root, cfg, action: 'draw', at: T0 + 3000 });
  assert.ok(failText.includes('上次没成') && failText.includes('生图服务没开'), '失败带原因');
  recordCapabilityResult({ root, cfg, action: 'draw', outcome: 'failed', at: T0 + 4000, error: 'EPERM: operation not permitted, open /home/user\\DSH-Playground\\x.png' });
  const dirty = buildCapabilityBlock({ root, cfg, action: 'draw', at: T0 + 5000 });
  assert.ok(!/EPERM|operation not permitted|DSH-Playground/i.test(dirty), '错误原文里的英文/路径不进提示词');

  assert.equal(buildCapabilityBlock({ root, cfg: { autonomous: { capabilityMemory: false } } }), '', 'enabled:false 返回空串');
});

// ---------- C⑩ fallbackFull：一条都挑不出时 8 条全给 ----------
check('C⑩ fallbackFull 且无主题命中时 8 条全给；fallbackFull:false 返回空串', () => {
  const root = makeRoot('fallback');
  const full = buildCapabilityBlock({ root, cfg: {}, at: T0 });
  const lines = full.split('\n').slice(1);
  assert.equal(lines.length, 8, '兜底把 8 条全给');

  const empty = buildCapabilityBlock({
    root,
    cfg: { autonomous: { capabilityMemory: { fallbackFull: false } } },
    at: T0
  });
  assert.equal(empty, '', '关掉兜底且挑不出时返回空串');
});

// ---------- C⑪ 坏 JSON / 缺目录不抛错 ----------
check('C⑪ 坏 JSON / 缺目录都不抛错，降级为全零种子', () => {
  const root = makeRoot('badjson');
  const abs = path.join(root, 'state', 'autonomous', 'capabilities.json');
  fs.writeFileSync(abs, '{ 这不是 JSON', 'utf8');
  const r = loadCapabilities({ root, cfg: {} });
  assert.equal(Object.keys(r.items).length, 8, '坏 JSON 降级成 8 条种子');
  assert.equal(r.items.web_read.ok, 0);

  // 目录根本不存在
  const noDir = path.join(os.tmpdir(), `cap-nodir-${Date.now()}`);
  const r2 = loadCapabilities({ root: noDir, cfg: {} });
  assert.equal(Object.keys(r2.items).length, 8, '缺目录不抛错');
});

// ---------- C⑫ 历史额外条目保留 ----------
check('C⑫ 文件里种子外的动作条目保留，不丢历史', () => {
  const root = makeRoot('extra');
  const abs = path.join(root, 'state', 'autonomous', 'capabilities.json');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify({
    version: 1,
    updatedAt: T0,
    items: { future_tool: { action: 'future_tool', ok: 3, failed: 1, lastOutcome: 'ok' } }
  }), 'utf8');
  const r = loadCapabilities({ root, cfg: {} });
  assert.ok(r.items.future_tool, '种子外条目保留');
  assert.equal(r.items.future_tool.ok, 3);
  assert.equal(Object.keys(r.items).length, 9, '8 种子 + 1 历史');
});

// ---------- C⑬ capabilitySummary 字段齐全 ----------

// ---------- C⑭ 新鲜度排序：试得少的、久没碰的先上（count-based novelty） ----------
check('C⑭ 用过的那批按新鲜度轮转，不总是同一件', () => {
  const root = makeRoot('novelty');
  // web_read 试过 3 次且刚做过；draw 试过 1 次且很久没碰；sing 试过 1 次但更近
  recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'ok', at: T0 });
  recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'ok', at: T0 + 10 });
  recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'ok', at: T0 + 2000000 });
  recordCapabilityResult({ root, cfg: {}, action: 'draw', outcome: 'ok', at: T0 });
  recordCapabilityResult({ root, cfg: {}, action: 'sing', outcome: 'ok', at: T0 + 1000000 });
  const res = orderActionsByCapability({ root, cfg: {}, actions: ['web_read', 'sing', 'draw'], at: T0 + 2000000 });
  assert.equal(res.actions[0], 'draw', '试得少、又久没碰的排最前');
  assert.equal(res.actions[1], 'sing', '同分时谁更久没碰谁靠前');
  assert.equal(res.actions[2], 'web_read', '做得最多、刚做过的排最后');
});

check('C⑮ 首次成功记 firstOkAt，第二次不再算首次', () => {
  const root = makeRoot('firstook');
  const a = recordCapabilityResult({ root, cfg: {}, action: 'draw', outcome: 'ok', at: T0 });
  assert.equal(a.firstOk, true, '第一次成功要能认出来');
  const b = recordCapabilityResult({ root, cfg: {}, action: 'draw', outcome: 'ok', at: T0 + 1000 });
  assert.equal(b.firstOk, false, '第二次不算首次');
  const st = loadCapabilities({ root, cfg: {} });
  assert.equal(st.items.draw.firstOkAt, T0);
});check('C⑬ capabilitySummary 字段齐全，kinds/total 正确', () => {
  const root = makeRoot('summary');
  recordCapabilityResult({ root, cfg: {}, action: 'web_read', outcome: 'ok', ms: 1200, at: T0 });
  recordCapabilityResult({ root, cfg: {}, action: 'draw', outcome: 'failed', at: T0 + 100, error: 'x' });
  const s = capabilitySummary({ root, cfg: {} });
  assert.equal(s.kinds, 8);
  assert.equal(s.total, 2);
  assert.ok(typeof s.updatedAt === 'number' && s.updatedAt > 0);
  const w = s.items.find((x) => x.action === 'web_read');
  for (const k of ['action', 'name', 'can', 'limits', 'lastAt', 'lastOutcome', 'lastMs', 'ok', 'failed', 'denied', 'consecFails']) {
    assert.ok(k in w, `summary 缺字段 ${k}`);
  }
  assert.equal(w.ok, 1);
  assert.equal(w.lastOutcome, 'ok');
});
