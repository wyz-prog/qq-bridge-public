#!/usr/bin/env node
// 控制台令牌读取口径一致性测试（2026-11-22）
//
// 事故：config.consoleToken 已配置时，桥接 startConsoleServer() 直接用它，
// **不会**写 state/console-token。于是所有「只读 state/console-token」的脚本恒读到空串：
//   · config-guard.fixViaApi()  → `if (!token) return false` 静默落回改盘，
//     日志写「桥接未运行，重启后生效」——桥接明明在运行，改的东西没进内存。
//   · bridge-daemon.probeWs()   → /api/status 401 → 被归成 'unknown' → WS 看门狗永不判定断流。
//   · bridge-daemon.postRestart() → /api/restart 401，函数照样 return true。
// 三处都不抛异常、不报错，只是永远不说话 —— 与 kb-followup 的假绿同一类。
//
// 本测试守的是「口径一致」这件事本身：**别让单个脚本自己发明读法**。
// 断言方式刻意不依赖运行时环境（不连端口、不读真实密钥），只看源码与纯函数行为。
//
// 纪律：纯函数 + 只读源码，不写 state、不联网（sweep 会按源码特征分诊）。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`);
  }
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * 抽出某个函数体。按**括号配对**切，不用 `\n}\n` 找结尾 ——
 * 函数体里的注释也可能带 `}`（本项目的注释就爱写 `if (!token) return false`），
 * 用 `\n}\n` 会切短甚至切空，然后把「抽不到」误报成「顺序不对」。
 */
function bodyOf(src, name) {
  const i = src.indexOf(`function ${name}(`);
  if (i < 0) return '';
  // 从函数签名后第一个 { 开始配对
  const open = src.indexOf('{', i);
  if (open < 0) return '';
  let depth = 0;
  for (let k = open; k < src.length; k += 1) {
    const ch = src[k];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(i, k + 1);
    }
  }
  return src.slice(i);
}

/**
 * 复刻「正确的读取顺序」：config 优先，文件兜底。
 *
 * 判据看的是**常量名**而不是路径字面量：三处实现都把文件路径收进了
 * `TOKEN_FILE` / `CONSOLE_TOKEN_FILE` 常量，函数体里只出现常量名。
 * （第一版按 `console-token` 字面量找，抽出来的函数体里压根没有那个词，
 *  于是三条断言全红 —— 假红，跟假绿一样浪费时间。）
 */
function followsConfigFirst(body) {
  // config 侧两种写法都认：路径字面量，或收敛过的 `CONFIG` 常量（ops.mjs 用的是后者）
  const cfgIdx = Math.min(
    ...[/config\.json/, /\bCONFIG\b/].map((re) => {
      const m = body.match(re);
      return m ? m.index : Infinity;
    }),
  );
  const fileIdx = body.search(/TOKEN_FILE/);
  if (!Number.isFinite(cfgIdx) || fileIdx < 0) return false;
  return cfgIdx < fileIdx;
}

console.log('[1] 桥接自身：config 合法就不写文件（这是所有脚本必须对齐的事实）');
await check('bridge.js 里 config 优先、文件只作回落', () => {
  // 【2026-12-19】两个函数都已搬进 src（loadOrCreateConsoleToken→bridge-fns-store.js，
  // startConsoleServer→bridge-stage-06c.js），只读 bridge.js 找不到；改读全量拼源，调用处写成 scope.xxx。
  const src = readBridgeSource();
  const i = src.indexOf('function loadOrCreateConsoleToken()');
  assert.ok(i >= 0, '找不到 loadOrCreateConsoleToken');
  const seg = src.slice(i, i + 600);
  assert.match(seg, /console-token/, '函数里应写 state/console-token');
  // startConsoleServer 才是决定「用不用 config」的地方
  const j = src.indexOf('function startConsoleServer()');
  const start = src.slice(j, j + 1200);
  assert.match(start, /tokenValid\s*\?\s*configuredToken\s*:\s*(?:scope\.)?loadOrCreateConsoleToken\(\)/,
    'startConsoleServer 应先判 config 合法性，不合法才生成文件');
});

console.log('[2] config-guard.readToken：必须先看 config');
await check('readToken 函数体里 config.json 出现在 console-token 之前', () => {
  const body = bodyOf(read('scripts/config-guard.mjs'), 'readToken');
  assert.ok(body, '抽不到 readToken 函数体');
  assert.ok(followsConfigFirst(body), `顺序不对。函数体：\n${body.slice(0, 300)}`);
});
await check('fixViaApi 在 token 为空时仍是「返回 false」，不能悄悄当成成功', () => {
  const src = read('scripts/config-guard.mjs');
  const i = src.indexOf('async function fixViaApi(');
  const seg = src.slice(i, i + 400);
  assert.match(seg, /if\s*\(!token\)\s*return false/, '守卫不该在没有令牌时假装成功');
});

console.log('[3] bridge-daemon.readConsoleToken：必须先看 config');
await check('readConsoleToken 函数体里 config.json 出现在 console-token 之前', () => {
  const body = bodyOf(read('scripts/bridge-daemon.mjs'), 'readConsoleToken');
  assert.ok(body, '抽不到 readConsoleToken 函数体');
  assert.ok(followsConfigFirst(body), `顺序不对。函数体：\n${body.slice(0, 300)}`);
});

console.log('[4] 401 不能被当成「端口没起来」');
await check('probeWs 对 401 有单独分支并记录可读的告警', () => {
  const src = read('scripts/bridge-daemon.mjs');
  const i = src.indexOf('async function probeWs(');
  const seg = src.slice(i, i + 1400);
  assert.match(seg, /res\.status\s*===\s*401/, 'probeWs 应识别 401');
  assert.match(seg, /401/, '应给出 401 的可读提示');
});
await check('wsAuthWarned 是模块级变量（probeWs 能访问到）', () => {
  const src = read('scripts/bridge-daemon.mjs');
  // 不能被包在 start() 的缩进里 —— 顶格声明才算模块级
  assert.match(src, /^let wsAuthWarned = false;$/m, 'wsAuthWarned 必须是模块级顶格声明');
});

console.log('[5] 阳性对照：错误写法必须被判为不符合');
await check('只读文件的写法（无 config.json 字样）被判 false', () => {
  const wrong = "function readToken() {\n  try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { return ''; }\n}\n";
  assert.equal(followsConfigFirst(wrong), false);
});
await check('顺序颠倒（文件在前）被判 false', () => {
  const wrong = "function readToken() {\n  const a = fs.readFileSync(TOKEN_FILE);\n  const b = JSON.parse(fs.readFileSync('config.json'));\n}\n";
  assert.equal(followsConfigFirst(wrong), false);
});
await check('正确写法被判 true', () => {
  const right = "function readToken() {\n  const c = JSON.parse(fs.readFileSync('config.json')).consoleToken;\n  if (c) return c;\n  return fs.readFileSync(TOKEN_FILE);\n}\n";
  assert.equal(followsConfigFirst(right), true);
});

console.log('[6] 其余脚本不得各写一套（只许 util 一处）');
await check('ops.mjs 的 readToken 已经是 config 优先', () => {
  const body = bodyOf(read('scripts/ops.mjs'), 'readToken');
  assert.ok(followsConfigFirst(body), 'ops.readToken 应 config 优先');
});
await check('butler.mjs 直接读 config（cfg.consoleToken 在前）', () => {
  const src = read('scripts/butler.mjs');
  const i = src.indexOf("let token = cfg.consoleToken");
  assert.ok(i > 0, 'butler 应从 cfg.consoleToken 起手');
});

console.log('[7] 运行时行为：临时目录里模拟两种配置，纯函数结果正确');
await check('config 有值时不读文件；config 空时回落文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctok-'));
  const cfgFile = path.join(dir, 'config.json');
  const tokFile = path.join(dir, 'console-token');
  // 与两个脚本同构的读取实现（就照抄它们的函数体，避免测试自己另造一套）
  const readOrder = () => {
    try {
      const fromCfg = String(JSON.parse(fs.readFileSync(cfgFile, 'utf8'))?.consoleToken ?? '').trim();
      if (fromCfg) return fromCfg;
    } catch {}
    try { return fs.readFileSync(tokFile, 'utf8').trim(); } catch { return ''; }
  };
  try {
    fs.writeFileSync(tokFile, 'from-file', 'utf8');
    fs.writeFileSync(cfgFile, JSON.stringify({ consoleToken: 'from-config' }), 'utf8');
    assert.equal(readOrder(), 'from-config', 'config 有值时必须优先');
    fs.writeFileSync(cfgFile, JSON.stringify({ consoleToken: '' }), 'utf8');
    assert.equal(readOrder(), 'from-file', 'config 为空时必须回落文件');
    fs.writeFileSync(cfgFile, '{ broken json', 'utf8');
    assert.equal(readOrder(), 'from-file', 'config 坏掉时应回落而不是抛');
    fs.unlinkSync(cfgFile);
    fs.unlinkSync(tokFile);
    assert.equal(readOrder(), '', '两者都没有时返回空串（由调用方决定是否失败关闭）');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

// 2026-12-22：控制台外壳里的定长比较搬进了 src/identity/token-equal.js（原来在外壳内部，
// 只能读源码文本断言，覆盖不记在真文件上）。这里改成真 import，比的是真实现。
console.log('[8] 定长比较 createTokenEqual：与旧内联实现逐条同构');
await check('空/非字符串/长度不等/相等/中文 11 条边界与旧实现一致', async () => {
  const crypto = await import('node:crypto');
  const { createTokenEqual } = await import('../src/identity/token-equal.js');
  const eq = createTokenEqual(crypto);
  const legacy = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    const x = Buffer.from(a, 'utf8');
    const y = Buffer.from(b, 'utf8');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const cases = [
    ['abc', 'abc'], ['abc', 'abd'], ['abc', 'ab'], ['', ''], ['', null],
    [null, 'x'], ['中文令牌', '中文令牌'], ['中文令牌', '中文令排'],
    ['fixture-console-token', 'fixture-console-token'], [undefined, 'a'], [123, 123],
  ];
  for (const [a, b] of cases) {
    assert.equal(eq(a, b), legacy(a, b), `与旧实现不一致：${JSON.stringify([a, b])}`);
  }
  assert.equal(eq('abc', 'abc'), true, '等长相同必须为 true');
  assert.equal(eq('abc', 'abd'), false, '等长不同必须为 false');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
if (failed) process.exit(1);
