#!/usr/bin/env node
// model-health.mjs — 实时模型健康快照（只读）。
//
// 数据来自桥接内存里的事件驱动健康层（每次真实调用结果立即入账），
// 不是定时探针：本脚本只读本地 /api/model-health，**不发任何外部模型请求**，
// 所以 --watch 每秒刷新也不会抢那 8 次/分钟的额度。
//
// 用法：
//   node scripts/model-health.mjs              看一次
//   node scripts/model-health.mjs --watch 5    每 5 秒刷新（Ctrl+C 退出）
//   node scripts/model-health.mjs --json       原样输出 JSON
//
// 只读，不改任何状态，不替人下结论（只呈现数值与原始状态）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const PORT = cfg.consolePort || 3100;
const TOKEN = cfg.consoleToken || '';
const BASE = `http://127.0.0.1:${PORT}`;
const AS_JSON = process.argv.includes('--json');
const watchIdx = process.argv.indexOf('--watch');
const WATCH_SEC = watchIdx >= 0 ? Math.max(1, Number(process.argv[watchIdx + 1]) || 5) : 0;

async function fetchHealth() {
  const res = await fetch(`${BASE}/api/model-health`, {
    headers: { 'x-console-token': TOKEN },
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const pad = (s, n) => String(s ?? '').padEnd(n, ' ');
function render(snap) {
  const lines = [];
  lines.push(`实时模型健康快照 · ${new Date(snap.at).toLocaleTimeString('zh-CN')} · 模式 ${snap.mode}${snap.enabled ? '' : '（已关闭）'} · 滚动窗口 ${Math.round(snap.windowMs / 60000)} 分钟`);
  lines.push('数据来自每次真实调用的事件打点，不是探针轮询；空档=本进程还没观测到它。');
  lines.push('');
  lines.push(`${pad('档位', 44)}${pad('健康分', 9)}${pad('连成', 7)}${pad('连败', 7)}${pad('样本', 7)}${pad('隔离', 7)}最近成功`);
  lines.push('─'.repeat(96));
  const tiers = Array.isArray(snap.tiers) ? snap.tiers : [];
  if (!tiers.length) lines.push('（暂无观测数据：桥接刚启动，或这一进程还没有真实调用结果入账）');
  for (const t of tiers) {
    const ago = t.lastOkAt ? `${Math.round((snap.at - t.lastOkAt) / 1000)}s 前` : '—';
    lines.push(`${pad(t.tier, 44)}${pad(t.score, 9)}${pad(t.streakOk, 7)}${pad(t.streakBad, 7)}${pad(t.samples, 7)}${pad(t.blocked ? '是' : '否', 7)}${ago}`);
  }
  lines.push('');
  lines.push(`共 ${tiers.length} 档有观测记录`);
  // 并发视图（2026-11-07）：回答「模型够不够分」。inUse = 此刻有多少会话正在用这一档，
  // limit = 该档允许的并发路数（撞限流会被临时压到 1），saturated = 已满员、新会话会被顺延。
  const conc = Array.isArray(snap.concurrency?.tiers) ? snap.concurrency.tiers : [];
  if (conc.length) {
    lines.push('');
    lines.push(`并发分档（活跃口径 = ${Math.round((snap.concurrency.activeMs || 45000) / 1000)} 秒内有事件）`);
    lines.push(`${pad('档位', 44)}${pad('在用', 7)}${pad('上限', 7)}${pad('状态', 9)}惩罚剩余`);
    lines.push('─'.repeat(96));
    for (const c of conc) {
      const pen = c.penaltyUntil ? `${Math.round((c.penaltyUntil - snap.at) / 1000)}s` : '—';
      const state = c.saturated ? '满员' : (c.inUse > 0 ? '在用' : '空闲');
      lines.push(`${pad(c.tier, 44)}${pad(c.inUse, 7)}${pad(c.limit, 7)}${pad(state, 9)}${pen}`);
    }
  }
  // 账户维度（2026-11-07）：同 provider 的档共用一个账号并发通道。
  // 只压档位不压账号，会出现「每档都没满、但账户已经满了」→ 1302 反复撞。
  const provs = Array.isArray(snap.concurrency?.providers) ? snap.concurrency.providers : [];
  if (provs.length) {
    lines.push('');
    lines.push('账户级并发（limit=0 表示未设上限；同 provider 共用一个账号额度）');
    lines.push(`${pad('provider', 16)}${pad('在用', 7)}${pad('上限', 7)}${pad('状态', 9)}额度已用`);
    lines.push('─'.repeat(96));
    for (const p of provs) {
      const q = snap.quota && Number.isFinite(snap.quota[p.provider]) ? `${Math.round(snap.quota[p.provider] * 100)}%` : '—';
      const state = p.saturated ? '满员' : (p.inUse > 0 ? '在用' : '空闲');
      lines.push(`${pad(p.provider, 16)}${pad(p.inUse, 7)}${pad(p.limit || '—', 7)}${pad(state, 9)}${q}`);
    }
  }
  lines.push('');
  lines.push(`端点 ${BASE}/api/model-health`);
  return lines.join('\n');
}

async function once(clear) {
  try {
    const snap = await fetchHealth();
    if (AS_JSON) { console.log(JSON.stringify(snap, null, 2)); return; }
    if (clear && process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
    console.log(render(snap));
  } catch (e) {
    const hint = /fetch failed|ECONNREFUSED|timeout|Timeout/i.test(String(e?.message ?? e))
      ? '桥接未运行、或还是旧进程（新端点需重启桥接后才加载）'
      : String(e?.message ?? e);
    console.error(`[model-health] 读不到实时快照：${hint}`);
    if (!WATCH_SEC) process.exitCode = 1;
  }
}

if (WATCH_SEC && !AS_JSON) {
  console.log(`[model-health] 每 ${WATCH_SEC}s 刷新（本地只读，不发外部模型请求）· Ctrl+C 退出`);
  await once(true);
  setInterval(() => { void once(true); }, WATCH_SEC * 1000);
} else {
  await once(false);
}
