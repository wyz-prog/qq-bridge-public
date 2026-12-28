#!/usr/bin/env node
/**
 * test-ai-sent-atomic.mjs — 样板模块 ai-sent.js 接入宿主原子写的判据。
 *
 *   S1 静态    —— ai-sent.js 必须 import atomic-write 且 flush 走 writeFileAtomic，
 *                 不再直接 writeFileSync(storeFile)。
 *   B1 行为    —— record 一条指纹后，落盘文件完整（JSON 可解析、entries 含该条），
 *                 且目录里不留随机后缀 .tmp。
 *
 * 运行：node scripts/test-ai-sent-atomic.mjs
 * 反向验证：把 ai-sent.js 的 writeFileAtomic 调用改回 writeFileSync，本脚本必须 FAIL。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SRC = path.resolve('src/ai-sent.js');
const results = [];
let pass = 0;
function ok(n) { pass++; results.push(['PASS', n]); }
function fail(n, e) { results.push(['FAIL', n + ' :: ' + (e?.message ?? e)]); }

async function main() {
  const code = fs.readFileSync(SRC, 'utf8');
  // S1 静态
  try {
    assert.match(code, /import\s*\{[^}]*writeFileAtomic[^}]*\}\s*from\s*['"]\.\/atomic-write\.js['"]/, '未 import writeFileAtomic');
    assert.match(code, /writeFileAtomic\s*\(/, 'flush 未调用 writeFileAtomic');
    assert.doesNotMatch(code, /fs\.writeFileSync\s*\(\s*storeFile/, '仍在直接 writeFileSync(storeFile)');
    ok('S1 静态：import + 调用 writeFileAtomic，无直接同步写');
  } catch (e) { fail('S1 静态', e); }

  // B1 行为：用临时文件，record 后等 flush（2000ms 节流）+ 余量
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sent-atomic-'));
  const file = path.join(dir, 'ai-sent.json');
  try {
    const { createAiSentLedger } = await import(pathToFileURL(SRC).href + '?t=' + Date.now());
    const ledger = createAiSentLedger(file);
    ledger.record('group:1129242008', '测试指纹 atomic [[face:微笑]]', Date.now());
    assert.equal(ledger.size(), 1, 'record 后内存里应有 1 条');
    await new Promise(r => setTimeout(r, 2300));
    assert.ok(fs.existsSync(file), '落盘文件不存在');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.entries?.length, 1, '落盘 entries 应含 1 条');
    const leftovers = fs.readdirSync(dir).filter(f => f !== 'ai-sent.json');
    assert.equal(leftovers.length, 0, '留下临时文件: ' + leftovers.join(','));
    ok('B1 行为：落盘完整 + 无临时残留');
  } catch (e) { fail('B1 行为', e); }

  fs.rmSync(dir, { recursive: true, force: true });
}

main().then(() => {
  console.log('\n=== 判据结果 ===');
  for (const [s, n] of results) console.log(`${s}  ${n}`);
  const failed = results.filter(r => r[0] === 'FAIL').length;
  console.log(`\n${pass}/${results.length} PASS`);
  process.exit(failed ? 1 : 0);
}).catch(e => { console.error('判据脚本自身异常：', e.message); process.exit(2); });
