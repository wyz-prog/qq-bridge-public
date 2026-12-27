#!/usr/bin/env node
/**
 * dsh-session-digest.mjs — 把 DSH 的会话沉积读成一份「可摘要」的清单。
 *
 * 背景（2026-11-04）：`~/.dsh/sessions` 积了 574 个会话 / 205MB，准备清理。
 * 老大要求「清理前先摘要总结，工作区的经验放资料库，记忆区的放记忆库」，
 * 所以第一步是把每个会话到底聊了什么、值不值得留，先摸清楚。
 *
 * 这个脚本 **只读**：不移动、不删除、不改任何会话文件。
 *
 * 会话文件是「多帧 zstd 顺序追加」的 JSONL（每帧一个 0x28B52FFD 魔数），
 * Node 自带的 createZstdDecompress 只会解第一帧，后面报 Unknown frame descriptor，
 * 所以这里按魔数切帧、逐帧 zstdDecompressSync。
 *
 * 用法:
 *   node scripts/dsh-session-digest.mjs                    # 全量，输出 state/session-digest.jsonl
 *   node scripts/dsh-session-digest.mjs --limit 20         # 只看前 20 个（调试）
 *   node scripts/dsh-session-digest.mjs --group agents     # 只处理某个目录
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';

const SESSIONS_ROOT = path.join(os.homedir(), '.dsh', 'sessions');
const OUT = path.join('D:', path.sep, 'qq-bridge', 'state', 'session-digest.jsonl');
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const hit = argv.find((a) => a.startsWith(n + '='));
  return hit ? hit.slice(n.length + 1) : d;
};
const LIMIT = Number(opt('--limit', 0)) || 0;
const ONLY_GROUP = opt('--group', '');

/** 解出多帧 zstd 的完整文本 */
function readZstdFrames(file) {
  const buf = fs.readFileSync(file);
  const cuts = [];
  let i = 0;
  while ((i = buf.indexOf(MAGIC, i)) !== -1) {
    cuts.push(i);
    i += 4;
  }
  if (!cuts.length) return '';
  let text = '';
  for (let k = 0; k < cuts.length; k += 1) {
    const seg = buf.subarray(cuts[k], k + 1 < cuts.length ? cuts[k + 1] : buf.length);
    try {
      text += zlib.zstdDecompressSync(seg).toString('utf8');
    } catch {
      /* 单帧坏掉不影响其它帧 */
    }
  }
  return text;
}

/** content / summary 都是 [{type:'text',text}]，也可能直接是字符串 */
function flatText(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) {
    return v
      .map((p) => (typeof p === 'string' ? p : p && p.type === 'text' ? p.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (typeof v === 'object' && typeof v.text === 'string') return v.text;
  return '';
}

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

function walkGroups() {
  const out = [];
  for (const name of fs.readdirSync(SESSIONS_ROOT)) {
    const dir = path.join(SESSIONS_ROOT, name);
    let st;
    try {
      st = fs.statSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    const group = name.replace(/^--|--$/g, '');
    if (ONLY_GROUP && !group.includes(ONLY_GROUP)) continue;
    for (const sub of fs.readdirSync(dir)) {
      const f = path.join(dir, sub, 'session.v4.jsonl.zstd');
      if (fs.existsSync(f)) out.push({ group, sessionDir: sub, file: f });
    }
  }
  return out;
}

const targets = walkGroups();
const use = LIMIT > 0 ? targets.slice(0, LIMIT) : targets;
console.log(`[digest] 待处理 ${use.length} 个会话（共发现 ${targets.length}）`);

const rows = [];
let failed = 0;
let done = 0;
for (const t of use) {
  done += 1;
  if (done % 50 === 0) console.log(`[digest] ${done}/${use.length}…`);
  let text = '';
  try {
    text = readZstdFrames(t.file);
  } catch (e) {
    failed += 1;
    continue;
  }
  if (!text) {
    failed += 1;
    continue;
  }
  const evts = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      evts.push(JSON.parse(line));
    } catch {
      /* 跳过坏行 */
    }
  }
  const head = evts.find((e) => e.type === 'session');
  const titleEvt = evts.find((e) => e.type === 'session/title');
  const users = evts.filter((e) => e.type === 'user/message');
  const asst = evts.filter((e) => e.type === 'assistant/message');
  const sums = evts.filter((e) => e.type === 'compaction/summary');
  const toolCalls = evts.filter((e) => e.type === 'tool/call');

  const summaryText = sums.map((s) => flatText(s?.data?.summary)).filter(Boolean).join('\n---\n');
  const userTexts = users.map((u) => flatText(u?.data?.content)).filter(Boolean);
  const asstTexts = asst.map((a) => flatText(a?.data?.content)).filter(Boolean);

  rows.push({
    group: t.group,
    dir: t.sessionDir,
    id: head?.id || t.sessionDir,
    cwd: head?.cwd || '',
    preset: head?.agentPreset || '',
    createdAt: head?.createdAt || 0,
    createdAtLocal: head?.createdAt ? new Date(head.createdAt).toLocaleString('zh-CN') : '',
    title: clip(titleEvt?.data?.title || '', 80),
    nUser: users.length,
    nAssistant: asst.length,
    nTool: toolCalls.length,
    nCompaction: sums.length,
    bytes: fs.statSync(t.file).size,
    // 给下游摘要用的正文：优先压缩摘要（浓缩过），没有就取首尾消息
    summary: clip(summaryText, 3000),
    firstUser: clip(userTexts[0] || '', 300),
    lastUser: clip(userTexts[userTexts.length - 1] || '', 300),
    lastAssistant: clip(asstTexts[asstTexts.length - 1] || '', 400),
  });
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

// ── 汇总 ──────────────────────────────────────────────────────────────────
const byGroup = new Map();
for (const r of rows) {
  const g = byGroup.get(r.group) || { n: 0, bytes: 0, withSummary: 0, empty: 0, msgs: 0 };
  g.n += 1;
  g.bytes += r.bytes;
  if (r.summary) g.withSummary += 1;
  if (r.nUser === 0 && r.nAssistant === 0) g.empty += 1;
  g.msgs += r.nUser + r.nAssistant;
  byGroup.set(r.group, g);
}

console.log('\n══ 按项目分组 ════════════════════════════════════════════════');
console.log('会话数  体积(MB)  有摘要  空会话  消息数   项目');
for (const [g, v] of [...byGroup.entries()].sort((a, b) => b[1].bytes - a[1].bytes)) {
  console.log(
    String(v.n).padStart(6),
    (v.bytes / 1048576).toFixed(1).padStart(9),
    String(v.withSummary).padStart(7),
    String(v.empty).padStart(7),
    String(v.msgs).padStart(8),
    '  ' + g
  );
}
const tot = rows.reduce(
  (a, r) => ({ n: a.n + 1, b: a.b + r.bytes, s: a.s + (r.summary ? 1 : 0), e: a.e + (r.nUser === 0 && r.nAssistant === 0 ? 1 : 0) }),
  { n: 0, b: 0, s: 0, e: 0 }
);
console.log(`\n合计 ${tot.n} 个 / ${(tot.b / 1048576).toFixed(1)} MB｜有压缩摘要 ${tot.s}｜空会话 ${tot.e}｜解压失败 ${failed}`);
console.log(`清单已写入 ${OUT}`);
