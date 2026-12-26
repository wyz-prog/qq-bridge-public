#!/usr/bin/env node
// M1 presence 判定器的只读探针。
// 信号来自现成的 lib-busy.busySnapshot（桥接 API + 最后有意义日志行 + 会话 mtime），
// 不新增任何 P/Invoke、不采集 GetLastInputInfo、不触发任何自主动作。
// 输入空闲信号缺失时，判定器按「信号不足 → 保守 PRESENT」处理（这是设计的一部分）。
//
//   node scripts/autonomous-presence.mjs              # 判一次当前状态
//   node scripts/autonomous-presence.mjs --json       # 给程序读的结构化输出
//   node scripts/autonomous-presence.mjs --demo       # 用假信号演示四态迁移（不碰真实系统）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { busySnapshot, readConsoleCfg } from './lib-busy.mjs';
import {
  resolvePresenceConfig, classifyPresence
} from '../src/autonomous/autonomous-presence-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const loadCfg = () => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); }
  catch { return {}; }
};

function demo() {
  const cfg = resolvePresenceConfig({});
  const T0 = Date.parse('2026-12-05T14:00:00+08:00');
  const cases = [
    ['刚碰过键鼠', { lastInputAt: T0 }, T0 + 1000, null],
    ['疑似空闲 4min', { lastInputAt: T0 }, T0 + 240_000, null],
    ['确认离开 21min', { lastInputAt: T0 }, T0 + 21 * 60_000, null],
    ['回合在途但空闲 21min', { lastInputAt: T0, roundActive: true }, T0 + 21 * 60_000, null],
    ['回来（刚输入）', { lastInputAt: T0 + 21 * 60_000 }, T0 + 21 * 60_000 + 500,
      { state: 'AWAY', since: T0, why: '确认离开' }],
  ];
  let prev = null;
  for (const [name, signals, at, forcedPrev] of cases) {
    const r = classifyPresence({ signals: { ...signals, locked: false }, prev: forcedPrev || prev, cfg, at });
    console.log(`${name.padEnd(22)} → ${r.state.padEnd(9)} (${r.why})`);
    if (!forcedPrev) prev = r;
  }
}

async function main() {
  if (has('demo')) { demo(); return; }
  const cfg = await loadCfg();
  const pc = resolvePresenceConfig(cfg);
  if (!pc.enabled) { console.log('presence 关闭（autonomous.presence.enabled=false）'); return; }

  const snap = await busySnapshot(readConsoleCfg());
  // 只把现成信号喂进去；输入空闲/锁屏信号缺失 → 判定器保守处理。
  const signals = {
    lastInputAt: null,
    locked: null,
    roundActive: snap.gapMin < (cfg?.autonomous?.presence?.busyActiveMin ?? 2) ? true : null,
    busyGapMin: snap.apiOk ? snap.gapMin : null
  };
  const r = classifyPresence({ signals, prev: null, cfg, at: Date.now() });
  const out = {
    state: r.state, why: r.why, idleMs: r.idleMs,
    cfg: { suspectMs: pc.suspectMs, awayMs: pc.awayMs, returnGraceMs: pc.returnGraceMs },
    snapshot: { gapMin: snap.gapMin, apiOk: snap.apiOk, latestAt: snap.latestAt }
  };
  if (has('json')) console.log(JSON.stringify(out, null, 2));
  else console.log(`状态 ${r.state}｜${r.why}｜桥日志空闲 ${snap.gapMin.toFixed(1)}min（API ${snap.apiOk ? '通' : '断'}）`);
}

main().catch((e) => { console.error('[presence] 失败：' + (e?.stack || e)); process.exitCode = 1; });
