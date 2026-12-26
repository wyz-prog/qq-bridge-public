#!/usr/bin/env node
// 闸1｜工具名一致性静态对账：提示词 / preset 文本里点名的工具名，必须能对上现役放行清单。
//
// 事由（2026-12-20 真现场）：QQ 收发早换成自家插件（qq_say / tell_him / read_chat…），
// 但注入文案与 preset 常驻段里仍残留已下线的旧外挂名（qq_send_message / qq_mark_read /
// qq_wait_for_messages / qq_set_wake_config / mcp__snowluma__*）。模型在清单里找不到旧名，
// 又没顺势改用现役名，于是只写正文、零出站。当时现有闸只守"执行期白名单"和"restrict 假名
// 对账"，**没有一条静态闸核对"文本引用名 ↔ 现役名单"**，旧名一路溜到运行时才暴露。
//
// 判据（不猜，单一事实源）：
//   1. 现役裸名 / 现役 MCP 前缀从 qq-tool-restrict.mjs 的 ACTIVE_TOOL_INDEX 单向导入，
//      不在本脚本另抄一份名单（两份名单必然漂移）。
//   2. 退役黑名单只登记"已下线、自家插件现役清单不覆盖"的核心发送/收尾/等待/唤醒族；
//      列举/资料卡/空间等旧外挂名归"未知名黄"，退役决策留到 P3 对照表桶3/4。
//   3. 命中退役名 → 红（CI exit 1）；现役名 → 过；既不在现役也不在退役 → 黄（先只报告不拦，
//      跑稳一周再收紧成红，见方案文档闸1 待拍板点）。
//   4. 现役数据源导入失败或为空 → 直接红（教训 §0b2b35：闸找不到数据源不许跳过假绿）。
//
// 边界（第一版）：
//   - 扫"进 prompt 的活文案源码"与 preset 真源 agent.cordis.yml；后端兼容/实现层
//     （src/mcp、console-routes、mux、reply、text、memory、emotion…）归 P3 退役阶段再扫。
//   - 整行注释跳过；同行带否定语境（"不要用 qq_mark_read"）的退役名走豁免，不算红。
//
// 用法：node scripts/check-tool-prompt-consistency.mjs [根目录] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { ACTIVE_TOOL_INDEX, chatToolAllowed } from '../plugins/qq-agent-presets/qq-tool-restrict.mjs';

const FLAG_RE = /^--/;
const positional = process.argv.slice(2).filter((a) => !FLAG_RE.test(a));
const ROOT = positional[0] || process.cwd();
const AS_JSON = process.argv.includes('--json');
// 默认只报告不拦：存量旧名随 #87/#88 清完前，新闸先跑稳一周；--strict 才把退役红判成 CI 失败。
const STRICT = process.argv.includes('--strict');

// ── 数据源兜底：现役索引空了就是白名单模块被改坏，不许假绿跳过 ──────────────
if (!ACTIVE_TOOL_INDEX || !Array.isArray(ACTIVE_TOOL_INDEX.exact) || !ACTIVE_TOOL_INDEX.exact.length) {
  console.error('❌ 现役工具索引为空：qq-tool-restrict.mjs 的 ACTIVE_TOOL_INDEX 未导出或被改坏');
  process.exit(1);
}
const ACTIVE_EXACT = new Set(ACTIVE_TOOL_INDEX.exact);
const ACTIVE_PREFIXES = ACTIVE_TOOL_INDEX.prefixes;

// ── 二代 MCP 注册面事实源（2026-12-23 对齐现役口径）─────────────────────────
// 旧版退役名单把现役二代（wait/recent/meme/mark_read…）整批列退役，与 restrict 现役前缀
// 和 config 开关漂移。现役/退役不再硬编码：二代工具是否在注册面，由 config 开关 +
// safe.js 的 工具→flag 映射单向生成；读不到事实源时降级为空（落黄不假绿），不崩闸。
function readJsonSafe(rel) {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')); } catch { return null; }
}
const v2Tools = readJsonSafe('config.json')?.socialV2?.tools || {};
const safeText = (() => {
  try { return fs.readFileSync(path.join(ROOT, 'src/mcp/mcp-snowluma-safe.js'), 'utf8'); } catch { return ''; }
})();
const FLAG_BY_TOOL = {};
for (const m of safeText.matchAll(/(\w+)\s*:\s*'(\w+)'/g)) FLAG_BY_TOOL[m[1]] = m[2];
// 二代注册面静态全集（2026-12-23）：映射 flag 只覆盖带开关的工具；懒分组 LAZY_TOOL_GROUPS、
// 常驻 CORE_EXTENSION_TOOLS 与 mcp-snowluma-tools-*.mjs 各模块 server.tool('qq_x') 注册的名字
// 都不在映射里。闸原先只认映射，导致这批真现役工具被误报「未知名黄」。这里静态读源码抽
// 引号字面量名字（不执行模块、不跑 MCP 注册），事实源仍是源码，不在闸内另抄手写名单。
const v2RegisteredNames = (() => {
  const set = new Set();
  const mcpDir = path.join(ROOT, 'src', 'mcp');
  let files = [];
  try {
    files = fs.readdirSync(mcpDir)
      .filter((f) => f === 'mcp-snowluma-safe.js' || f.startsWith('mcp-snowluma-tools-'))
      .map((f) => path.join(mcpDir, f));
  } catch { files = []; }
  for (const f of files) {
    let t = '';
    try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const m of t.matchAll(/'qq_[a-z0-9_]+'/g)) set.add(m[0].slice(1, -1));
  }
  return set;
})();
// 三模式共用（chat/reserved/closed-agent），不在 FLAG_BY_TOOL 映射内，调用期校验。
const SHARED_ACTIVE = new Set(['qq_reply', 'qq_send_group_message', 'qq_send_private_message']);
// 剥掉二代 MCP 前缀取裸名。
const SNOW_PREFIX_RE = /^mcp__snowluma(-host)?__/;
const bareOf = (name) => name.replace(SNOW_PREFIX_RE, '');
// 二代已下线：映射内且开关显式 false。必须优先于现役判定——否则静态全集会把开关关了的工具放过。
function v2Disabled(name) {
  const flag = FLAG_BY_TOOL[bareOf(name)];
  return flag !== undefined && v2Tools[flag] === false;
}
// 二代现役：映射内且开关未关（v2ToolEnabled 同口径：!== false），或在源码注册面全集内。
function v2Active(name) {
  const bare = bareOf(name);
  const flag = FLAG_BY_TOOL[bare];
  if (flag !== undefined) return v2Tools[flag] !== false;
  return v2RegisteredNames.has(bare);
}
// 现役判定：ACTIVE_INDEX 全集（一代插件/白名单/hub 后端/只读）|| chatToolAllowed（含 snowluma 前缀）|| 共用 || 二代开关开。
function isActiveTool(name) {
  if (ACTIVE_EXACT.has(name)) return true;
  if (chatToolAllowed(name)) return true;
  if (SHARED_ACTIVE.has(bareOf(name))) return true;
  return v2Active(name);
}

// 退役旧别名：确认已从注册面下线、一代/二代都不承接的历史名（开关关闭的映射名由 v2Disabled 动态判，不在此抄）。
// 现役二代（wait/recent/mark_read/set_wake_config/get_prompt…）与现役前缀 mcp__snowluma__ 不退役，见上方注册面事实源。
const RETIRED_EXACT = new Set([
  'qq_get_group_history', 'qq_send_group_history',
]);
// 注意：mcp__snowluma__ / mcp__snowluma-host__ 是 restrict SAFE_PREFIXES 现役放行前缀，不再整批退役；
// 具体某个二代工具是否现役，按 config 开关 + safe.js 映射判定（v2Active / v2Disabled）。

// 后端兼容/实现层：第一版不扫，P3 退役阶段再对账。
const EXCLUDE_DIRS = new Set([
  'mcp', 'console-routes', 'mux', 'reply', 'text', 'memory', 'emotion',
  'sticker-lib', 'md-to-plain', 'repeat-text',
]);

// 后端内部标识噪声（不是工具名，被 TOOLISH_PREFIX 前缀误收）：P3 整层收口前先显式排除，
// 避免真残留被黄噪声稀释。名字来源：
//   emotion_legacy — 旧情绪账本文件名后缀（src/bridge-stage-10.js:564 日志串）
//   web_search_tool_result — MCP/Anthropic 返回 block 的 type 字段字面量（src/web-search.js:133/135）
const BACKEND_NOISE = new Set(['emotion_legacy', 'web_search_tool_result']);

// 疑似工具名前缀（黄只收这类；普通蛇形变量名/JSON 字段名如 read_file、image_url、video_tokens 不报告，压噪声）。
const TOOLISH_PREFIX = /^(qq|tell_him|pet_say|go_there|my_|review_today|remember|search_memory|set_reminder|note_reaction|share_photo|compare_photos|keep_photo|list_photos|forget_photo|view_photo|export_photo|web_|desktop_|hub_|kb_|memory_query|xiaodao_|web_search|web_fetch|ask_user_question|todo_write|sticker|voice|meme|learn_|diary_|self_|persona|study_|taste|digest|inbox|guide|slang|emotion|reaction|reminder|diagram|douyin|x_search|shotcraft|undo|motion|mnemon_)/;

// 否定语境豁免：同行说明这是旧名/不要用它（历史注释、兼容说明、旧名对照）。
const NEGATION_RE = /不要用|不要再|不要调|不要|别用|别调|不用|无需|下线|退役|已废弃|旧名|旧的|历史上|曾经|不再调用|旧外挂|兼容旧|兼容以前|历史注释/;
// 状态否定（2026-12-23 #156）：声称工具本身已下线/不可用。现役名撞上这类词 = 文案与注册面矛盾
// （白名单还挂着，prompt 却说它没了），模型会被误导成"调不动"。与"用法否定"区分开：
// "不要用 qq_say 发长文"是现役工具的使用约束，不矛盾；"qq_say 已下线/不可用"才是矛盾。
const STATUS_NEGATION_RE = /已下线|下线|退役|已废弃|已停用|不可用|调不动|用不了|无法调用|没有这个工具|不再提供|已移除/;

// 字符串字面量片段（反引号/单/双引号）；正则字面量 /.../ 不在这里抽。
const STRING_RE = /`[^`]*`|'[^']*'|"[^"]*"/g;
// 代码集合成员：片段里只有裸名（'qq_send_message', / 'qq_send_message':），属兼容判据，不是文案。
const BARE_MEMBER_RE = /^['"][a-z0-9_]+['"]\s*[,):]?$/;

const MCP_RE = /mcp__[a-z0-9-]+__[a-z0-9_]+/g;
const BARE_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (EXCLUDE_DIRS.has(e.name)) continue;
      walk(p, out);
    } else if (/\.(js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

function presetFiles() {
  const base = path.join(ROOT, 'dsh', 'agent-presets');
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const e of fs.readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const f = path.join(base, e.name, 'agent.cordis.yml');
    if (fs.existsSync(f)) out.push(f); // 真源；*.bak-* 与生成的 *.patch.yml 不扫
  }
  return out;
}

function stripTrailingComment(line) {
  // 粗略剥离行尾 // 注释（字符串内 // 极少出现，第一版可接受）；yml # 注释另判。
  const i = line.indexOf('//');
  return i >= 0 ? line.slice(0, i) : line;
}

const red = [];
const yellow = [];
const contradiction = [];

// 否定语境豁免只看退役名紧邻窗口（前 14 / 后 14 字），避免同行远处一句"不用等同步"把整段旧名全豁免。
// 前后都查：现役对照段常写成「qq_reply 已下线」，否定词在旧名之后；只看前窗会把对照说明误报成红。
// 工具名前后各 14 字窗口内是否命中给定正则（前后都查：现役对照段常把否定词放在名后）。
function nearMatch(frag, name, re) {
  const i = frag.indexOf(name);
  if (i < 0) return false;
  const before = frag.slice(Math.max(0, i - 14), i);
  const after = frag.slice(i + name.length, i + name.length + 14);
  return re.test(before) || re.test(after);
}

function negatedNear(frag, name) {
  return nearMatch(frag, name, NEGATION_RE);
}

// 现役名是否被「状态否定」窗口包住（下线/不可用…）；窗口口径与 negatedNear 一致。
function statusNegatedNear(frag, name) {
  return nearMatch(frag, name, STATUS_NEGATION_RE);
}

function classify(name, file, line, lineNo, kind, frag, inHideList = false) {
  const negated = negatedNear(frag, name);
  // yml hide 段成员是「下线隐藏清单」：语义就是不挂载，不进现役对账，也不报未知名黄。
  if (inHideList) return;
  // 后端内部标识噪声（旧库文件名 / MCP block type 字面量），不是工具名。
  if (BACKEND_NOISE.has(name)) return;
  // 二代开关显式关闭优先判红（先于现役判定，避免静态全集把关闭工具放过）。
  if (v2Disabled(name)) {
    if (!negated) red.push({ file, line: lineNo, name, kind, reason: '二代工具开关已关闭' });
    return;
  }
  // 现役：白名单（一代插件/现役前缀）|| 共用 || 二代注册面在册。
  if (isActiveTool(name)) {
    // 反向矛盾：现役名却被状态否定词标成下线/不可用 → 与注册面冲突（先落黄级报告，不拦）。
    if (statusNegatedNear(frag, name)) {
      contradiction.push({ file, line: lineNo, name, kind, reason: '现役工具却被描述为已下线/不可用，与白名单注册面矛盾' });
    }
    return;
  }
  // 退役旧别名（确认下线、无承接）。
  if (RETIRED_EXACT.has(name) || RETIRED_EXACT.has(bareOf(name))) {
    if (!negated) red.push({ file, line: lineNo, name, kind, reason: '退役旧外挂工具名' });
    return;
  }
  // 未知名：只收疑似工具名，压普通蛇形变量噪声
  if (TOOLISH_PREFIX.test(name)) yellow.push({ file, line: lineNo, name, kind });
}

function scanFile(file) {
  const rel = path.relative(ROOT, file);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const isYml = /\.cordis\.yml$/.test(file);
  let hideActive = false; // yml tools.hide 段：其下列表项是下线隐藏清单，不进现役对账
  let hideIndent = -1; // hide: 所在缩进层级；缩进 ≤ 它的兄弟/父级键即退出该段
  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (isYml ? /^#/.test(trimmed) : /^(\/\/|\*|\/\*)/.test(trimmed)) return; // 整行注释
    const line = isYml ? raw : stripTrailingComment(raw);

    if (isYml) {
      const hideMatch = raw.match(/^(\s*)hide:\s*$/);
      if (hideMatch) { hideActive = true; hideIndent = hideMatch[1].length; }
      else {
        const curIndent = raw.match(/^\s*/)[0].length;
        const isListItem = /^\s+-\s+/.test(raw);
        // 顶层新键，或缩进 ≤ hide 层级的同层/父级非列表键，都退出 hide 段（防同层 show: 等兄弟键被误并入 hide 成员）
        if (/^\S/.test(raw) || (hideActive && !isListItem && curIndent <= hideIndent)) hideActive = false;
      }
    }
    // yml hide 段下的列表项（- mnemon_x）是隐藏清单成员，跳过分类。
    const inHideList = isYml && hideActive && /^\s+-\s+/.test(raw);

    // yml 整份是给模型看的规则文本，逐行找；js 只在字符串字面量片段内找，
    // 且跳过"裸名代码成员"（兼容名单/对象 key，不是进 prompt 的文案）。
    const fragments = isYml ? [line] : [...line.matchAll(STRING_RE)].map((x) => x[0]);
    for (const frag of fragments) {
      if (!isYml && BARE_MEMBER_RE.test(frag.trim())) continue;
      MCP_RE.lastIndex = 0;
      for (const m of frag.matchAll(MCP_RE)) classify(m[0], rel, line, lineNo, 'mcp', frag, inHideList);

      BARE_RE.lastIndex = 0;
      for (const m of frag.matchAll(BARE_RE)) {
        const name = m[0];
        if (name.startsWith('mcp__')) continue;
        classify(name, rel, line, lineNo, 'bare', frag, inHideList);
      }
    }
  });
}

for (const f of walk(path.join(ROOT, 'src'))) scanFile(f);
for (const f of presetFiles()) scanFile(f);

if (AS_JSON) {
  console.log(JSON.stringify({ red, yellow, contradiction, redCount: red.length, yellowCount: yellow.length, contradictionCount: contradiction.length }, null, 2));
} else {
  console.log(`工具名一致性对账：白名单现役 ${ACTIVE_EXACT.size} 裸名 + ${ACTIVE_PREFIXES.length} 前缀（二代现役另按 config 开关判）｜退役红 ${red.length}｜未知名黄 ${yellow.length}｜现役被误标下线矛盾 ${contradiction.length}`);
  for (const r of red) console.log(`  ❌ ${r.file}:${r.line}  ${r.name}（${r.reason}）`);
  for (const c of contradiction) console.log(`  ⚠️  ${c.file}:${c.line}  ${c.name}（${c.reason}）`);
  for (const y of yellow.slice(0, 40)) console.log(`  ⚠️  ${y.file}:${y.line}  ${y.name}（未登记，待判现役/退役）`);
  if (yellow.length > 40) console.log(`  … 其余 ${yellow.length - 40} 条未知名黄略`);
}
if (STRICT && red.length) process.exit(1);
process.exit(0);
