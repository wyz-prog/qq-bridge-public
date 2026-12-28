#!/usr/bin/env node
// patch-dsh-world-identity-anchor.mjs — 把 dsh-world 里那条顶层静态 import 换成惰性加载，可重复执行。
//
// 背景（2026-12-28 根修）：
//   dsh-world/lib/promptSection.js 顶层原本写着
//     import { renderIdentityAnchorFromFile } from 'file:///D:/qq-bridge/src/identity-anchor.mjs';
//   Electron 的 ESM 解析器（asar patch）解析这条「进程外绝对路径」时回 ERR_MODULE_NOT_FOUND
//   （文件确实存在，纯 node 也能 import 成功，只有宿主解析器解析不了）。
//   顶层静态 import 一失败，**整个 dsh-world entry 加载失败**，现场每条启动日志都写着：
//     dsh-world (dsh-world): failed to import: Cannot find module '/srv/qq-bridge\src\identity-anchor.mjs'
//   后果：「她活在世界里」的整套能力（生活线、闹钟、日程、活动流水、世界会话提示词）全线停摆——
//   life.json 从 2026-12-27 19:24 起 19 小时没再被写过，activity 一天一个文件都没有，
//   桥接侧 her-life-clock 只能反复投旧账，「她的一天」空转。
//
// 为什么走 patch：dsh-world 是装出来的包，DSH 升级/重装会整份覆盖。写成幂等 patch 脚本，
// 升级后重跑一次即可，不用回忆改过哪几行。
//
// 用法：
//   node scripts/patch-dsh-world-identity-anchor.mjs [--dry-run] [--profile-dir <目录>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARK = '[identity-anchor-lazy-patch]';

// 锚点模块的绝对路径只写这一处（2026-12-28 审查建议）：原来 ANCHOR 与 PATCHED 里各写一遍，
// 搬家或改目录时会只改到一半，补丁打出一个 import 不到的模块。
const ANCHOR_URL = 'file:///D:/qq-bridge/src/identity-anchor.mjs';

const ANCHOR = `import { renderIdentityAnchorFromFile as __idAnchorFromFile } from '${ANCHOR_URL}';`;

const PATCHED = `// ${MARK} 2026-12-28：顶层静态 import 换成惰性异步加载。
// 原因见 scripts/patch-dsh-world-identity-anchor.mjs 文件头：宿主 ESM 解析器解析不了进程外绝对路径，
// 顶层 import 一失败整个 dsh-world entry 都不加载，生活线随之下线。锚点是锦上添花，不该有权拖死世界插件。
let __idAnchorFromFile = null;
const __idAnchorModule = '${ANCHOR_URL}';
void import(__idAnchorModule)
    .then(mod => { __idAnchorFromFile = mod.renderIdentityAnchorFromFile; })
    .catch(error => {
        console.warn(\`[identity-anchor] 锚点模块加载失败，按空锚点降级（世界插件不受影响）：\${error && error.message ? error.message : error}\`);
    });`;

function candidateFiles(profileDir) {
  const roots = [];
  if (profileDir) roots.push(profileDir);
  const dataProfile = 'D:/agent-data/.dsh/profiles/desktop';
  if (fs.existsSync(dataProfile)) roots.push(dataProfile);
  const homeProfile = path.join(os.homedir(), '.dsh', 'profiles', 'desktop');
  if (fs.existsSync(homeProfile)) roots.push(homeProfile);
  const out = [];
  for (const root of roots) {
    const file = path.join(root, 'node_modules', 'dsh-world', 'lib', 'promptSection.js');
    if (fs.existsSync(file)) out.push(file);
  }
  return [...new Set(out)];
}

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const profileIdx = argv.indexOf('--profile-dir');
const profileArg = profileIdx >= 0 ? argv[profileIdx + 1] : undefined;

const files = candidateFiles(profileArg);
if (files.length === 0) {
  console.error('patch-dsh-world-identity-anchor: 没找到 dsh-world/lib/promptSection.js');
  process.exit(1);
}

let changed = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  if (src.includes(MARK)) {
    console.log(`patch-dsh-world-identity-anchor: 已打过 → ${file}`);
    continue;
  }
  if (!src.includes(ANCHOR)) {
    console.error(`patch-dsh-world-identity-anchor: 锚点不匹配（dsh-world 版本变了？）→ ${file}`);
    process.exit(2);
  }
  if (dryRun) {
    console.log(`patch-dsh-world-identity-anchor: [dry-run] 会换成惰性加载 → ${file}`);
    continue;
  }
  fs.writeFileSync(`${file}.tmp-${process.pid}`, src.replace(ANCHOR, PATCHED), 'utf8');
  // 原子写（2026-12-28 审查建议）：同目录临时文件写完再 rename。
  // 半截的 promptSection.js 会让整个 dsh-world entry 加载失败，比不补更糟。
  fs.renameSync(`${file}.tmp-${process.pid}`, file);
  changed += 1;
  console.log(`patch-dsh-world-identity-anchor: 已打补丁 → ${file}`);
}

if (!dryRun && changed === 0) {
  console.log('patch-dsh-world-identity-anchor: 所有目标都已是最新，无需改动');
}
