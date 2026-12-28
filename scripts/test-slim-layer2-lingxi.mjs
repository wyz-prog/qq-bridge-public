// 精简批次 A-2 判据：灵犀签到域编排壳外移（绞杀者模式 Asset Capture）
// 方案修正：底层共享能力（pluginAction / readLingxiAuto / writeLingxiAuto）保留在 bridge.js
// 供面板读取/手动签到 5 处调用；工厂通过注入使用，只外移 run/schedule 编排逻辑。
import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const src = join(root, 'src');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}

const mod = await import(pathToFileURL(join(src, 'checkin-orchestrator.js')).href);
const bridge = readFileSync(join(src, 'bridge.js'), 'utf8');
const orch = readFileSync(join(src, 'checkin-orchestrator.js'), 'utf8');

console.log('--- 工厂结构 ---');
ok('F1 导出 createLingxiCheckin', () => assert.equal(typeof mod.createLingxiCheckin, 'function'));

const tmp = mkdtempSync(join(tmpdir(), 'slim-lingxi-'));
const calls = { plugin: [], write: [] };
let lingxiState = { autoCheckin: true };
let autoRec = null;
function make(over = {}) {
  return mod.createLingxiCheckin({
    dirname: src,
    readJsonSafe: (file, fallback) => {
      if (String(file).includes('dsh-connect-lingxi-state')) return lingxiState;
      try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
    },
    log: () => {},
    logThrottled: () => {},
    pluginAction: async (...a) => { calls.plugin.push(a); return over.pluginResult ?? null; },
    readLingxiAuto: () => autoRec,
    writeLingxiAuto: (rec) => { calls.write.push(rec); autoRec = rec; },
    execFileSync: () => { throw new Error('判据禁用真实签到脚本'); },
    ...over,
  });
}
const ck = make();
ok('F2 工厂返回 run/schedule', () => {
  assert.equal(typeof ck.run, 'function');
  assert.equal(typeof ck.schedule, 'function');
});

console.log('--- 幂等与闸门 ---');
await okAsync('G1 autoCheckin 未开 → null 且不打插件', async () => {
  lingxiState = { autoCheckin: false };
  autoRec = null;
  calls.plugin.length = 0;
  assert.equal(await ck.run('测试'), null);
  assert.equal(calls.plugin.length, 0);
});
await okAsync('G2 今日已完成记录 → 直接复用不重签', async () => {
  const today = new Date().toLocaleDateString('sv-SE');
  lingxiState = { autoCheckin: true, accountPoolEnabled: false };
  autoRec = { date: today, at: Date.now(), ok: true, lines: ['A 今日已签'] };
  calls.plugin.length = 0;
  const r = await ck.run('测试');
  assert.equal(r?.ok, true);
  assert.equal(r?.date, today);
  assert.equal(calls.plugin.length, 0, '已签完成不应再打插件');
});
await okAsync('G3 插件无响应 → ok:false 且不抛错', async () => {
  lingxiState = { autoCheckin: true };
  autoRec = null;
  const r = await make({ pluginResult: null }).run('测试');
  assert.equal(r?.ok, false);
  assert.match(r?.message ?? '', /无响应|失败/);
});
ok('G4 baseUrl 由底层注入函数持有，工厂不捕获静态值', () => {
  assert.doesNotMatch(orch, /getBaseUrl/);
  assert.match(bridge, /pluginAction:\s*lingxiPluginAction/);
});

console.log('--- 调度器 ---');
ok('S1 schedule 返回可 unref 的计时器', () => {
  const saved = globalThis.setTimeout;
  const savedI = globalThis.setInterval;
  const built = [];
  globalThis.setTimeout = () => ({ unref() { built.push('boot-unref'); } });
  globalThis.setInterval = () => ({ unref() { built.push('timer-unref'); } });
  try { ck.schedule(); } finally { globalThis.setTimeout = saved; globalThis.setInterval = savedI; }
  assert.deepEqual(built, ['boot-unref', 'timer-unref']);
});
ok('S2 防叠加：源码含幂等清理，重复调用只建一个 interval', () => {
  assert.match(orch, /if \(timer\) \{\s*clearInterval\(timer\);\s*timer = null;\s*\}/);
  const saved = globalThis.setTimeout;
  const savedI = globalThis.setInterval;
  const savedC = globalThis.clearInterval;
  let made = 0;
  globalThis.setTimeout = () => ({ unref() {} });
  globalThis.setInterval = () => { made++; return { unref() {} }; };
  globalThis.clearInterval = (t) => { if (t) made--; };
  const fresh = make(); // 用新实例，避免 S1 已占用 timer 状态
  try { fresh.schedule(); fresh.schedule(); } finally {
    globalThis.setTimeout = saved; globalThis.setInterval = savedI; globalThis.clearInterval = savedC;
  }
  assert.equal(made, 1);
});

console.log('--- 接入点：薄包装 + 底层共享能力保留 ---');
ok('A1 引入 checkin-orchestrator', () => assert.match(bridge, /from '\.\/checkin-orchestrator\.js'/));
ok('A2 工厂实例已构造', () => assert.match(bridge, /createLingxiCheckin\(/));
// 2026-12-16：bridge 侧 async runLingxiAutoCheckin 薄包装全仓库零调用，已随拆分清掉；
// run 能力仍在工厂（checkin-orchestrator 返回 { run, schedule }）。断言改成守「能力没丢」，
// 同时若将来有人把 run 包装加回来，必须仍是转调工厂的薄包装。
ok('A3 run 能力仍在工厂（bridge 薄包装已清，加回则必须是转调）', () => {
  const orch = readFileSync(join(src, 'checkin-orchestrator.js'), 'utf8');
  assert.match(orch, /return \{ run, schedule \}/, '工厂不再同时导出 run/schedule');
  if (/function runLingxiAutoCheckin\(/.test(bridge)) {
    assert.match(bridge, /function runLingxiAutoCheckin\([^)]*\)\s*\{\s*return lingxiCheckin\.run\(/, 'run 包装必须只转调工厂');
  }
});
ok('A4 保留 scheduleLingxiAutoCheckin 包装入口', () => assert.match(bridge, /function scheduleLingxiAutoCheckin/));
ok('A5 底层共享能力保留（面板/手动签到 5 处仍可用）', () => {
  assert.match(bridge, /\bfunction lingxiPluginAction\b/);
  assert.match(bridge, /\bfunction readLingxiAuto\b/);
  assert.match(bridge, /\bfunction writeLingxiAuto\b/);
});
ok('A6 工厂装配注入底层能力（编排与底层解耦）', () => {
  assert.match(bridge, /pluginAction:\s*lingxiPluginAction/);
  assert.match(bridge, /readLingxiAuto/);
  assert.match(bridge, /writeLingxiAuto/);
});
ok('A7 主文件不再持有 lingxiAutoTimer', () => assert.equal(/\blingxiAutoTimer\b/.test(bridge), false));

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
