#!/usr/bin/env node
// test-console-browser-wait-contract.mjs — 浏览器测试「等真实渲染」根修判据（2026-12-05）
//
// 背景：全套并发跑时 test-console-browser.mjs 偶发 affRows=-1 / detail hasContent=false。
// 根因不是页面坏，也不是接口挂——是测试等错了信号：
//   #e-affinity tbody / #e-affinity-detail 在 console.html 里是**静态空壳**，
//   waitForSelector 一命中就返回，此时 renderEmotion() 的 fetch 还没回填；
//   固定 waitForTimeout(800) 在多个浏览器进程争抢 CPU 时不够，于是空 tbody 被当成「表为空」。
// 本判据锁死根修：必须等 renderEmotion() 真正写入的 tr，超时要打印诊断而不是静默吞掉。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = path.join(ROOT, 'scripts', 'test-console-browser.mjs');
const SRC = fs.readFileSync(P, 'utf8');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log('  ✓ ' + name); }
  catch (e) { fail += 1; console.error('  ✗ ' + name + '：' + e.message); }
};

check('① 等真实渲染：waitForFunction 检查 #e-affinity tbody tr', () => {
  assert.match(SRC, /waitForFunction[\s\S]{0,260}?#e-affinity tbody tr/,
    '必须有等待真实行渲染的 waitForFunction');
});

check('② 不再把静态空壳 tbody 当就绪信号', () => {
  assert.doesNotMatch(SRC, /waitForSelector\(['"]#e-affinity tbody['"]/,
    '静态 tbody 永远存在，等它等于没等');
});

check('③ 不再把静态空壳 detail 当就绪信号', () => {
  assert.doesNotMatch(SRC, /waitForSelector\(['"]#e-affinity-detail['"]/,
    '静态 detail 永远存在，等它等于没等');
});

check('④ 固定 sleep 只做短缓冲，不得当作数据等待（≤1000ms）', () => {
  const waits = [...SRC.matchAll(/waitForTimeout\((\d+)\)/g)].map((m) => Number(m[1]));
  assert.ok(waits.every((x) => x <= 1000), '发现过长的固定 sleep：' + JSON.stringify(waits));
});

check('⑤ 等待失败不静默吞掉：有 DIAG 诊断分支', () => {
  assert.match(SRC, /DIAG/, '超时必须打印诊断，不能 catch(() => {}) 了事');
  assert.match(SRC, /catch\s*\(/, 'waitForFunction 必须带 catch 走诊断分支');
});

check('⑥ 诊断快照包含行数与 detail 长度（能区分接口慢/页面坏）', () => {
  assert.match(SRC, /querySelectorAll\(['"]#e-affinity tbody tr['"]/, '诊断要给真实行数');
  assert.match(SRC, /detailLen/, '诊断要给 detail 内容长度');
});

check('⑦ 渲染未就绪会让判据 FAIL，不假绿', () => {
  assert.match(SRC, /ok\(['"]情绪区块真实渲染/, '必须有独立的渲染就绪判据');
});

check('⑧ 截图目录可环境变量隔离，并发不互相覆盖', () => {
  assert.match(SRC, /CONSOLE_SHOT_DIR/, '并发跑必须能把截图写到不同目录');
});

check('⑨ 所有等待都有超时上限，不会无限挂', () => {
  assert.match(SRC, /timeout:\s*\d{4,6}/, 'waitForFunction/goto 必须有明确 timeout');
  assert.doesNotMatch(SRC, /waitForFunction\([^)]*\)\s*;/, 'waitForFunction 必须带 options');
});

check('⑩ 导航点击成功仍单独校验', () => {
  assert.match(SRC, /ok\(['"]找到并点开/);
});

check('⑪ 无 JS 错误判据仍在（根修不许牺牲原有覆盖）', () => {
  assert.match(SRC, /ok\(['"]页面无 JS 错误/);
});

check('⑫ consoleToken 不打印、不落盘', () => {
  assert.doesNotMatch(SRC, /console\.(log|error)\([^)]*token/, 'token 不许出现在日志');
  assert.doesNotMatch(SRC, /writeFileSync\([^)]*token/, 'token 不许落盘');
});

// —— 第二轮：全套并发压垮桥接 API（/api/console/emotion 20s 超时）时的诚实降级 ——
check('⑬ 接口超时有 SKIP 通道（环境性失败不假红）', () => {
  assert.match(SRC, /SKIP/, '须有 SKIP 留痕');
  assert.match(SRC, /CONSOLE_LIVE/, '须有强制模式开关');
});

check('⑭ SKIP 只认传输层错误，不掩盖 HTTP 500 / 未授权', () => {
  assert.match(SRC, /请求超时|fetch failed|ECONNRESET/i, '须识别传输层错误特征');
  const m = SRC.match(/const ENV_FAIL = \/([^/]+)\//);
  assert.ok(m, '须有 ENV_FAIL 正则');
  assert.doesNotMatch(m[1], /接口连接失败/,
    'loadEmotion 把所有错误都包成「接口连接失败」，通用前缀不能当环境错误特征');
  assert.match(SRC, /ok\(['"]好感度表最多十人/, '正常路径的业务断言必须保留');
});

check('⑮ 强制模式不许 SKIP（真故障必须 FAIL）', () => {
  assert.match(SRC, /CONSOLE_LIVE\s*!==\s*['"]1['"]/, 'CONSOLE_LIVE=1 时不得降级');
});

check('⑯ SKIP 时后续依赖断言不假绿', () => {
  assert.match(SRC, /envSkipped/, '须有环境跳过标志');
  assert.match(SRC, /if\s*\(\s*!envSkipped/, '依赖接口的后继断言须在标志保护下');
});

check('⑰ 行为验证：HTTP 500 / 未授权不会被误判成环境性', () => {
  const m = SRC.match(/const ENV_FAIL = \/([^/]+)\//);
  assert.ok(m, '须能提取 ENV_FAIL 正则');
  const re = new RegExp(m[1], 'i');
  assert.equal(re.test('接口连接失败：HTTP 500 (Internal Server Error)'), false,
    '业务错误不许降级成 SKIP');
  assert.equal(re.test('接口连接失败：未授权'), false,
    '鉴权失败不许降级成 SKIP');
  assert.equal(re.test('请求超时（20 秒）：/api/console/emotion'), true,
    '真超时必须识别');
  assert.equal(re.test('fetch failed'), true, '传输层失败必须识别');
  assert.equal(re.test('接口连接失败：Failed to fetch'), true,
    '浏览器原生 Failed to fetch 也是传输层失败，必须识别');
});

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
