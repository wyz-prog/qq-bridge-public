#!/usr/bin/env node
/**
 * role-check.mjs — "谁能动哪些文件"的清单与判定（2026-12-12，N4）
 *
 * 为什么需要（社区依据）：
 *   Azure 编排模式要求每个 specialist 绑定一组**明确工具**、边界写死，而不是靠 supervisor 自觉；
 *   OWASP 一类安全基线也把"最小权限"列为 agent 首要风险项。
 *   我们的现状是：主助手、子会话、图书馆维护三者都能改整个仓库，靠的是"我不会乱改"。
 *   一旦同时有四个会话在跑，这条约定没有任何约束力。
 *
 * 工具边界（2026-12-12，N19）：社区共识是"默认拒绝 + 按角色显式列工具"
 * （Microsoft 最小权限的工具绑定、AppSentinels 的 MCP 工具白名单、Anthropic「工具集最小且不重叠」）。
 * 所以 roles[].tools 是白名单：**没声明 = 不能调**，不是全放行。
 *
 * 本工具只做三件事：
 *   --matrix                打印角色清单，检查可写路径/工具清单是否成对（防止写成空表装样子）
 *   --role/--file           判定某角色能不能动某文件（给 task-lease guard 用）
 *   --role/--tool           判定某角色能不能调某工具（越权 exit 2）
 *
 * 边界：只读 JSON、只做字符串匹配，不写任何文件。
 * 覆盖诚实：只有设置了 ROLE 环境变量时才会被 guard 强制执行；不设时本工具只是参考。
 * 用法：
 *   node scripts/role-check.mjs --matrix [--json]
 *   node scripts/role-check.mjs --role sub --file src/bridge.js
 *   node scripts/role-check.mjs --role sub --tool script:bridge
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = process.env.ROLES_FILE || path.join(ROOT, 'config', 'roles.json');
const args = process.argv.slice(2);
const val = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const all = (name) => args.reduce((acc, a, i) => (a === name && args[i + 1] ? [...acc, args[i + 1]] : acc), []);
const JSON_OUT = args.includes('--json');

function globToRe(g) {
  const esc = g.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${esc}$`, 'i');
}
const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '');

function load() {
  try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return null; }
}

/** 判定一个路径是否命中一组 glob。绝对路径（带盘符）直接比，其余先转相对仓库根。 */
function hits(patterns, file) {
  const abs = norm(file);
  const rel = norm(path.relative(ROOT, path.resolve(file)));
  for (const g of patterns || []) {
    const re = globToRe(norm(g));
    if (/^[a-z]:/i.test(norm(g)) ? re.test(abs) : (re.test(rel) || re.test(abs))) return g;
  }
  return '';
}

const cfg = load();
if (!cfg || !cfg.roles) {
  const msg = `读不到角色清单：${CFG}`;
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: msg }));
  else console.error(msg);
  process.exit(3);
}

// 工具名只认三种形态 + 全局通配，避免"随便写个字符串就算有边界"。
//   fs:write               写文件（仍受 can 约束）
//   script:<脚本名>        跑仓库里 scripts/<名>.mjs
//   mcp:<server>:<tool>    调 MCP 工具（尾段可用 *）
const TOOL_RE = /^(fs:[a-z]+|script:[^:\s]+|mcp:[^:\s]+:[^:\s]+)$/;

/** 单段通配匹配：'script:*' 命中 'script:verify'，'mcp:kb-library:*' 命中 'mcp:kb-library:kb_read'。 */
function toolMatches(pattern, tool) {
  const p = norm(String(pattern || ''));
  const t = norm(String(tool || ''));
  if (!p || !t) return false;
  if (p === '*' || p === t) return true;
  if (!p.includes('*')) return false;
  const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
  return re.test(t);
}
const canTool = (roleCfg, tool) => (Array.isArray(roleCfg.tools) ? roleCfg.tools : []).some((p) => toolMatches(p, tool));
const hasWriteTool = (roleCfg) =>
  (Array.isArray(roleCfg.tools) ? roleCfg.tools : []).some((p) => p === '*' || p === 'fs:write');
const TOOL_HINT = '只认 fs:write / script:<名> / mcp:<server>:<tool> / *';

if (args.includes('--matrix')) {
  const issues = [];
  const roles = Object.entries(cfg.roles).map(([name, r]) => {
    const can = Array.isArray(r.can) ? r.can : [];
    const tools = Array.isArray(r.tools) ? r.tools : null;
    if (!can.length) issues.push(`${name} 的可写清单是空的（等于什么都不许动，写它干嘛）`);
    // 默认拒绝是设计，但"没写"和"有意写空"要能分辨，否则漏配一个角色永远没人发现
    if (!tools) issues.push(`${name} 未声明 tools —— 代码按默认拒绝处理；有意为之请写空数组`);
    else if (!tools.length) issues.push(`${name} 的 tools 是空清单（该角色什么工具都不能调，确认是有意的）`);
    for (const t of tools || []) {
      if (t !== '*' && !TOOL_RE.test(t)) issues.push(`${name} 的工具名不认识：${t}（${TOOL_HINT}）`);
    }
    // 两张表说的必须是同一件事：有写工具才有可写路径，反之亦然
    const write = hasWriteTool(r);
    if (write && !can.length) issues.push(`${name} 声明了写工具却没有可写路径`);
    if (!write && can.length) issues.push(`${name} 有可写路径却没有写工具（两张表不一致）`);
    return { name, label: r.label || '', can: can.length, tools: tools ? tools.length : 0 };
  });
  const out = { ok: !issues.length, config: path.relative(ROOT, CFG), roles, deny: cfg.deny || [], issues };
  if (JSON_OUT) { console.log(JSON.stringify(out, null, 2)); process.exit(out.ok ? 0 : 1); }
  console.log(`角色清单 — ${out.config}`);
  for (const r of roles) {
    console.log(`  ${r.name.padEnd(5)} ${String(r.can).padStart(2)} 条可写 / ${String(r.tools).padStart(2)} 个工具  ${r.label}`);
  }
  if ((cfg.deny || []).length) console.log(`  全局禁写：${cfg.deny.join('、')}`);
  for (const i of issues) console.log(`  ✗ ${i}`);
  process.exit(out.ok ? 0 : 1);
}

const role = val('--role') || process.env.ROLE || '';
const files = all('--file');
const tools = all('--tool');
if (!role || (!files.length && !tools.length)) {
  console.error('用法：--role <角色> --file <路径>／--tool <工具名>（均可多次）；或 --matrix');
  process.exit(3);
}
if (!cfg.roles[role]) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, role, error: `未知角色 ${role}` }));
  else console.error(`未知角色：${role}（清单里有 ${Object.keys(cfg.roles).join(' / ')}）`);
  process.exit(3);
}
// 名字都不合法时给 exit 3（工具自己出错），不混进"越界"（exit 2）——两者的处置完全不同
const badNames = tools.filter((t) => !TOOL_RE.test(t));
if (badNames.length) {
  const msg = `工具名不认识：${badNames.join('、')}（${TOOL_HINT}）`;
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, role, error: msg }));
  else console.error(msg);
  process.exit(3);
}

const denied = [];
for (const f of files) {
  const blockedBy = hits(cfg.deny, f);
  if (blockedBy) { denied.push({ kind: 'file', file: f, why: `命中全局禁写 ${blockedBy}` }); continue; }
  if (!hits(cfg.roles[role].can, f)) denied.push({ kind: 'file', file: f, why: `不在 ${role} 的可写清单内` });
}
for (const t of tools) {
  if (!canTool(cfg.roles[role], t)) denied.push({ kind: 'tool', tool: t, why: `不在 ${role} 的工具白名单内（默认拒绝）` });
}

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: !denied.length, role, files, tools, denied }, null, 2));
  process.exit(denied.length ? 2 : 0);
}
if (denied.length) {
  console.log(`✗ 角色 ${role} 越界（${denied.length} 个）：`);
  for (const d of denied) console.log(`    ${d.file || d.tool}  —— ${d.why}`);
  process.exit(2);
}
console.log(`✓ 角色 ${role} 可动 ${files.length} 个文件、可调 ${tools.length} 个工具`);
process.exit(0);
