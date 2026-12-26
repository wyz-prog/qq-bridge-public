// scripts/kb-lookup.mjs
// 【已退役为指针】本文件原为项目内资料库倒排检索脚本，但 ~/.workbuddy/kb/kb-library.mjs
// 已是跨会话的权威检索入口：按「用户原话症状」召回，且覆盖所有项目（含本项目的
// knowledge-base/cases）。为不重复建设（全局高频坑#3：同一个东西存在两份），这里改为
// 转发到 kb-library，保留命令兼容，逻辑单一来源在 kb-library。
//
// 用法与原一致:  node scripts/kb-lookup.mjs <关键词...> [--top N] [--json]
//   实际执行:    node ~/.workbuddy/kb/kb-library.mjs search <关键词...>
// 建议以后直接用下面这条，跳过转发层。

import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const KB_LIBRARY = path.join(os.homedir(), '.workbuddy', 'kb', 'kb-library.mjs');
const NODE = process.execPath;

// kb-lookup 的参数翻译为 kb-library 的 `search` 子命令：去掉 kb-lookup 专有开关，只转关键词。
const tokens = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (tokens.length === 0) {
  console.error('用法: node scripts/kb-lookup.mjs <关键词...>');
  console.error('（此命令已转发到 kb-library.mjs search；建议直接用下面这条）');
  console.error(`node ${KB_LIBRARY} search <关键词...>`);
  process.exit(2);
}

try {
  const out = execFileSync(NODE, [KB_LIBRARY, 'search', ...tokens], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (out) process.stdout.write(out);
} catch (e) {
  if (e.stdout) process.stdout.write(e.stdout);
  if (e.stderr) process.stderr.write(e.stderr);
  process.exit(e.status ?? 1);
}
