// 小吉操作结束提醒（2026-12-09）
// 数据源：DSH 的 contextActivity 投影，能覆盖 dsh-world 工具、MCP 工具和 Windows 桌面工具。
// 逻辑：操作类工具的累计次数增加 → 记一段操作；180 秒没有新增 → 气泡提醒；procedure_save → 立即提醒。
// 只读，不改 DSH、不重启、不联网（只连本机 DSH API）。

import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { NodeApiClient } from '../src/dsh/dsh-client.js';

const HOME_ID = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';
const STATE = 'D:/qq-bridge/state/xiaoji-ops-watch-node.json';
const LOG = 'D:/qq-bridge/state/xiaoji-ops.log';
const TOAST = 'D:/qq-bridge/scripts/notify-toast.ps1';
const IDLE_SECONDS = 180;
const NO_TOAST = process.argv.includes('--no-toast');
const OP = /^(mcp__windows__|mcp__computer|mcp__playwright__|mcp__puppeteer__|computer_use$|desktop$|page_|procedure_(?:run|save)$)/;

process.on('unhandledRejection', (error) => {
  logLine('watcher 失败：' + (error?.message || error));
});

const cfg = JSON.parse(fs.readFileSync('D:/qq-bridge/config.json', 'utf8'));
const dsh = cfg.dsh ?? {};
const api = new NodeApiClient(dsh.baseUrl, undefined, {
  token: dsh.authToken,
  tokenExplicit: dsh.authTokenExplicit === true,
  header: dsh.authHeader,
  prefix: dsh.authPrefix,
  allowRemote: dsh.allowRemote === true,
});

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    return { day: '', counts: {}, pending: null };
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  const text = JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 1);
  fs.writeFileSync(STATE, text, 'utf8');
}

function logLine(message) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    const stamp = new Date().toLocaleString('sv-SE', { hour12: false }).replace('T', ' ');
    fs.appendFileSync(LOG, `${stamp} ${message}\n`, 'utf8');
  } catch {}
}

function toast(title, text) {
  if (NO_TOAST) return;
  try {
    spawn(EXE('powershell.exe'), [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', TOAST, '-Title', title, '-Text', text,
    ], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  } catch {}
}

function todayLocal() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const state = readState();
const day = todayLocal();
if (state.day !== day) {
  state.day = day;
  state.counts = {};
}

const raw = await api.callUnary('session/projections', { sessionId: HOME_ID });
const values = ((raw?.result ?? raw)?.value ?? {}).values ?? {};
const tools = values?.contextActivity?.days?.[day]?.tools ?? {};

let counts = state.counts ?? {};
for (const [tool, info] of Object.entries(tools)) {
  if (!OP.test(tool)) continue;
  const n = Number(info?.n) || 0;
  const before = Number(counts[tool]) || 0;
  if (n < before) {
    counts[tool] = n;
    continue;
  }
  if (n === before) continue;

  const delta = n - before;
  counts[tool] = n;
  const at = Number(info?.last) ? new Date(Number(info.last)).toISOString() : new Date().toISOString();
  const summary = `${tool} ×${delta}`;

  if (tool === 'procedure_save') {
    const message = `她存了一条操作：${summary}`;
    logLine(message);
    toast('小吉存了一条操作', message);
    state.pending = null;
    continue;
  }

  if (!state.pending) {
    state.pending = { ops: 0, tools: [], lastAt: at, lastSummary: summary };
  }
  state.pending.ops += delta;
  if (!state.pending.tools.includes(tool)) state.pending.tools.push(tool);
  state.pending.lastAt = at;
  state.pending.lastSummary = summary;
}
state.counts = counts;

if (state.pending && state.pending.ops > 0) {
  const last = Date.parse(state.pending.lastAt) || Date.now();
  const idle = (Date.now() - last) / 1000;
  if (idle >= IDLE_SECONDS) {
    const message = `小吉刚做完一段操作：${state.pending.ops} 次（${state.pending.tools.join('、')}），最后一步：${state.pending.lastSummary}`;
    logLine(message);
    toast('小吉操作完了', message);
    state.pending = null;
  } else if (idle > 21600) {
    state.pending = null;
  }
}

writeState(state);
