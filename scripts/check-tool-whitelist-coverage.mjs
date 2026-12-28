#!/usr/bin/env node
// 白名单覆盖率闸门：她**看得见的工具**里，有多少会在执行时被 guard 拒掉（2026-12-20）
//
// 为什么需要这把尺子：
//   2026-12-20 01:45 的私聊，她把要说的话写了四轮，全被拒，回执是
//   「工具 "qq_say" 不在 QQ 桥接白名单内」。而那一场会话的请求头里根本没有
//   mcp__snowluma__* ——QQ 收发早换成自家插件了，白名单没跟着换代。
//   这类故障**完全静默**：插件加载正常、工具出现在 schema 里、模型也调了，
//   只有执行期一句话被拒，日志里也只是一行。改插件名/合并工具时会反复复发
//   （同一天 her-browser/her-desktop 合并工具名，白名单里的旧名就全失效了）。
//
// 判据（不猜）：
//   1. 从**真实会话文件**里取她实际拿到的工具清单（request/header.tools），
//      不是从代码里推——代码推出来的名字经常和宿主最后暴露的不一样。
//   2. 拿 chatToolAllowed() 逐名判（与 guard 同一份实现，杜绝两份判据漂移）。
//   3. CRITICAL_TOOLS 是"她干活必需"的最小集：这些必须放行，缺一个就红。
//   4. 其余被拒的名字只列出来供人看，不判红（cua_run_code / desktop_act 之类
//      本来就该拒）。
//
// 用法：node scripts\check-tool-whitelist-coverage.mjs [--session=session-xxx] [--all]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chatToolAllowed } from '../plugins/qq-agent-presets/qq-tool-restrict.mjs';
// 读 preset yml 用仓库自带的 yaml（路径相对本脚本，仓库搬家后仍然可用）。
const YAML = createRequire(import.meta.url)('js-yaml');

const AS_JSON = process.argv.includes('--json');
const wantSession = (process.argv.find((a) => a.startsWith('--session=')) || '').split('=')[1];

// 她干活必需的工具：缺一个，她就"有嘴发不出声 / 有耳听不见 / 记不住事"。
// 2026-12-27 改：kb 五工具已从直挂收进 lazy-hub 门面（mcp-kb-library 在 cordis.patch.yml 里 disabled），
// 旧名 mcp__kb-library__kb_search / kb_write 永远不会再出现在工具清单里，留着只会每场会话打一条
// 「⚠️ 工具清单里压根没有」的假告警。改判她实际走的那两个门面工具。
const CRITICAL_TOOLS = [
  'qq_say', // 说出的话
  'mcp__lazy-hub__hub_describe', // 看门面里有什么（含 kb_* 家族）
  'mcp__lazy-hub__hub_call', // 查自己的库 / 写自己的库（kb_search / kb_write 走这里）
];

function readMultiFrameZstd(buf) {
  const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const offsets = [];
  for (let i = 0; i + 3 < buf.length; i += 1) if (buf.compare(MAGIC, 0, 4, i, i + 4) === 0) offsets.push(i);
  const parts = [];
  for (let i = 0; i < offsets.length; i += 1) {
    const slice = buf.subarray(offsets[i], i + 1 < offsets.length ? offsets[i + 1] : buf.length);
    try { parts.push(zlib.zstdDecompressSync(slice).toString('utf8')); } catch { /* 坏帧跳过 */ }
  }
  return parts.join('');
}

function findSessionFiles() {
  // 会话目录跟着「这台机器的 DSH 家目录」走，不写死任何一台机器的绝对路径：
  // 否则在别人的机器 / CI 上一律找不到会话，这个闸就静默变成"永远通过"。
  // %USERPROFILE%\.dsh 在本机是指向真实家目录的 junction，所以这里够用。
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const roots = [process.env.DSH_HOME, home ? path.join(home, '.dsh') : '']
    .filter(Boolean)
    .map((h) => path.join(h, 'sessions'));
  const out = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root)) {
      // 只取桥接工作区里的会话（qq-chat 系列都在 --D-qq-bridge-state-agents-- 下）
      if (!/qq-bridge/i.test(dir)) continue;
      const base = path.join(root, dir);
      for (const id of fs.readdirSync(base)) {
        const file = path.join(base, id, 'session.v4.jsonl.zstd');
        if (fs.existsSync(file)) out.push({ id, file, mtime: fs.statSync(file).mtimeMs });
      }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function toolsOf(file) {
  const rows = readMultiFrameZstd(fs.readFileSync(file)).split('\n').filter((l) => l.trim())
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  // preset 名在文件的**首行**（type=session, agentPreset）；工具清单取**最后一条** request/header：
  // 早期版本取第一条，结果 25fb1c0a 那种 46 条 header 的老会话一直被当成 156 个工具，量出来的是几天前的脸。
  let last = null;
  for (const r of rows) {
    if (r.type !== 'request/header') continue;
    const tools = r.data?.header?.tools;
    if (Array.isArray(tools) && tools.length) last = { tools: tools.map((t) => String(t.name ?? t.function?.name ?? '')).filter(Boolean), at: Number(r.time) || 0 };
  }
  if (!last) return { tools: [], preset: rows[0]?.agentPreset ?? '', at: 0 };
  return { tools: last.tools, preset: rows[0]?.agentPreset ?? '', at: last.at };
}

const sessions = findSessionFiles();
if (wantSession) sessions.splice(0, sessions.length, ...sessions.filter((s) => s.id === wantSession));
if (!sessions.length) {
  console.log('没有找到可用的桥接会话文件（跳过，不判红）');
  process.exit(0);
}

const results = [];
// 2026-12-28 新增判据（防「配了不生效」）：preset 里 qq-tool-restrict 的 config.hide 是**显式意图**，
// 这些名字出现在她实际的 schema 里就是缺陷 —— 白付 token，还诱导她去调一个注定被 guard 拒的工具。
// 事由：qq-chat-v2 从 11-21 起配了 14 个 mnemon_* 要藏，实现的 apply() 却从没读过 config.hide，
// 一直到 12-28 请求头（seq 1398）里这 14 个都还在；同场还有 22 个白名单外但没被收紧的名字。
// 旧判据只把 denied 列出来供人看、永不判红，于是这个缺陷静默了一个多月。
// 判「红」的时机要与配置生效对齐：请求头早于当前 preset 改动的，只能算待观察（staleHideLeak），不判红。
// 仓库根从脚本自身位置推（scripts/ 的上一级），仓库搬家或镜像检出后仍然指对地方。
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRESET_ROOT = path.join(REPO_ROOT, 'dsh', 'agent-presets');
const GUARD_FILE = path.join(REPO_ROOT, 'plugins', 'qq-agent-presets', 'qq-tool-restrict.mjs');
// 桥接会话文件里不带 preset 名（session 行与 header 里都没有），真源在 projcache：
// ~/.dsh/storages/session_projcache/sessions/session-<id>.json 的 record.rows.agentPreset.val。
function presetOf(sessionId) {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const dshHome = process.env.DSH_HOME || (home ? path.join(home, '.dsh') : '');
  if (!dshHome) return '';
  const f = path.join(dshHome, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`);
  if (!fs.existsSync(f)) return '';
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    return j?.record?.rows?.agentPreset?.val ?? '';
  } catch { return ''; }
}
function configuredHide(preset) {
  if (!preset) return { hide: [], mtime: 0 };
  const yml = path.join(PRESET_ROOT, preset, 'agent.cordis.yml');
  if (!fs.existsSync(yml)) return { hide: [], mtime: 0 };
  let doc;
  try { doc = YAML.load(fs.readFileSync(yml, 'utf8')); } catch { return { hide: [], mtime: 0 }; }
  const found = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.name === './qq-tool-restrict.mjs' || n.name === 'qq-tool-restrict') {
      for (const x of (n.config?.hide ?? [])) if (typeof x === 'string') found.push(x);
    }
    for (const v of Object.values(n)) walk(v);
  };
  walk(doc);
  return { hide: found, mtime: fs.statSync(yml).mtimeMs };
}
for (const s of sessions.slice(0, wantSession ? 1 : 3)) {
  const { tools, preset: presetFromFile, at: headerAt } = toolsOf(s.file);
  if (!tools.length) continue;
  const preset = presetFromFile || presetOf(s.id);
  const denied = tools.filter((n) => !chatToolAllowed(n));
  const missingCritical = CRITICAL_TOOLS.filter((n) => !tools.includes(n));
  const criticalDenied = CRITICAL_TOOLS.filter((n) => tools.includes(n) && !chatToolAllowed(n));
  const cfg = configuredHide(preset);
  const visible = cfg.hide.filter((n) => tools.includes(n));
  // 新鲜度：只有「配置改动**和**守卫实现改动**都已在这条 header 之前落地」的那次请求，
  // 还漏出 hide 名字才算红。只看配置文件会误判——12-28 之前的实现压根不读 hide，
  // 那些请求头虽然时间很新，反映的却是旧代码的行为；拿守卫文件的 mtime 一起比才对齐。
  const implMtime = fs.existsSync(GUARD_FILE) ? fs.statSync(GUARD_FILE).mtimeMs : 0;
  const effectiveAt = Math.max(cfg.mtime, implMtime);
  const fresh = headerAt > 0 ? headerAt >= effectiveAt : s.mtime >= effectiveAt;
  results.push({
    id: s.id, preset, total: tools.length, denied, missingCritical, criticalDenied,
    configuredHide: cfg.hide.length,
    hideLeak: fresh ? visible : [],
    staleHideLeak: fresh ? [] : visible,
  });
}

if (!results.length) {
  console.log('最近的会话里没有抓到工具清单（跳过，不判红）');
  process.exit(0);
}

const red = results.filter((r) => r.criticalDenied.length > 0 || r.hideLeak.length > 0);
if (AS_JSON) {
  console.log(JSON.stringify({ results, red: red.length }, null, 2));
} else {
  console.log(`工具白名单覆盖率：${results.length} 场会话｜${red.length ? `其中 ${red.length} 场有红项（必需工具被拒 / hide 名单泄漏）` : '全部放行'}`);
  for (const r of results) {
    console.log(`会话 ${r.id.slice(0, 24)}  preset=${r.preset || '?'}  工具 ${r.total} 个  执行期会被拒 ${r.denied.length} 个`);
    if (r.denied.length) console.log('    ' + r.denied.join(', '));
    if (r.criticalDenied.length) console.log(`  ❌ 必需工具被拒：${r.criticalDenied.join(', ')}`);
    if (r.missingCritical.length) console.log(`  ⚠️ 工具清单里压根没有：${r.missingCritical.join(', ')}（这一场她做不到，不一定是白名单问题）`);
    if (r.hideLeak.length) console.log(`  ❌ 配了 hide 却还在 schema 里：${r.hideLeak.join(', ')}`);
    if (r.staleHideLeak.length) console.log(`  ⚠️ 配了 hide 但这份请求头早于当前 preset 改动（${r.staleHideLeak.join(', ')}），等下一次真实请求再看`);
    if (r.configuredHide > 0 && !r.hideLeak.length && !r.staleHideLeak.length) console.log(`  ✓ 配置的 ${r.configuredHide} 个 hide 名字都不在 schema 里`);
  }
  console.log(red.length ? `\n❌ ${red.length} 场会话：必需工具被挡 / hide 名单仍露在 schema 里` : '\n✅ 必需工具全部放行，hide 名单无泄漏');}
process.exitCode = red.length ? 1 : 0;
