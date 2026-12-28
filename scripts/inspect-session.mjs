#!/usr/bin/env node
// 读一场会话的原始事件，看她到底「说了没调工具」还是「压根没生成工具调用」（2026-12-20）
//
// 背景：私聊出现「零工具、正文 87 字不代发」。桥的判断是对的（没调 qq_say 就不发），
// 但问题在于**为什么没调**。两个完全不同的根因，修法相反：
//   A. 模型压根没生成 tool_use 块        → 这档不会调工具，换档/降级链要避开它
//   B. 模型生成了但被过滤/参数错被丢弃    → 修白名单/参数校验
// 所以必须看原始事件流，不能只看桥日志的结论。
//
// 用法：node scripts\inspect-session.mjs session-49fafe03-df5d-408e-9487-04ee293e85d4 [--tail=40]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const id = process.argv[2];
if (!id) { console.error('用法：node scripts\\inspect-session.mjs <sessionId> [--tail=N]'); process.exit(2); }
const tailN = Number((process.argv.find((a) => a.startsWith('--tail=')) || '').split('=')[1] || 30);

const roots = ['/srv/\agent-data\\.dsh\\sessions', '/home/user\\.dsh\\sessions'];
// 2026-12-23 修：以前只按 id 原样拼路径，传 `5387fcbb-…`（不带 session- 前缀）就报
// 「找不到会话」，而文件其实在 `session-5387fcbb-…/` 下——上一轮就是这样误判成"会话是空壳/不存在"。
// 现在先按原样找，再补 session- 前缀找，最后按目录名后缀兜底（短 id / 少打几位都能命中）。
const forms = [id, id.startsWith('session-') ? id : `session-${id}`];
let file = null;
for (const root of roots) {
  if (!fs.existsSync(root)) continue;
  const dirs = fs.readdirSync(root);
  for (const form of forms) {
    for (const dir of dirs) {
      const candidate = path.join(root, dir, form, 'session.v4.jsonl.zstd');
      if (fs.existsSync(candidate)) { file = candidate; break; }
    }
    if (file) break;
  }
  if (!file) {
    outer: for (const dir of dirs) {
      for (const sub of safeReaddir(path.join(root, dir))) {
        if (sub !== id && !sub.endsWith(id)) continue;
        const candidate = path.join(root, dir, sub, 'session.v4.jsonl.zstd');
        if (fs.existsSync(candidate)) { file = candidate; break outer; }
      }
    }
  }
  if (file) break;
}
function safeReaddir(p) { try { return fs.readdirSync(p); } catch { return []; } }
if (!file) { console.error(`找不到会话 ${id} 的记录文件`); process.exit(1); }

// 会话文件是**多帧 zstd**（每行一帧，共 42 帧这种量级）。Node 的流式解压遇到多帧
// 只会吐出第一帧就 end，所以必须按魔数 28 B5 2F FD 切开逐帧解。
function readMultiFrameZstd(buf) {
  const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const offsets = [];
  for (let i = 0; i + 3 < buf.length; i += 1) if (buf.compare(MAGIC, 0, 4, i, i + 4) === 0) offsets.push(i);
  if (!offsets.length) return { text: '', frames: 0, failed: 0 };
  const parts = [];
  let failed = 0;
  for (let i = 0; i < offsets.length; i += 1) {
    const slice = buf.subarray(offsets[i], i + 1 < offsets.length ? offsets[i + 1] : buf.length);
    try { parts.push(zlib.zstdDecompressSync(slice).toString('utf8')); } catch { failed += 1; }
  }
  return { text: parts.join(''), frames: offsets.length, failed };
}
const decoded = readMultiFrameZstd(fs.readFileSync(file));
const text = decoded.text;

const rows = text.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// 统计事件类型
const kinds = new Map();
const toolUses = [];
const assistantTexts = [];
for (const r of rows) {
  const k = String(r.type ?? r.kind ?? r.event?.type ?? '?');
  kinds.set(k, (kinds.get(k) ?? 0) + 1);
  const s = JSON.stringify(r);
  // 抓 tool_use / tool_call 痕迹（不同版本字段名不一样，直接全文找）
  if (/tool_use|tool_call|toolCall/i.test(s) && !/tool_result/i.test(s.slice(0, 200))) {
    const name = (s.match(/"name"\s*:\s*"([^"]{2,60})"/) || [])[1] || '?';
    toolUses.push({ type: k, name, time: r.time ?? r.at ?? r.timestamp ?? '' });
  }
  // 抓助手正文
  if (/assistant|message/i.test(k)) {
    // 2026-12-21 修：原来是 "([^"]{4,)}/ —— 量词少了闭合的 }，JS 把 `{4,` 当字面量，
    // 等于要求正文里出现 `{4,` 才匹配，于是 assistantTexts 永远是空、这段诊断一直静默失效。
    const s2 = s.match(/"text"\s*:\s*"([^"]{4,})"/);
    if (s2) assistantTexts.push({ type: k, text: s2[1].slice(0, 300) });
  }
}
console.log(`文件：${file}`);
console.log(`解帧 ${decoded.frames} 个（失败 ${decoded.failed}）`);
console.log(`事件 ${rows.length} 条｜类型：${[...kinds].map(([k, v]) => `${k}×${v}`).join('、')}\n`);
console.log(`工具调用痕迹：${toolUses.length} 处`);
for (const t of toolUses.slice(-15)) console.log(`  · ${t.type} ${t.name} ${t.time}`);
console.log(`\n助手正文片段（尾 ${tailN} 条）：`);
for (const a of assistantTexts.slice(-tailN)) console.log(`  · [${a.type}] ${a.text}`);

// --events：按事件流逐条打印（2026-12-23 并入 tmp\peek-session.mjs 的能力）。
// 看「她这一轮到底调了什么工具、工具返回了什么」用这个，比原始 JSON 好读。
if (process.argv.includes('--events')) {
  const textOfEvent = (r) => {
    const c = r?.data?.content ?? r?.data?.message?.content ?? r?.content ?? '';
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) return c.map((x) => (typeof x === 'string' ? x : x?.text ?? '')).join('');
    return '';
  };
  const oneLine = (r) => {
    const t = r.type || '?';
    if (t === 'tool/call') return `tool/call ${r.data?.name ?? '?'} ${JSON.stringify(r.data?.arguments ?? {}).slice(0, 100)}`;
    if (t === 'tool/result') return `tool/result ${r.data?.name ?? ''} ${textOfEvent(r).slice(0, 100)}`;
    if (/assistant\/message|^message$/.test(t)) return `说 ${textOfEvent(r).slice(0, 100)}`;
    return t;
  };
  console.log(`\n事件流（尾 ${Math.min(tailN, rows.length)} 条）：`);
  for (const r of rows.slice(-tailN)) console.log('  · ' + oneLine(r));
}

// 原始尾部，用户可自行核对
console.log(`\n原始尾部 ${Math.min(tailN, rows.length)} 条（截断 400 字）：`);
for (const r of rows.slice(-tailN)) {
  const s = JSON.stringify(r);
  console.log('  ' + (s.length > 400 ? s.slice(0, 400) + '…' : s));
}
