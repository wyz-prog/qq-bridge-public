#!/usr/bin/env node
// setup-dsh MCP 条目回归（2026-12-21，2026-12-27 跟随工具面退役更新）
// 固化防复发：① 三条受管 MCP 重跑 setup 后必须仍写 disabled: true，不被复活常驻；
// ② 脚本路径指向 src/mcp/ 新位置且文件真实存在。
// ② 之变：原来的断言是「现役 snowluma 保持启用」。`f29e16f3`（12-27 退役两个 MCP 门面）
// 把 `qq_*` 共 57 个工具写进 dsh/mcp-retired.json，mcp-snowluma 门面起来也没有工具可挂，
// 于是同笔改成 disabled: true —— 但那一笔没同步改本测试，verify 从这里开始红。
// 现状口径：三条都 disabled。将来要复活 snowluma，两处一起改（见 setup-dsh.mjs 的注释）：
//   ① 本文件与 profile 里的 disabled 改回 false；② 从 dsh/mcp-retired.json 删掉要复活的名字。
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

check('三条受管 MCP 重跑后仍 disabled（不复活常驻）', () => {
  for (const id of ['mcp-snowluma', 'mcp-web-search-safe', 'mcp-qq-diary']) {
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
