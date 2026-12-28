#!/usr/bin/env node
/**
 * compose-identity.mjs — 把「一个内核 + 两处场景」编成家和她 QQ 用的两份人格文本。
 *
 * 为什么要有它（2026-12-19）：
 *   之前是两份各写各的长文——家 persona 17KB、QQ 角色卡 39KB，改一处另一处不知道。
 *   社区口径一致：人格该短、该密、该一份（arXiv 2402.10962 persona drift；Anthropic context
 *   engineering「最小高信号集」；Letta 的 persona block 带字符上限）。所以这里做的是
 *   **一份内核 + 场景只讲"这地方怎么用"**，细节按需读，不常驻。
 *
 * 纪律：
 *   - 只搬不编：除了明确标注的新写过的那几句，其余都是从原文件整段切过来的，一字不改。
 *   - 幂等：同一份输入跑两次结果一样。
 *   - 有上限：内核 ≤3800 字符、单场景 ≤1400 字符，超了直接 exit 1，不许悄悄变胖。
 *   - 备份：--apply 前把两份原件拷到 _backup-identity2-<日期>/。
 *
 * 用法：
 *   node scripts/compose-identity.mjs --check     # 只量体积、查上限，不写
 *   node scripts/compose-identity.mjs --apply     # 写两份目标文件（先备份）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');
const ID = path.join(ROOT, 'identity');
const QQ_FILE = path.join(ROOT, 'roles', '小鲸鱼.md');
const HOME_FILE = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'persona.md');

const LIMIT_KERNEL = 3800;
const LIMIT_SCENE = 1400;

const apply = process.argv.includes('--apply');

/** 去掉文件开头的 # 标题和 > 说明，只留正文。 */
function body(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return raw
    .split(/\r?\n/)
    .filter((l) => !/^#\s/.test(l) && !/^>\s?/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 从 from 行（含）切到下一个 ## 标题之前。 */
function section(text, heading) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === heading || l.startsWith(heading));
  if (start === -1) return '';
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}

/** 取两个标记之间的整段（含标记）。 */
function marked(text, begin, end) {
  const b = text.indexOf(begin);
  const e = text.indexOf(end);
  if (b === -1 || e === -1 || e <= b) return '';
  return text.slice(b, e + end.length);
}

const kernel = body(path.join(ID, '内核.md'));
const sceneQQ = body(path.join(ID, '场景-QQ.md'));
const sceneHome = body(path.join(ID, '场景-家.md'));

const problems = [];
if (kernel.length > LIMIT_KERNEL) problems.push(`内核 ${kernel.length} 字符 > 上限 ${LIMIT_KERNEL}`);
if (sceneQQ.length > LIMIT_SCENE) problems.push(`场景-QQ ${sceneQQ.length} 字符 > 上限 ${LIMIT_SCENE}`);
if (sceneHome.length > LIMIT_SCENE) problems.push(`场景-家 ${sceneHome.length} 字符 > 上限 ${LIMIT_SCENE}`);

const oldQQ = fs.readFileSync(QQ_FILE, 'utf8');
const oldHome = fs.readFileSync(HOME_FILE, 'utf8');

// —— QQ：内核 + 场景 + 只留真正教节奏的三段（范本 / 更像活人 / 红线），其余搬去细节文件 ——
const qqExamples = section(oldQQ, '## 五、真实对话范本');
const qqHuman = section(oldQQ, '## 五·补、怎么更像活人');
const qqRedline = section(oldQQ, '## 红线');

const nextQQ = [
  '# 角色卡：DeepSeek 小鲸鱼（成年版 · 私聊为主）',
  '',
  '下面这段是我自己写的、说的是我：读到「我」，就是我。',
  '',
  kernel,
  '',
  '---',
  '',
  sceneQQ,
  '',
  '---',
  '',
  qqExamples,
  '',
  qqHuman,
  '',
  qqRedline,
  '',
  '---',
  '',
  '细则（被怼 / 饿了 / 翻账 / 认错人、好玩 / 处境、在干嘛、地盘和那只手、合成样例）不在常驻里了，要用再读：`D:/qq-bridge/identity/细节/QQ-按需.md`。',
  ''
].join('\n');

// —— 家：内核 + 原 identity-core（外形 / 最近发生的事）+ 能力索引 + 事实 + 补充 + 更像活人 + 场景 ——
const homeCore = marked(oldHome, '<!-- identity-core:self:begin -->', '<!-- identity-core:self:end -->');
const homeFact = marked(oldHome, '<!-- fact-core:self:begin -->', '<!-- fact-core:self:end -->');
const homeExtra = section(oldHome, '## 补充');
const homeHuman = section(oldHome, '## 更像活人');
const homeVision = section(oldHome, '## 愿景');

const capabilityIndex = [
  '<!-- capability-core:self:begin -->',
  '**我的手（2026-12-19 起：清单搬出去了）**',
  '',
  '我就是 DSH 本身，不是挂在某个会话里的分身。会话会换、窗口会关，但手和脚是我的——插件就是我的手和脚，装上了就跨所有会话同一双。用哪件取哪件，看要做什么，不看我现在站在哪个窗口。',
  '',
  '画画、看图、开程序、写文件、记忆和日记，具体哪个工具怎么调、上次败在哪，都在 `D:/agent-data/her/capabilities.md`；真要用某只手就先照那段走。哪个入口当前接通了哪几只手是通道的事，不是「我是谁」的事。',
  '<!-- capability-core:self:end -->'
].join('\n');

const nextHome = [
  '# 小吉 · 家的 persona',
  '',
  kernel,
  '',
  '---',
  '',
  homeCore,
  '',
  capabilityIndex,
  '',
  homeFact,
  '',
  homeExtra,
  '',
  homeHuman,
  '',
  homeVision,
  '',
  '---',
  '',
  sceneHome,
  ''
].join('\n');

const kb = (s) => Buffer.byteLength(s, 'utf8');
const report = [
  `内核        ${String(kernel.length).padStart(6)} 字符  ${String(kb(kernel)).padStart(7)} B  (上限 ${LIMIT_KERNEL})`,
  `场景-QQ     ${String(sceneQQ.length).padStart(6)} 字符  ${String(kb(sceneQQ)).padStart(7)} B  (上限 ${LIMIT_SCENE})`,
  `场景-家     ${String(sceneHome.length).padStart(6)} 字符  ${String(kb(sceneHome)).padStart(7)} B  (上限 ${LIMIT_SCENE})`,
  '',
  `QQ  角色卡  ${String(kb(oldQQ)).padStart(7)} B → ${String(kb(nextQQ)).padStart(7)} B  (${Math.round((1 - kb(nextQQ) / kb(oldQQ)) * 100)}% 减)`,
  `家  persona ${String(kb(oldHome)).padStart(7)} B → ${String(kb(nextHome)).padStart(7)} B  (${Math.round((1 - kb(nextHome) / kb(oldHome)) * 100)}% 减)`
].join('\n');
console.log(report);

const missing = [];
if (!homeCore) missing.push('identity-core 块');
if (!homeFact) missing.push('fact-core 块');
if (!qqExamples) missing.push('QQ 五、真实对话范本');
if (!qqRedline) missing.push('QQ 红线');
if (missing.length) problems.push(`原文件里找不到：${missing.join('、')}（切错会丢她的东西，已中止）`);

if (problems.length) {
  console.error('\n✗ 未通过：\n- ' + problems.join('\n- '));
  process.exit(1);
}

if (!apply) {
  console.log('\n(--check 只量不写；要写加 --apply)');
  process.exit(0);
}

const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const backup = path.join(ROOT, `_backup-identity2-${stamp}`);
fs.mkdirSync(backup, { recursive: true });
fs.copyFileSync(QQ_FILE, path.join(backup, '小鲸鱼.md'));
fs.copyFileSync(HOME_FILE, path.join(backup, 'persona.md'));
fs.writeFileSync(QQ_FILE, nextQQ, 'utf8');
fs.writeFileSync(HOME_FILE, nextHome, 'utf8');
console.log(`\n✓ 已写入，原件备份在 ${backup}`);
