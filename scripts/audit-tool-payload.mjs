#!/usr/bin/env node
// 工具账单体检：算出「每轮请求要带多少 token 的工具定义」，并按用途分组。
//
// 为什么需要它（2026-12-26）：
//   现场私聊上下文 188064 token，一直以为大头是聊天记录/历史图片。实测拆开发现
//   `request/header` 占 88.5%，而它整块就是 `tools`——191 个工具 / 165066 字符
//   ≈ 41K token，每轮请求原样重发一遍。聊天记录（user/message 4.4%）和 system（4.8%）
//   加起来才 9%，根本不是主要成本。
//   结论：以后再加插件/工具，先跑这个，看账单涨了多少，不要等上下文爆了才查。
//
// 用法：
//   node scripts/audit-tool-payload.mjs                 # 自动找体量最大的会话
//   node scripts/audit-tool-payload.mjs --session=<id>  # 指定会话
//   node scripts/audit-tool-payload.mjs --json          # 机器可读
//   node scripts/audit-tool-payload.mjs --help
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const HELP = `工具账单体检 — 算每轮请求带的工具定义有多大、按用途分组

用法：
  node scripts/audit-tool-payload.mjs [--session=<id>] [--sessions-root=<dir>] [--json] [--help]

  --session=<id>        指定会话 id（默认自动挑体量最大的那个）
  --sessions-root=<dir> DSH 会话根目录（默认 /srv/\agent-data\\.dsh\\sessions）
  --json                输出 JSON（给别的脚本吃）
  --help                本说明

判据（2026-12-26 实测口径）：
  · request/header 里的 tools 数组就是「每轮重发的工具定义」
  · 每个工具按 JSON 字符数算，÷4 估 token（中文场景保守估法）
  · 单轮工具账单 > 30K token 就该考虑把重工具改成按需拉取（lazy-hub）
`;

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function parseArgs(argv) {
  const out = { sessionsRoot: '/srv/\agent-data\\.dsh\\sessions', json: false };
  for (const a of argv) {
    if (a === '--help' || a === '-h') { out.help = true; }
    else if (a === '--json') { out.json = true; }
    else if (a.startsWith('--session=')) { out.session = a.slice(10); }
    else if (a.startsWith('--sessions-root=')) { out.sessionsRoot = a.slice(16); }
  }
  return out;
}

/** 多帧 zstd：按 frame magic 切开，逐帧解，跳坏帧。DSH 的 session.v4.jsonl.zstd 是追加写。 */
function decompressMultiFrame(buf) {
  const starts = [];
  let i = buf.indexOf(ZSTD_MAGIC, 0);
  while (i !== -1) { starts.push(i); i = buf.indexOf(ZSTD_MAGIC, i + 4); }
  if (!starts.length) return null;
  const parts = [];
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k];
    const e = k + 1 < starts.length ? starts[k + 1] : buf.length;
    try { parts.push(zlib.zstdDecompressSync(buf.subarray(s, e))); } catch { /* 坏帧跳过 */ }
  }
  return Buffer.concat(parts);
}

/** 扫会话根目录，返回所有 session.v4.jsonl.zstd 的 {id, file, size} */
function findSessions(root) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name === 'session.v4.jsonl.zstd') {
        try {
          const st = fs.statSync(full);
          found.push({ id: path.basename(path.dirname(full)), file: full, size: st.size, mtime: st.mtimeMs });
        } catch {
          // 文件在 readdir 之后被删/改名或临时不可读：跳过这一个，不影响其余会话的统计
        }
      }
    }
  };
  walk(root, 0);
  return found;
}

/** 从解压后的行里取最后一条 request/header 的 tools */
function extractTools(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"request/header"')) continue;
    try {
      const o = JSON.parse(lines[i]);
      const tools = o?.data?.header?.tools;
      if (Array.isArray(tools) && tools.length) return { tools, lineBytes: lines[i].length };
    } catch {
      // 这一行不是合法 JSON（截断/损坏）：跳过，继续往前找最后一条完整的 header
    }
  }
  return null;
}

const GROUPS = [
  ['motion_*（动效/视频剪辑）', (t) => t.startsWith('motion_')],
  ['diagram_*（图表）', (t) => t.startsWith('diagram_')],
  ['生成媒体（video/image/audio/shotcraft）', (t) => /^(generate_video|video_generate|generate_image|image_generate|audio_asset|shotcraft_search)$/.test(t)],
  ['电脑/网页操作（cua/desktop/web/douyin/read_page）', (t) => /^(cua_run_code|desktop_act|desktop_look|web_act|web_look|web_fetch|web_search|douyin_\w+|read_page)$/.test(t)],
  ['撤销系统（undo_*）', (t) => t.startsWith('undo_')],
  ['插件/系统自检（plugin_*/cordis_*/windows_mcp/load_workspace）', (t) => /^(plugin_manager|plugin_health|cordis_inspect|windows_mcp_doctor|load_workspace_dependencies)$/.test(t)],
  ['子 agent（subagent/agent 管理）', (t) => /^(subagent|subagent_fork|list_agents|wait_agent|send_message|list_subagent_models)$/.test(t)],
  ['mnemon 记忆体系', (t) => t.startsWith('mnemon_')],
  ['QQ 通道（snowluma qq_*）', (t) => t.startsWith('mcp__snowluma__')],
  ['文件读写（read/write/edit/apply_patch/glob/grep/pwsh）', (t) => /^(read|write|edit|apply_patch|glob|grep|pwsh|present|read_image)$/.test(t)],
  ['目标/待办/调度（goal/todo/schedule/job）', (t) => /^(create_goal|update_goal|get_goal|todo_write|schedule_\w+|job_\w+|set_reminder)$/.test(t)],
  ['知识库（kb-library）', (t) => t.startsWith('mcp__kb-library__')],
  ['lazy-hub（按需拉取）', (t) => t.startsWith('mcp__lazy-hub__')],
];

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return 0; }

  const sessions = findSessions(args.sessionsRoot);
  if (!sessions.length) {
    console.error(`在 ${args.sessionsRoot} 下没找到 session.v4.jsonl.zstd`);
    return 2;
  }
  let target;
  if (args.session) {
    target = sessions.find((s) => s.id === args.session || s.id.includes(args.session));
    if (!target) { console.error(`没找到会话 ${args.session}`); return 2; }
  } else {
    target = sessions.sort((a, b) => b.size - a.size)[0];
  }

  const buf = fs.readFileSync(target.file);
  const out = decompressMultiFrame(buf);
  if (!out) { console.error('zstd 切帧失败'); return 2; }
  const lines = out.toString('utf8').split('\n').filter(Boolean);
  const got = extractTools(lines);
  if (!got) { console.error('这个会话里没有 request/header.tools'); return 2; }

  const { tools } = got;
  const toolsBytes = JSON.stringify(tools).length;
  const toolsTokens = Math.round(toolsBytes / 4);

  const rows = GROUPS.map(([label, fn]) => {
    const hit = tools.filter((t) => fn(t.name || ''));
    const bytes = hit.reduce((a, t) => a + JSON.stringify(t).length, 0);
    return { label, count: hit.length, bytes, tokens: Math.round(bytes / 4) };
  });
  const grouped = new Set();
  GROUPS.forEach(([, fn]) => tools.filter((t) => fn(t.name || '')).forEach((t) => grouped.add(t.name)));
  const rest = tools.filter((t) => !grouped.has(t.name));
  const restBytes = rest.reduce((a, t) => a + JSON.stringify(t).length, 0);
  rows.push({ label: '其他（未归类）', count: rest.length, bytes: restBytes, tokens: Math.round(restBytes / 4) });
  rows.sort((a, b) => b.bytes - a.bytes);

  const verdict = toolsTokens > 30000 ? '偏大：单轮工具账单 >30K token，考虑把重工具改成按需拉取'
    : toolsTokens > 15000 ? '偏高：>15K token，留意再装插件'
    : '正常';

  if (args.json) {
    console.log(JSON.stringify({ session: target.id, toolCount: tools.length, toolsBytes, toolsTokens, verdict, groups: rows }, null, 2));
    return 0;
  }

  console.log(`会话 ${target.id}（压缩 ${(buf.length / 1048576).toFixed(2)} MB → 解压 ${(out.length / 1048576).toFixed(2)} MB）`);
  console.log(`工具定义 ${tools.length} 个 / ${toolsBytes} 字 ≈ ${toolsTokens} token —— 每轮请求原样重发一遍`);
  console.log(`判定：${verdict}\n`);
  console.log('按用途分组（体积降序）：');
  for (const r of rows) {
    console.log(`  ${r.label.padEnd(46)} ${String(r.count).padStart(3)} 个 / ${String(r.bytes).padStart(6)} 字 / ≈${(r.tokens / 1000).toFixed(1)}K token`);
  }
  return 0;
}

process.exit(main());