// bridge-log —— 从 bridge.js 顶层整体搬出的日志链，bridge.js 与 islands 模块共用这一份。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRedactor } from './text/text-guards.js';
import { SENSITIVE_RE } from './sensitive.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const STATE_DIR = path.join(ROOT, "state");

// log 写盘前要脱敏，这里自带一份（与 bridge.js 的 KNOWN_AGENT_TOKENS 同步注入）
const KNOWN_AGENT_TOKENS = new Set();
const redactSensitiveText = createRedactor({ pattern: SENSITIVE_RE, tokens: KNOWN_AGENT_TOKENS });

// 日志落点隔离（2026-12-17）：ROOT 是从「本模块所在目录」推出来的，所以任何 import 了
// src/* 的测试 / harness / 临时仿真进程，虽然跑在自己的临时 ROOT 里，日志却照样写进
// 正式的 state/bridge.log —— 这就是「非生产实例把整段挂载日志刷进正式日志」的污染机制。
// 判据：只有真正的主入口（node ... src/bridge.js）才写 bridge.log；其余一律写
// state/bridge-aux.log。需要显式指定时用 QQBRIDGE_LOG_FILE，强制主入口用 QQBRIDGE_LOG_MAIN=1。
const ENTRY = String(process.argv[1] ?? '').replace(/\\/g, '/');
const IS_MAIN_ENTRY = /\/src\/bridge\.(?:js|mjs)$/i.test(ENTRY) || process.env.QQBRIDGE_LOG_MAIN === '1';

export const BRIDGE_LOG = process.env.QQBRIDGE_LOG_FILE
  ? path.resolve(process.env.QQBRIDGE_LOG_FILE)
  : path.join(STATE_DIR, IS_MAIN_ENTRY ? 'bridge.log' : 'bridge-aux.log');

export const LOG_LINE_MAX = 1000;

export function createCappedLogger(file, maxLines) {
  let lines = -1; // -1 = 还没数过
  return function append(text) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (lines < 0) {
        try {
          lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
        } catch {
          lines = 0;
        }
      }
      fs.appendFileSync(file, text, 'utf8');
      lines += 1;
      if (lines > maxLines) {
        // 轮转：当前文件改名为 .1（覆盖上一个备份），新文件从零开始。
        try {
          fs.renameSync(file, `${file}.1`);
        } catch {
          // 改名失败（被占用等）就退化成截断，保证文件不会无限增长。
          fs.writeFileSync(file, '', 'utf8');
        }
        lines = 0;
      }
    } catch {}
  };
}

export function localClock(atMs = Date.now()) {
  const d = new Date(atMs);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export const appendBridgeLog = createCappedLogger(BRIDGE_LOG, 2000);

export function log(...args) {
  let line;
  try {
    const body = args
      .map((a) => redactSensitiveText(typeof a === 'string' ? a : JSON.stringify(a)))
      .join(' ')
      .replace(/[\r\n]+/g, ' ');
    line = `${localClock()} [bridge] ${body.length > LOG_LINE_MAX ? `${body.slice(0, LOG_LINE_MAX)}…[截断]` : body}`;
  } catch {
    line = `${localClock()} [bridge] (日志参数无法序列化)`;
  }
  // console.log 必须自成一个 try：stdout 的读者（守护窗口）消失时会抛 EPIPE，
  // 而 log() 是从 socket 事件回调里被调用的 —— 一旦抛出就会变成未捕获异常把进程带走。
  try { console.log(line); } catch {}
  appendBridgeLog(`${line}\n`);
}

export const logThrottleState = new Map();

export function logThrottled(sig, windowMs, ...args) {
  const now = Date.now();
  const st = logThrottleState.get(sig);
  if (!st || now - st.at >= windowMs) {
    const merged = st && st.count > 1 ? `（同内容重复 ${st.count - 1} 次已合并）` : '';
    if (logThrottleState.size > 500) logThrottleState.clear(); // 兜底：别让签名表无限增长
    logThrottleState.set(sig, { at: now, count: 1 });
    log(...args, ...(merged ? [merged] : []));
    return true;
  }
  st.count += 1;
  return false;
}
