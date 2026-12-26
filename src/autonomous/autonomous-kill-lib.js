// 全局 kill switch：同步 isFrozen 检查，冻结本身写审计。
// 与 socialV2.paused 独立。默认 enabled=true（可关）。
// P0（AT6）：默认 stateDir + 冻结状态落文件标志，跨进程可读、无静默冻结。
// P1（AT10）：isFrozen() 读文件标志，新实例/跨进程立刻看到冻结；unfreeze 同步清标志。
import fs from 'node:fs';
import path from 'node:path';
import { appendAudit } from './autonomous-audit-lib.js';

export const KILL_DEFAULTS = Object.freeze({ enabled: true, targetMs: 1000 });
const FLAG_FILE = 'kill-flag.json';

export function resolveKillConfig(cfg = {}) {
  const raw = cfg?.autonomous?.killSwitch ?? cfg?.killSwitch;
  if (raw === false || raw?.enabled === false) return { ...KILL_DEFAULTS, enabled: false };
  const k = raw ?? {};
  return {
    enabled: k.enabled !== false,
    targetMs: Number.isFinite(k.targetMs) && k.targetMs > 0 ? k.targetMs : KILL_DEFAULTS.targetMs
  };
}

function flagPath(stateDir) {
  return path.join(stateDir, FLAG_FILE);
}

function readFlag(stateDir) {
  if (!stateDir) return null;
  try {
    const raw = fs.readFileSync(flagPath(stateDir), 'utf8');
    const j = JSON.parse(raw);
    return typeof j?.frozen === 'boolean' ? j : null;
  } catch { return null; }
}

export function createKillSwitch(cfg = {}, opts = {}) {
  const conf = resolveKillConfig(cfg);
  const defaultStateDir = opts.stateDir ?? cfg?.autonomous?.killSwitch?.stateDir ?? cfg?.killSwitch?.stateDir ?? null;
  let frozen = false;
  let pendingIntent = null;

  const writeFlag = (sd, value, at) => {
    if (!sd) return;
    try {
      fs.mkdirSync(sd, { recursive: true });
      // 原子写：临时文件 + rename，避免跨进程读到半截 JSON。
      const tmp = flagPath(sd) + `.tmp-${process.pid}-${at}`;
      fs.writeFileSync(tmp, JSON.stringify({ frozen: value, at }), 'utf8');
      fs.renameSync(tmp, flagPath(sd));
    } catch { /* 标志写失败不阻断，审计仍写 */ }
  };

  const api = {
    config: conf,
    // AT10：先读文件标志（跨进程真源），再退本地内存态。
    isFrozen() {
      const flag = readFlag(defaultStateDir);
      if (flag) return flag.frozen;
      return frozen;
    },
    stashIntent(intent) { pendingIntent = intent; },
    freeze(o = {}) {
      if (!conf.enabled || api.isFrozen()) return false;
      frozen = true;
      const at = o.at ?? Date.now();
      const sd = o.stateDir ?? defaultStateDir;
      if (sd) appendAudit(sd, { module: 'kill', event: 'FREEZE', detail: { at } }, { ...o, at, stateDir: sd });
      writeFlag(sd, true, at);
      return true;
    },
    unfreeze(o = {}) {
      if (!api.isFrozen()) return false;
      frozen = false;
      const dropped = pendingIntent;
      pendingIntent = null; // 解冻作废旧意图，避免补跑
      const at = o.at ?? Date.now();
      const sd = o.stateDir ?? defaultStateDir;
      if (sd) appendAudit(sd, { module: 'kill', event: 'UNFREEZE', detail: { dropped: !!dropped, at } }, { ...o, at, stateDir: sd });
      writeFlag(sd, false, at);
      return true;
    },
    status() {
      return { enabled: conf.enabled, frozen: api.isFrozen(), targetMs: conf.targetMs, pendingIntent: !!pendingIntent };
    }
  };
  return api;
}
