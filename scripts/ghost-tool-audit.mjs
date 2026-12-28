#!/usr/bin/env node
/**
 * ghost-tool-audit.mjs —— 幽灵工具体检（2026-12-11）
 *
 * 背景：提示词里教模型调某个工具，但该工具从未在 MCP 注册，模型一调就
 * `unknown tool` 整回合作废；或被人格 preset 当成"我知道但被禁用了"反复念叨。
 * vision_describe 就是第一个被抓到的（提示词 8 处、注册 0 处）。
 *
 * 本脚本扫 src/ 全部 js/mjs：
 *   1. 收集 mcp-snowluma-safe.js 里真实注册/延迟注册的 qq_* 工具名；
 *   2. 收集所有文件里出现的 qq_* / 已知幽灵名（ask_qwen/ask_glm/ocr_image/vision_describe…）；
 *   3. 报出「被提及但未注册」= 幽灵候选，逐类标注误报/真幽灵。
 *
 * 只读，不改任何文件。退出码：0=无真幽灵，1=发现真幽灵。
 */
import fs from 'node:fs';
import path from 'node:path';
import { listSrcFiles } from './lib/src-files.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');
const SRC = path.join(ROOT, 'src');

// 非 qq_ 前缀、但模型常被诱导去调的幽灵工具名（DSH 插件/其他 MCP 的名字）
const GHOST_NAMES = [
  'vision_describe', 'ask_qwen', 'ask_glm', 'ocr_image',
  'list_mcp_resources', 'shell', 'mcp__snowluma__vision_describe',
];

// 这些是"提及但未注册"里的合法情况，不算幽灵：
//  - qq_diary_* : 独立 MCP 服务 mcp-qq-diary.js 自己注册（不在 snowluma 表里）
//  - 通配符/片段（qq_guide_ / qq_life / qq_memory_）: 文档里的模式写法，不是具体工具
//  - qq_send_file/qq_send_group/qq_send_private : v2 HTTP 端点简写，真名是 *_message
//  - qq_tools_activate : 2026-11-26 已删除，只在"已删除"注释里出现
const KNOWN_OK = /^qq_diary_|^qq_tools_activate$|^qq_guide_$|^qq_life$|^qq_life_forget$|^qq_memory_$|^qq_send_file$|^qq_send_group$|^qq_send_private$/;

function collect() {
  const files = listSrcFiles(SRC).map((p) => path.relative(SRC, p).replace(/\\/g, '/'));
  const safe = fs.readFileSync(path.join(SRC, 'mcp/mcp-snowluma-safe.js'), 'utf8');
  const registered = new Set();
  // snowluma 表里所有 qq_ 字面量（含 lazy registry / server.tool 名）
  for (const m of safe.matchAll(/['"](qq_[a-z0-9_]+)['"]/g)) registered.add(m[1]);
  // 提及表：name -> Set(file)
  const mentioned = new Map();
  const add = (name, file) => {
    if (!mentioned.has(name)) mentioned.set(name, new Set());
    mentioned.get(name).add(file);
  };
  for (const f of files) {
    const text = fs.readFileSync(path.join(SRC, f), 'utf8');
    // 去掉纯注释行再扫——注释里的工具名不会进提示词，不算幽灵。
    // （保留字符串里出现的名字：那才是模型真能看到的提示词。）
    const live = text.split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n');
    for (const m of live.matchAll(/\b(qq_[a-z0-9_]+)\b/g)) add(m[1], f);
    for (const g of GHOST_NAMES) {
      const re = new RegExp(`(?<![a-zA-Z0-9_])${g}(?![a-zA-Z0-9_])`, 'g');
      if (re.test(live)) add(g, f);
    }
  }
  return { registered, mentioned, fileCount: files.length };
}

const { registered, mentioned, fileCount } = collect();
const ghosts = [...mentioned.keys()]
  .filter((n) => !registered.has(n) && !KNOWN_OK.test(n))
  .sort();

console.log(`扫描 ${fileCount} 个源文件；snowluma 注册 ${registered.size} 个 qq_ 工具；被提及 ${mentioned.size} 个名字。`);
if (!ghosts.length) {
  console.log('✅ 未发现幽灵工具。');
  process.exit(0);
}
console.log('⚠️  幽灵候选（被提及但未注册，且非已知误报）：');
for (const g of ghosts) {
  const where = [...mentioned.get(g)].join(', ');
  const isNamed = GHOST_NAMES.includes(g);
  console.log(`  - ${g}  ${isNamed ? '[高危:非qq_幽灵名]' : ''} <- ${where}`);
}
process.exit(1);
