#!/usr/bin/env node
// DSH profile MCP 脚本路径对账闸（2026-12-21，#89 / 本轮根因防复发）
//
// 本轮现场根因：P1 第十二族把 mcp-*.js 从 src/ 平铺迁到 src/mcp/，但 DSH profile
// `cordis.patch.yml` 里五条 MCP 的 args 还指向旧平铺路径；脚本文件已不存在 → stdio
// 子进程 spawn 不到 → 整个 snowluma 工具面在 DSH 侧全部 unknown tool，只剩一代插件
// 可见，模型看不到现役工具只能猜别名被拒。现有 mcp-command-check 插件只往日志写
// 一行、不进 CI，掉线三天没人看。
//
// 本闸把这件事变成可重复跑的静态检查：扫 patch.yml 里 command / args 的绝对路径，
// 文件缺失就 exit 1（进 check:core）。文件再搬家后，CI 直接红，不再静默掉线。
//
// 容错：patch.yml 不存在（干净检出 / 非本机环境）→ 跳过，exit 0，不拦。
// 用法：
//   node scripts/check-mcp-patch-paths.mjs
//   node scripts/check-mcp-patch-paths.mjs --json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const _ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const PATCH = path.join(HOME, 'profiles', 'desktop', 'cordis.patch.yml');

function stripValue(raw) {
  let value = String(raw).trim();
  if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
    value = value.slice(1, -1);
  }
  return value.trim();
}

function isAbsolutePath(value) {
  // 2026-12-21：原来只认 Windows 语法（/srv/ / \\host），在 Linux 上 /home/... 一律被跳过，
  // 于是这道闸在非 Windows 机器上是**静默空转**（一个都不查、还报 OK）。三种语法都认。
  return path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value);
}

function hasPlaceholder(value) {
  return value.includes('{{') || value.includes('${') || value.includes('%') || value.includes('<');
}

// 解析 patch.yml 文本，返回 { checked, missing }：只认 command / args 绝对路径。
export function collectPatchMissing(text) {
  const checked = [];
  const missing = [];
  const check = (value) => {
    if (!value || !isAbsolutePath(value) || hasPlaceholder(value)) return;
    checked.push(value);
    if (!fs.existsSync(value)) missing.push(value);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const command = /^command:\s*(.+)$/.exec(line);
    if (command) { check(stripValue(command[1])); continue; }
    const item = /^-\s+(.+)$/.exec(line);
    if (item) check(stripValue(item[1]));
  }
  return { checked, missing };
}

function main() {
  if (!fs.existsSync(PATCH)) {
    const out = { skipped: true, reason: 'patch.yml 不存在（非本机环境 / 干净检出）', checked: 0, missing: [] };
    if (asJson) console.log(JSON.stringify(out));
    else console.log(`[check-mcp-patch-paths] 跳过：${out.reason}`);
    return 0;
  }

  const text = fs.readFileSync(PATCH, 'utf8');
  const { checked, missing } = collectPatchMissing(text);

  if (missing.length === 0) {
    const out = { skipped: false, checked: checked.length, missing: [] };
    if (asJson) console.log(JSON.stringify(out));
    else console.log(`[check-mcp-patch-paths] OK 检查 ${checked.length} 个 MCP 引用路径，全部存在`);
    return 0;
  }

  const out = { skipped: false, checked: checked.length, missing };
  if (asJson) console.log(JSON.stringify(out));
  else {
    console.error(`[check-mcp-patch-paths] 缺失 ${missing.length} 个 MCP 引用路径（共检查 ${checked.length}）：`);
    for (const value of missing) console.error(`  ✗ ${value}`);
    console.error('→ 脚本文件已搬家/删除，但 patch.yml 还指旧路径；把 args 对齐到现役文件，或退役该 MCP 条目。');
  }
  return 1;
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
