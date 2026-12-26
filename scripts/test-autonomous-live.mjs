// 开闸测试判据：证明 total gate 真能打开、配置能被消费、生产 CLI 真能落审计行。
// 先红：接线未做时 KNOWN_TOP 无 autonomous、loadConfig 不透传、live CLI 不存在。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  ok ${name}`); }
  catch (e) { fail++; console.log(`  not ok ${name}\n    ${String(e.message).slice(0, 200)}`); }
}
// 从 loadConfig 函数体里截一段（到下一个顶层 function 定义为止），避免贪婪吞全文件。
function loadConfigBody(src) {
  const at = src.indexOf('function loadConfig()');
  if (at < 0) return '';
  const rest = src.slice(at);
  const next = rest.search(/\nfunction\s+\w/);
  return next > 0 ? rest.slice(0, next) : rest.slice(0, 20000);
}

await test('L1① config-verify 的 KNOWN_TOP 认识 autonomous', () => {
  const src = read('scripts/config-verify.mjs');
  const m = src.match(/const KNOWN_TOP = new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(m, '找到 KNOWN_TOP');
  assert.match(m[1], /['"]autonomous['"]/, 'autonomous 在白名单里');
});

await test('L1② config-verify 给 autonomous 子键做校验', () => {
  const src = read('scripts/config-verify.mjs');
  assert.match(src, /['"]autonomous\.enabled['"]/, '校验 autonomous.enabled');
});

await test('L2① bridge loadConfig 透传 autonomous 节点', () => {
  // 2026-12-16：loadConfig 已搬进 src/bridge-load-config.js（makeLoadConfig 工厂），两处都扫。
  const body = loadConfigBody(read('src/bridge.js') + '\n' + read('src/bridge-load-config.js'));
  assert.ok(body, '找到 loadConfig');
  assert.match(body, /autonomous:\s*file\.autonomous/, 'cfg 透传 file.autonomous');
});

await test('L2② bridge 有自主状态自检 API', () => {
  // 2026-12-14 第50刀：/api/autonomous/gate 已搬到 console-routes-autonomous.js，两份一起找。
  const src = read('src/bridge.js') + '\n' + read('src/console-routes/console-routes-autonomous.js');
  assert.match(src, /\/api\/autonomous\/gate/, '存在 /api/autonomous/gate');
});

await test('L3① autonomous-live CLI 存在', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/autonomous-live.mjs')), 'CLI 文件存在');
});

await test('L3② live CLI 导出 runLiveOnce', async () => {
  const mod = await import('../scripts/autonomous-live.mjs');
  assert.equal(typeof mod.runLiveOnce, 'function', '导出 runLiveOnce');
});

await test('L4① 生产 config 的 autonomous.enabled 为 true', () => {
  const c = JSON.parse(read('config.json'));
  assert.equal(c.autonomous?.enabled, true, '总闸已打开');
});

await test('L4② runLiveOnce 关闸：零审计', async () => {
  const { runLiveOnce } = await import('../scripts/autonomous-live.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-off-'));
  const r = runLiveOnce({
    root,
    cfg: { autonomous: { enabled: false, sandbox: { mode: 'dedicated-account' }, whitelist: { roots: [path.join(root, 'playground')], apps: [] }, egress: {} } },
    presence: { state: 'AWAY', idleMs: 30 * 60000 }
  });
  assert.equal(r.decision.tick, false, '关闸不 tick');
  assert.equal(r.audit.lines, 0, '关闸零审计行');
});

await test('L4③ runLiveOnce 开闸：真实落审计行', async () => {
  const { runLiveOnce } = await import('../scripts/autonomous-live.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-on-'));
  const r = runLiveOnce({
    root,
    cfg: { autonomous: { enabled: true, sandbox: { mode: 'dedicated-account' }, whitelist: { roots: [path.join(root, 'playground')], apps: [] }, egress: {} } },
    presence: { state: 'AWAY', idleMs: 30 * 60000 }
  });
  assert.equal(r.decision.tick, true, '开闸 tick');
  assert.ok(r.audit.lines >= 3, '审计落行 >=3');
  for (const e of ['DECIDE', 'EXECUTE', 'HOMECOMING']) {
    assert.ok(r.events.includes(e), `事件含 ${e}`);
  }
});

console.log(`\n结果：${pass}/${pass + fail} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
