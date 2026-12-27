#!/usr/bin/env node
// 看她每一轮到底调了哪些工具、参数是什么、结果为什么失败（2026-12-20）
//
// 起因：私聊「不代发」，桥日志只说"零工具"，但会话原始事件里她自己写着
//   "I have tried multiple routes; all were rejected as not in the QQ bridge whitelist"
//   —— 这句话必须落到具体是哪个工具、哪个参数、哪条拒绝上，否则修不到根。
//
// 用法：node scripts\dump-turn-tools.mjs <sessionId>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const id = process.argv[2];
if (!id) { console.error('用法：node scripts\\dump-turn-tools.mjs <sessionId>'); process.exit(2); }

// 2026-12-24：原来第二个根是硬编码 `/home/user\.dsh\sessions`，隐私闸按真泄漏报红
// （会随镜像一起推出去）。改成按当前用户家目录推，语义不变、换机也不用改。
const roots = ['/srv/\agent-data\\.dsh\\sessions', path.join(os.homedir(), '.dsh', 'sessions')];
let file = null;
for (const root of roots) {
  if (!fs.existsSync(root) || file) continue;
  // 2026-12-24 改（审查建议 0585635，收低）：readdirSync 直接返回名字，遇到同名普通文件时
  // path.join 拼出来的路径当然不存在，只是白 stat；用 withFileTypes 先筛目录，顺手省掉误拼。
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    // 符号链接 / junction 指向目录时 isDirectory() 可能为 false，按链接一并放过；
    // 下面 path.join + existsSync 仍会校验真实目标，不存在就继续，不误拼。
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    const c = path.join(root, ent.name, id, 'session.v4.jsonl.zstd');
    if (fs.existsSync(c)) { file = c; break; }
  }
}
if (!file) { console.error('找不到会话文件'); process.exit(1); }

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

const rows = readMultiFrameZstd(fs.readFileSync(file)).split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const clip = (s, n = 700) => (s.length > n ? s.slice(0, n) + '…' : s);

const pending = new Map(); // callId -> tool 名
for (const r of rows) {
  const d = r.data ?? {};
  if (r.type === 'turn/start') console.log(`\n──────── TURN ${d.turn} ────────`);
  if (r.type === 'model/selection') console.log(`[模型] ${d.provider}/${d.model} effort=${d.effort || '-'}`);
  if (r.type === 'assistant/message') {
    const parts = d.message?.content ?? [];
    for (const p of parts) {
      if (p.type === 'reasoning' && p.text) console.log(`[她的思考] ${clip(p.text.replace(/\s+/g, ' '), 900)}`);
      if (p.type === 'text' && p.text) console.log(`[她要说的] ${clip(p.text.replace(/\s+/g, ' '), 500)}`);
      if (p.type === 'tool_use') {
        console.log(`[调用] ${p.name}  id=${String(p.id).slice(0, 24)}`);
        console.log(`       参数 ${clip(JSON.stringify(p.input ?? {}), 500)}`);
        pending.set(p.id, p.name);
      }
    }
  }
  if (r.type === 'tool/call') {
    const name = d.name ?? d.tool ?? pending.get(d.callId ?? d.id) ?? '?';
    console.log(`[tool/call] ${name} ${clip(JSON.stringify(d.arguments ?? d.input ?? {}), 400)}`);
    if (d.callId || d.id) pending.set(d.callId ?? d.id, name);
  }
  if (r.type === 'tool/result') {
    const ok = d.isError ?? d.ok;
    const name = pending.get(d.callId ?? d.id) ?? d.name ?? '?';
    const body = typeof d.content === 'string' ? d.content : JSON.stringify(d.content ?? d.result ?? '');
    console.log(`[结果] ${name} ${ok === true ? 'ok' : ok === false ? '❌失败' : ''} ${clip(body.replace(/\s+/g, ' '), 500)}`);
  }
  if (r.type === 'turn/end') console.log(`[回合结束] reason=${JSON.stringify(d.reason)}`);
}
