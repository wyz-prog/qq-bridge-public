#!/usr/bin/env node
// setup-dsh MCP 条目回归（2026-12-21）
// 固化防复发：① 退役/按需拉起的 MCP 重跑 setup 后必须仍写 disabled: true，不被复活常驻；
// ② 现役 snowluma 保持启用；③ 脚本路径指向 src/mcp/ 新位置且文件真实存在。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mcpEntries } from '../scripts/setup-dsh.mjs';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
};

const text = mcpEntries();

// 按 id 切块：返回 { id: 块文本 }
function blocks(t) {
  const out = {};
  const re = /^\s*-\s*id:\s*(mcp-[a-z-]+)\r?\n([\s\S]*?)(?=^\s*-\s*id:|^\s*# === qq-bridge MCP END)/gm;
  let m;
  while ((m = re.exec(t))) out[m[1]] = m[2];
  return out;
}
const blocksById = blocks(text);

check('三条受管 MCP 都被渲染', () => {
  for (const id of ['mcp-snowluma', 'mcp-web-search-safe', 'mcp-qq-diary']) {
    assert.ok(blocksById[id], `缺少条目 ${id}`);
  }
});

check('snowluma 现役启用（不写 disabled）', () => {
  const b = blocksById['mcp-snowluma'];
  assert.ok(!/^\s*disabled:\s*true/m.test(b), 'snowluma 不应被禁用');
});

check('web-search-safe / qq-diary 重写后仍 disabled（不复活常驻）', () => {
  for (const id of ['mcp-web-search-safe', 'mcp-qq-diary']) {
    const b = blocksById[id];
    assert.match(b, /^\s*disabled:\s*true/m, `${id} 必须保留 disabled: true`);
  }
});

check('脚本路径指向 src/mcp/ 新位置且文件存在', () => {
  const scriptPaths = [...text.matchAll(/^\s*-\s+'?(.+\.js)'?\s*$/gm)].map((x) => x[1]);
  assert.ok(scriptPaths.length >= 3, `应至少 3 条脚本路径，得到 ${scriptPaths.length}`);
  for (const p of scriptPaths) {
    assert.match(p, /[\\/]src[\\/]mcp[\\/]/, `路径应在 src/mcp/ 下：${p}`);
    assert.ok(fs.existsSync(p), `脚本不存在：${p}`);
  }
});

console.log(`\nsetup-dsh MCP 条目：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
