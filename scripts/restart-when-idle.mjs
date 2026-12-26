#!/usr/bin/env node
// restart-when-idle.mjs — 等所有会话空闲后重启桥接，让新代码/新配置生效。
//
// 为什么需要它：桥接的代码与 config.json 都要重启才生效，但 QQ 群会话常常
// 一直活跃（消息不断、回合不断），硬重启会打断正在进行的对话。
// 本脚本轮询 /api/socialV2/states 的 lastAiReplyAt，等「所有会话连续 N 分钟
// 都没有新发言」再调 /api/restart。重启由 start.bat 守护自动拉起。
//
// 用法: node scripts/restart-when-idle.mjs [--idle-minutes 3] [--timeout-minutes 30]
//        --dry-run 只报告状态，不重启
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_PATH = path.join(ROOT, 'config.json');

const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const IDLE_MIN = Number(argOf('--idle-minutes', 3));
const TIMEOUT_MIN = Number(argOf('--timeout-minutes', 30));
const DRY = process.argv.includes('--dry-run');

const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
const PORT = cfg.consolePort || 3100;
const TOKEN = cfg.consoleToken || '';
const BASE = `http://127.0.0.1:${PORT}`;

async function api(pathname, method = 'GET') {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      'x-console-token': TOKEN,
      'content-type': 'application/json',
      'x-restart-source': 'restart-when-idle',
      'x-restart-reason': `idle-${IDLE_MIN}min`,
    },
    body: method === 'POST' ? '{}' : undefined,
  });
  return res.json();
}

function idleMinutes(conversations) {
  const now = Date.now();
  let min = Infinity;
  for (const c of conversations) {
    const t = Number(c.lastAiReplyAt || 0);
    // 从没发过言的会话不算「忙」——它本来就没在对话。
    const gap = t > 0 ? (now - t) / 60000 : Infinity;
    if (gap < min) min = gap;
  }
  return min;
}

const deadline = Date.now() + TIMEOUT_MIN * 60000;
console.log(`[restart-idle] 等待所有会话空闲 ${IDLE_MIN} 分钟（上限 ${TIMEOUT_MIN} 分钟）${DRY ? '｜dry-run 不重启' : ''}`);

while (Date.now() < deadline) {
  let states;
  try {
    states = await api('/api/socialV2/states');
  } catch (error) {
    console.log('[restart-idle] 读状态失败:', error?.message, '｜10s 后重试');
    await new Promise(r => setTimeout(r, 10000));
    continue;
  }
  const convs = states?.conversations || [];
  const idle = idleMinutes(convs);
  const desc = convs.map(c => {
    const t = Number(c.lastAiReplyAt || 0);
    const d = t > 0 ? ((Date.now() - t) / 60000).toFixed(1) + '分' : '-';
    return `${c.key}:${d}`;
  }).join(' ');
  if (idle >= IDLE_MIN) {
    console.log(`[restart-idle] 已空闲 ${idle.toFixed(1)} 分钟（${desc}）→ 重启`);
    if (DRY) { console.log('[restart-idle] dry-run，跳过重启'); process.exit(0); }
    try {
      const r = await api('/api/restart', 'POST');
      console.log('[restart-idle] 重启请求:', JSON.stringify(r));
    } catch (error) {
      console.log('[restart-idle] 重启请求失败:', error?.message);
    }
    // 事件驱动自动审计：桥接重启后跑一次语义存疑审计（零定时任务，借空闲窗口）。
    // 只标不删、失败静默，绝不因审计问题阻断重启后的桥接。
    try {
      const { spawn } = await import('node:child_process');
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
        const p = spawn(process.execPath, [path.join(ROOT, 'scripts', 'audit-experience-grounding.mjs'), '--auto', '--days', '1'], { cwd: ROOT, stdio: 'ignore' });
        p.on('close', finish);
        p.on('error', finish);
        const timer = setTimeout(finish, 120000);
      });
      console.log('[restart-idle] 重启后语义存疑审计已跑（流水 state/experience/suspect.jsonl）');
    } catch (error) {
      console.log('[restart-idle] 自动审计跳过:', error?.message);
    }
    process.exit(0);
  }
  console.log(`[restart-idle] 忙碌中（最短空闲 ${Number.isFinite(idle) ? idle.toFixed(1) : '-'} 分）｜${desc}｜20s 后再看`);
  await new Promise(r => setTimeout(r, 20000));
}
console.log('[restart-idle] 等待超时，未重启');
process.exit(2);
