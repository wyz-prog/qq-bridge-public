#!/usr/bin/env node
// test-doubao-checkin-console.mjs — 豆包签到控制台显示回归。
// 根因：web 脚本真签只写 guard，不写控制台读的 doubao-checkin.json；
// 且 web 账号 label（账号1-率土mz/账号2）与 dock label（豆包账号 1/豆包账号2）不匹配，
// 控制台 resultByLabel[r.label] 永远命中不了 → 一直显示 11:53 老 CDP 的 frozen 误报。
// 按本区惯例：从脚本原样切纯函数段真跑，不手抄实现。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'doubao-web-checkin.mjs'), 'utf8');
const LINES = SRC.split(/\r?\n/);
let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};
const START = (l) => l.startsWith('function buildCheckinResultFile(');
const END = (l) => l.startsWith('async function signOne(');
const a = LINES.findIndex(START);
const b = LINES.findIndex(END, a + 1);
assert.ok(a >= 0 && b > a, '找不到 buildCheckinResultFile 切段边界：脚本结构变了要同步改用例');
const SEG = LINES.slice(a, b).join('\n');

const DOCK = {
  accountPoolIds: ['7398880e-fb47-4eee-8ed7-a591590541a3', 'a71a4204-fd4a-4dd9-ae8a-de717dcf4ad2'],
  accounts: [
    { id: '7398880e-fb47-4eee-8ed7-a<qq-id>a3', label: '豆包账号 1' },
    { id: 'a71a4204-fd4a-4dd9-ae8a-de717dcf4ad2', label: '豆包账号2' },
  ],
};
const NOW = Date.parse('2026-12-05T16:52:22+08:00');
const factory = new Function('bjDate', `${SEG}\nreturn { buildCheckinResultFile };`);
const h = factory((at = Date.now()) => new Date(at + 8 * 3600_000).toISOString().slice(0, 10));
const build = (results, dock = DOCK, at = NOW) => h.buildCheckinResultFile(results, dock, at);

console.log('\n── 结果文件映射 ──');

check('profile 按池序映射到 dock 的 id/label（控制台能按 label 命中）', () => {
  const out = build([
    { profile: 'User Data/Default', label: '账号1-率土mz', status: 'success', reason: '签到成功' },
    { profile: 'ac2/Default', label: '账号2', status: 'success', reason: '签到成功' },
  ]);
  assert.strictEqual(out.date, '2026-12-05');
  assert.deepStrictEqual(out.results.map((r) => r.label), ['豆包账号 1', '豆包账号2']);
  assert.strictEqual(out.results[1].id, 'a71a4204-fd4a-4dd9-ae8a-de717dcf4ad2');
  assert.strictEqual(out.results[1].profile, 'ac2/Default');
});

check('success 状态透传：控制台 signed 判据能识别', () => {
  const out = build([{ profile: 'ac2/Default', status: 'success', reason: '签到成功' }]);
  const r = out.results[0];
  assert.ok(r.status === 'success' || r.status === 'already', `控制台应判已签，实得 ${r.status}`);
});

check('frozen 状态与原因透传：控制台显示风控熔断而不是误报未签', () => {
  const out = build([{ profile: 'ac2/Default', status: 'frozen', reason: '风控码 710010702，熔断 24h' }]);
  assert.strictEqual(out.results[0].status, 'frozen');
  assert.ok(out.results[0].reason.includes('710010702'));
});

check('结果文件零凭证：不含 sessionid / cookie / token 原文', () => {
  const out = build([{
    profile: 'ac2/Default', status: 'success', reason: '签到成功',
    sessionid: 'SECRET_SESSION', cookies: [{ name: 'sessionid', value: 'SECRET' }], token: 'SECRET_TOKEN',
  }]);
  const s = JSON.stringify(out);
  assert.ok(!s.includes('SECRET'), `结果文件泄露凭证：${s}`);
});

console.log('\n── 调用点 ──');

check('主流程确实写控制台读的结果文件（防调用点被删还绿）', () => {
  assert.ok(SRC.includes('buildCheckinResultFile('), '缺结果文件构造函数调用');
  assert.ok(SRC.includes('writeCheckinResult('), '缺结果文件写入调用');
  assert.ok(SRC.includes("'doubao-checkin.json'"), '结果文件名不对，控制台读不到');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
