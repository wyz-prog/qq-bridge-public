#!/usr/bin/env node
// check-mcp-patch-paths 解析回归（2026-12-21）
// 固化：command/args 绝对路径存在性校验、占位符与非绝对参数跳过、坏路径被抓。
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectPatchMissing } from '../scripts/check-mcp-patch-paths.mjs';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
};

const selfPath = fileURLToPath(import.meta.url); // 一条真实存在的本地路径（Windows / Linux 都是绝对路径）
// 不吃 TEMP：CI 上 TEMP 可能没设，'' 会退化成相对路径、判据就变成"永远不难为绝对路径"。
const badPath = path.resolve(os.tmpdir(), '__mcp-patch-missing__.js');

check('存在路径不误报，缺失路径被抓', () => {
  // command 用 process.execPath：写死 /srv/tools\node\node.exe 在 Linux runner 上不存在，
  // 会多出一条 missing，判据就变成「只在本机绿」（实证 run 50666478315）。
  const text = [
    'mcpServers:',
    '  a:',
    `    command: ${process.execPath}`,
    '    args:',
    `      - ${selfPath}`,
    `      - ${badPath}`,
  ].join('\n');
  const { checked, missing } = collectPatchMissing(text);
  assert.ok(checked.includes(selfPath), '存在路径应计入 checked');
  assert.deepEqual(missing, [badPath], '只应抓缺失那条');
});

check('POSIX 绝对路径也算绝对（非 Windows 机器上不许静默空转）', () => {
  const posixMissing = '/__mcp-patch-missing__/mcp.js';
  const { checked, missing } = collectPatchMissing(['    args:', `      - ${posixMissing}`].join('\n'));
  assert.ok(checked.includes(posixMissing), 'POSIX 绝对路径应计入 checked');
  assert.deepEqual(missing, [posixMissing]);
});

check('占位符路径跳过，不计入 checked', () => {
  const text = ['    args:', '      - /srv/\{{home}}\\mcp.js', '      - /home/user\\x.js'].join('\n');
  const { checked, missing } = collectPatchMissing(text);
  assert.equal(checked.length, 0, '占位符应跳过');
  assert.equal(missing.length, 0);
});

check('非绝对参数（--flag）跳过', () => {
  const text = ['    args:', '      - --stdio', '      - --timeout 3000'].join('\n');
  const { checked, missing } = collectPatchMissing(text);
  assert.equal(checked.length, 0);
  assert.equal(missing.length, 0);
});

check('注释行与空行忽略', () => {
  const text = ['# - ' + badPath, '', '   '].join('\n');
  const { checked, missing } = collectPatchMissing(text);
  assert.equal(checked.length, 0);
  assert.equal(missing.length, 0);
});

console.log(`\nMCP patch 路径对账闸：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
