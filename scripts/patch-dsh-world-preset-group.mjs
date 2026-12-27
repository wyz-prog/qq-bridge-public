#!/usr/bin/env node
// ⚠️ 已并入 ~/.dsh/dsh-patches/dsh-world-three-tier/apply.mjs（dsh-world 单一幂等重跑入口）。
//    本脚本不再单独使用；升级 dsh-world 后直接跑 apply.mjs 即可同时恢复三层注入与 preset-group 两类修复。
/**
 * 让 dsh-world 认「一组 preset」，而不是只认一个。
 *
 * 为什么需要（2026-11-02）：
 *   dsh-world 的 belongsToWorld() 用 `header.agentPreset === config.agentPreset` 严格相等，
 *   决定「谁的 system prompt 里常驻她的人设（persona.md）+ 世界设定」，以及谁拿世界记忆。
 *   但「她的家」和「QQ 聊天」必须用**不同**的 preset：
 *     - 家 = qq-home（plugins: []，不挂 QQ 工具，省上下文，保留 read/write/bash）
 *     - QQ = qq-chat-v2（带 qq-tool-restrict 执行期白名单，必须守住）
 *   而 qq-chat-v2 的守卫会硬拒 read/write/bash 和 dsh-world 自己的工具，
 *   所以不能让家会话套上它 —— 于是只能让 dsh-world 支持名单。
 *
 * 改动（3 处，共约 15 行）：
 *   lib/archive.js       新增 isWorldPreset()；extractConversationRecords 的过滤改用它
 *   lib/sourceArchive.js belongsToWorld 与 catchUp 的内联判断改用它
 *   lib/index.js         Config 新增 agentPresets: string[]（默认 []，留空 = 旧行为）
 *
 * 安全性：agentPreset 保持单值语义（它仍是新建频道会话时写入会话头的 preset 名，
 *   见 index.js 的 createChannelSessions 调用，改成数组会把 header 写坏）。
 *   agentPresets 为空时 isWorldPreset 回落到 [agentPreset]，与改动前完全一致。
 *
 * ⚠️ dsh-world 装在 node_modules 里，`npm i` / 升级会覆盖本改动。
 *   重装后跑一次：node scripts/patch-dsh-world-preset-group.mjs
 *   加 --check 只检查不写（退出码 0=已应用 1=未应用）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh');
const LIB = path.join(DSH_HOME, 'profiles', 'desktop', 'node_modules', 'dsh-world', 'lib');

const HELPER = `/**
 * 一个 preset 名是否属于这个世界。
 * \`agentPresets\` 是「同一组」名单：她的家和 QQ 聊天都算她，默认工作区不算。留空则退回 \`agentPreset\` 单值，
 * 与旧行为完全一致。2026-11-02 加：原先只比单个 \`agentPreset\`，家和 QQ 只能二选一；而 qq-chat-v2 挂着
 * 执行期工具白名单（read/write/bash 会被硬拒），家会话套上它就干不了活，只能靠名单把两者归为一组。
 */
export function isWorldPreset(preset, config) {
    const group = Array.isArray(config.agentPresets) && config.agentPresets.length ? config.agentPresets : [config.agentPreset];
    return group.includes(preset);
}
`;

const PATCHES = [
  {
    file: 'archive.js',
    // 1) 插入 helper（放在 extractConversationRecords 之前）
    needs: (src) => src.includes('function isWorldPreset'),
    apply: (src) => {
      const anchor = 'export function extractConversationRecords(event, scope) {';
      if (!src.includes(anchor)) throw new Error('archive.js: 找不到 extractConversationRecords 锚点');
      return src.replace(anchor, HELPER + anchor);
    },
  },
  {
    file: 'archive.js',
    // 2) 过滤判断改用 helper
    needs: (src) => src.includes('scope.archiveScope && !isWorldPreset('),
    apply: (src) => {
      const from = "(!scope.archiveScope && header.agentPreset !== scope.agentPreset)";
      const to = '(!scope.archiveScope && !isWorldPreset(header.agentPreset, scope))';
      if (!src.includes(from)) throw new Error('archive.js: 找不到归档过滤判断');
      return src.replace(from, to);
    },
  },
  {
    file: 'sourceArchive.js',
    needs: (src) => src.includes('isWorldPreset } from "./archive.js"'),
    apply: (src) => {
      const from = 'import { extractConversationRecords } from "./archive.js";';
      const to = 'import { extractConversationRecords, isWorldPreset } from "./archive.js";';
      if (!src.includes(from)) throw new Error('sourceArchive.js: 找不到 import 行');
      return src.replace(from, to);
    },
  },
  {
    file: 'sourceArchive.js',
    needs: (src) => src.includes('return isWorldPreset(header.agentPreset, config)'),
    apply: (src) => {
      const from = 'return header.agentPreset === config.agentPreset && header.origin';
      const to = 'return isWorldPreset(header.agentPreset, config) && header.origin';
      if (!src.includes(from)) throw new Error('sourceArchive.js: 找不到 belongsToWorld 判断');
      return src.replace(from, to);
    },
  },
  {
    file: 'sourceArchive.js',
    needs: (src) => src.includes('!config.archiveScope && !isWorldPreset('),
    apply: (src) => {
      const from = '(!config.archiveScope && header.agentPreset !== config.agentPreset)';
      const to = '(!config.archiveScope && !isWorldPreset(header.agentPreset, config))';
      if (!src.includes(from)) throw new Error('sourceArchive.js: 找不到 catchUp 过滤判断');
      return src.replace(from, to);
    },
  },
  {
    file: 'index.js',
    needs: (src) => src.includes('agentPresets: z.array'),
    apply: (src) => {
      const from = "agentPreset: z.string().default('standard'), timeZone:";
      const to = "agentPreset: z.string().default('standard'), agentPresets: z.array(z.string()).default([]).description('同一组 preset 名单（她的家 + QQ 聊天）；留空只用 agentPreset 单值，与旧行为一致'), timeZone:";
      if (!src.includes(from)) throw new Error('index.js: 找不到 Config.agentPreset 定义');
      return src.replace(from, to);
    },
  },
];

const checkOnly = process.argv.includes('--check');
if (!fs.existsSync(LIB)) {
  console.error(`找不到 dsh-world/lib：${LIB}`);
  console.error('（用 DSH_HOME 指到 .dsh 所在目录，或确认 profile 名是 desktop）');
  process.exit(2);
}

let applied = 0, skipped = 0, failed = 0;
const byFile = new Map();
for (const patch of PATCHES) {
  const full = path.join(LIB, patch.file);
  if (!byFile.has(full)) byFile.set(full, fs.readFileSync(full, 'utf8'));
  const src = byFile.get(full);
  if (patch.needs(src)) {
    skipped += 1;
    console.log(`  已是目标状态  ${patch.file}  (${patch.needs.toString().slice(0, 0) || '检查命中'})`);
    continue;
  }
  try {
    byFile.set(full, patch.apply(src));
    applied += 1;
    console.log(`  ${checkOnly ? '待应用' : '已应用'}  ${patch.file}`);
  } catch (error) {
    failed += 1;
    console.error(`  失败  ${patch.file}: ${error.message}`);
  }
}

if (checkOnly) {
  console.log(`\n检查结果：待应用 ${applied} 处，已应用 ${skipped} 处，失败 ${failed} 处`);
  process.exit(applied === 0 && failed === 0 ? 0 : 1);
}

if (failed) {
  console.error('\n有失败项，未写入任何文件');
  process.exit(1);
}
if (applied === 0) {
  console.log('\n全部已应用，无需改动');
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
for (const [full, content] of byFile) {
  fs.writeFileSync(`${full}.bak-presetgroup-${stamp}`, fs.readFileSync(full));
  fs.writeFileSync(full, content);
  console.log(`写入 ${path.basename(full)}（原文件备份 .bak-presetgroup-${stamp}）`);
}
console.log(`\n完成：应用 ${applied} 处。重启 DSH 生效。`);
console.log('配置侧需要：cordis.patch.yml 的 dsh-world 加 agentPresets: [qq-home, qq-chat-v2]');
