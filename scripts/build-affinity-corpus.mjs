#!/usr/bin/env node
// 好感度评测语料抽取器（2026-11-26）——从 DSH 会话归档里捞真实入站消息。
//
// 为什么走这里：桥接日志不存入站原文（bridge-stdout.log 里 inbound 命中 0 行）。
// 原文只存在于 DSH 会话文件 session.v4.jsonl.zstd（**多帧 zstd 顺序追加**）里，有两种格式：
//   ① 新格式：user/message 的【本次消息快照】JSON → messages/recent 数组，带 sender/text/aim。
//   ② 旧格式：提示词里的 <message source_id="N" speaker="X">原文</message> 块（黑话学习器等任务的输入）。
//
// 两个坑（踩过）：
//   ① 新格式的内层快照 JSON 嵌在**外层 JSONL 字符串**里，引号是转义的（{\"messages\"...}），
//      直接切原文喂 JSON.parse 必失败 → 必须先 JSON.parse 外层行再取内层。
//   ② 内层 JSON 的花括号计数必须**跳过字符串内部**，否则正文里一个「{笑}」就配平错。
//
// 输出：每行一条对方消息 {seq,messageId,sender,userId,text,aim,at,eventTs,legacy}
// 只读：任何异常降级成空，不抛。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const MARKER = '【本次消息快照】';

function readZstdFrames(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return ''; }
  const cuts = [];
  let i = 0;
  while ((i = buf.indexOf(MAGIC, i)) !== -1) { cuts.push(i); i += 4; }
  if (!cuts.length) return '';
  let text = '';
  for (let k = 0; k < cuts.length; k += 1) {
    const seg = buf.subarray(cuts[k], k + 1 < cuts.length ? cuts[k + 1] : buf.length);
    try { text += zlib.zstdDecompressSync(seg).toString('utf8'); } catch { /* 单帧坏跳过 */ }
  }
  return text;
}

/** 从 from 之后截出第一个完整 JSON 对象；花括号计数跳过字符串内部。 */
function sliceJsonObject(s, from) {
  const start = s.indexOf('{', from);
  if (start < 0) return '';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i += 1) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c.charCodeAt(0) === 34) inStr = false;
      continue;
    }
    if (c.charCodeAt(0) === 34) { inStr = true; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return s.slice(start, i + 1); }
  }
  return '';
}

/** 深度遍历已解析对象，收集所有字符串值。 */
function collectStrings(node, out) {
  if (typeof node === 'string') { out.push(node); return; }
  if (!node || typeof node !== 'object') return;
  for (const v of Object.values(node)) collectStrings(v, out);
}

export function extractMessagesFromText(text, conv = '') {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line || line.indexOf(MARKER) < 0) continue;
    let obj = null;
    try { obj = JSON.parse(line); } catch { continue; }
    const eventTs = Number(obj.time || 0);
    const strings = [];
    collectStrings(obj, strings);
    for (const s of strings) {
      const m = s.indexOf(MARKER);
      if (m < 0) continue;
      const json = sliceJsonObject(s, m);
      if (!json) continue;
      let snap;
      try { snap = JSON.parse(json); } catch { continue; }
      for (const arr of [snap.messages, snap.recent]) {
        if (!Array.isArray(arr)) continue;
        for (const it of arr) {
          if (!it || it.isSelf) continue;
          if (!it.text) continue;
          out.push({
            seq: Number(it.seq || 0),
            messageId: String(it.messageId || ''),
            sender: String(it.sender || ''),
            userId: String(it.userId || ''),
            text: String(it.text || ''),
            aim: String(it.aim || ''),
            at: String(it.at || ''),
            ago: String(it.ago || ''),
            eventTs,
            conv,
            legacy: false
          });
        }
      }
    }
  }
  return out;
}

/** 旧格式：<message source_id="N" speaker="X">原文</message> 块。 */
const LEGACY_MSG_RE = new RegExp('<message source_id="(\\d+)" speaker="([^"]{1,40})">([\\s\\S]*?)</message>', 'g');

export function extractLegacyMessages(text) {
  const out = [];
  LEGACY_MSG_RE.lastIndex = 0;
  let m;
  while ((m = LEGACY_MSG_RE.exec(text)) !== null) {
    const body = String(m[3] || '').trim();
    if (!body) continue;
    out.push({
      seq: 0,
      messageId: 'legacy-' + m[1] + '-' + m[2],
      sender: String(m[2] || ''),
      userId: '',
      text: body,
      aim: '',
      at: '',
      ago: '',
      eventTs: 0,
      conv: '',
      legacy: true
    });
  }
  return out;
}

/**
 * 会话归属（2026-11-26）：一个 DSH 会话文件 ≈ 一个 QQ 会话。
 * 判据：文件里出现的会话 id 次数，最多且压过第二名 3 倍 → 归这个会话；否则判不出。
 * 候选 id 从账本与社交状态里取（group:xxx / private:xxx）。
 */
export function dominantConv(text, candidates) {
  const counts = [];
  for (const c of candidates) {
    const n = text.split(c.id).length - 1;
    if (n > 0) counts.push({ key: c.key, id: c.id, n });
  }
  if (!counts.length) return '';
  counts.sort((a, b) => b.n - a.n);
  const top = counts[0];
  const second = counts[1] ? counts[1].n : 0;
  if (top.n < 5) return '';
  if (second > 0 && top.n < second * 3) return '';
  return top.key;
}

export function collectCorpus(sessionsRoot, candidates = []) {
  const map = new Map();
  let files = 0, bad = 0, dirs = [];
  try { dirs = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return { rows: [], files: 0, bad: 0 }; }
  for (const dir of dirs) {
    const dp = path.join(sessionsRoot, dir);
    let sessions = [];
    try { sessions = fs.readdirSync(dp, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
    for (const sess of sessions) {
      const f = path.join(dp, sess, 'session.v4.jsonl.zstd');
      if (!fs.existsSync(f)) continue;
      files += 1;
      const text = readZstdFrames(f);
      if (!text) { bad += 1; continue; }
      const conv = candidates.length ? dominantConv(text, candidates) : '';
      const fileMtime = fs.statSync(f).mtimeMs;
      for (const row of extractMessagesFromText(text, conv)) {
        const key = row.messageId || String(row.seq);
        if (!key) continue;
        const prev = map.get(key);
        if (!prev || (row.eventTs || 0) > (prev.eventTs || 0)) map.set(key, row);
      }
      // 旧格式块在 JSONL 字符串里是**转义**的 → 必须先解 JSON 再匹配（2026-11-26 踩过）
      for (const line of text.split('\n')) {
        if (!line || line.indexOf('<message source_id=') < 0) continue;
        let obj = null;
        try { obj = JSON.parse(line); } catch { continue; }
        const strings = [];
        collectStrings(obj, strings);
        for (const s of strings) {
          for (const row of extractLegacyMessages(s)) {
            const key = row.messageId;
            if (map.has(key)) continue;
            // 旧格式没有绝对时间：用会话文件 mtime 当日期，source_id 保相对顺序
            row.eventTs = fileMtime;
            row.conv = conv;
            map.set(key, row);
          }
        }
      }
    }
  }
  const rows = Array.from(map.values()).filter((r) => r.text && r.text.length <= 400);
  rows.sort((a, b) => (a.eventTs || 0) - (b.eventTs || 0));
  return { rows, files, bad };
}

if (process.argv[1] && process.argv[1].endsWith('build-affinity-corpus.mjs')) {
  const roots = (process.argv[2] || 'D:/agent-data/.dsh/sessions').split(',').map((s) => s.trim()).filter(Boolean);
  const out = process.argv[3] || 'D:/qq-bridge/data/affinity-eval/corpus-raw.jsonl';
  let rows = [], files = 0, bad = 0;
  const candidates = [];
  for (const src of ['d:/qq-bridge/state/affinity.json', 'd:/qq-bridge/state/social-v2.json']) {
    try {
      const j = JSON.parse(fs.readFileSync(src, 'utf8'));
      if (j.people) for (const id of Object.keys(j.people)) { const k = id.split('::')[0]; if (!candidates.some((c) => c.key === k)) candidates.push({ key: k, id: k.split(':')[1] || '' }); }
      if (j.conversations) for (const k of Object.keys(j.conversations)) { if (!candidates.some((c) => c.key === k)) candidates.push({ key: k, id: k.split(':')[1] || '' }); }
    } catch {}
  }
  console.log('会话候选=' + candidates.map((c) => c.key).join(','));
  for (const root of roots) {
    const r = collectCorpus(root, candidates);
    files += r.files; bad += r.bad;
    for (const row of r.rows) rows.push(row);
  }
  const uniq = new Map();
  for (const row of rows) {
    const key = row.messageId || String(row.seq);
    if (!key) continue;
    const prev = uniq.get(key);
    if (!prev || (row.eventTs || 0) > (prev.eventTs || 0)) uniq.set(key, row);
  }
  rows = Array.from(uniq.values()).sort((a, b) => (a.eventTs || 0) - (b.eventTs || 0));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  console.log('files=' + files + ' bad=' + bad + ' rows=' + rows.length + ' legacy=' + rows.filter((r) => r.legacy).length + ' -> ' + out);
  const senders = new Map();
  for (const r of rows) senders.set(r.sender, (senders.get(r.sender) || 0) + 1);
  console.log('senders=' + senders.size + ' aim_marked=' + rows.filter((r) => r.aim).length);
  console.log('top=' + Array.from(senders.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => k + ':' + v).join(' '));
}