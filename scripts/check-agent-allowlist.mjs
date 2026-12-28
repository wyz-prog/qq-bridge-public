#!/usr/bin/env node
// 防复发检查（2026-12-24）：MCP 工具实际打的 /api/ 路径，必须都在 console-route-table 的
// agent token 白名单里。漏一条的表现是「工具注册着、能力也有，但一调就 403 该接口仅控制台可用」——
// 视频抽帧 /api/video/frames 就是这么哑了一整段（她看不了别人发的视频）。
// 用法：node scripts/check-agent-allowlist.mjs   （退出码 0 = 全放行；1 = 有漏放行）
import fs from 'node:fs';
import path from 'node:path';
import { readRouteChain } from './lib/bridge-source.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const mcpDir = path.join(ROOT, 'src', 'mcp');

const paths = new Set();
for (const f of fs.readdirSync(mcpDir)) {
  if (!/\.(mjs|js)$/.test(f)) continue;
  const txt = fs.readFileSync(path.join(mcpDir, f), 'utf8');
  for (const line of txt.split('\n')) {
    if (line.trim().startsWith('//')) continue; // 注释里的示例路径不算真实调用
    for (const m of line.matchAll(/[`'"](\/api\/[A-Za-z0-9/_-]+)/g)) paths.add(m[1]);
  }
}

// 2026-12-27：派发链按语义段搬到 console-route-dispatch-*.js，agent 白名单段落在 dispatch-static。
// 读单个调用表已经读不到，改读整条派发链（readRouteChain 会剥掉各份 import 再拼）。
const table = readRouteChain();
const start = table.indexOf('const agentAllowed');
// 收尾判据找不到时不能默默算出空块（slice(start,-1) 会砍掉最后一字，白名单静默变短）——
// 审查建议 47a1796:24 收中：-1 必须显式报错退出，和「没读到白名单段」同等对待。
const end = start >= 0 ? table.indexOf('if (!agentAllowed)', start) : -1;
if (start < 0 || end < 0) {
  console.error('✘ 没读到 agent 白名单段（const agentAllowed … if (!agentAllowed)），脚本要跟着派发链改');
  process.exit(2);
}
const allowBlock = table.slice(start, end);
if (!allowBlock) { console.error('✘ 没读到 agent 白名单段，脚本要跟着 console-route-table.js 改'); process.exit(2); }

const prefixAllowed = (p) => {
  const segs = p.split('/').filter(Boolean); // ['api','video','frames']
  for (let i = segs.length - 1; i >= 1; i--) {
    if (allowBlock.includes(`'/${segs.slice(0, i).join('/')}/'`)) return true;
  }
  return false;
};

const bad = [];
for (const p of [...paths].sort()) {
  const ok = allowBlock.includes(`'${p}'`) || prefixAllowed(p);
  if (!ok) bad.push(p);
}
console.log(`MCP 侧 /api 路径 ${paths.size} 条，白名单外 ${bad.length} 条`);
if (bad.length) {
  console.log('漏放行（这些工具一调就 403）:');
  for (const b of bad) console.log('  - ' + b);
  process.exit(1);
}
console.log('✔ 全部已放行');
