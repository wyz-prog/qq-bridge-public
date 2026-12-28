#!/usr/bin/env node
// 阶段四心跳探针 CLI（只读）：抓"事件写了但场所没读到"的静默失败。
//
// 用法：
//   node scripts/runtime-probe.mjs                    # 探针 + 校准路由
//   node scripts/runtime-probe.mjs --venue=home       # 指定场所读到的值（模拟断注入）
//   node scripts/runtime-probe.mjs --timeline         # 附控制台时间线（给人看）
//   node scripts/runtime-probe.mjs --json
//
// 只读：不写事件日志、不写 state、不动配置、不重启任何进程。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProbe, calibrate, buildConsoleTimeline, buildInjectionLine } from '../src/runtime/runtime-projection.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const has = (name) => process.argv.includes(`--${name}`);
const events = path.join(ROOT, 'state', 'runtime-events.jsonl');
const state = path.join(ROOT, 'state', 'shared-runtime-state.json');
const venueArg = arg('venue');

const route = calibrate({ eventsFile: events, stateFile: state, venue: venueArg });
const probe = runProbe(events, state, venueArg ?? route.truth ?? 'qq');
const result = {
  ts: new Date().toISOString(),
  probe,
  calibrate: route,
  injectionLine: buildInjectionLine(events),
  timeline: has('timeline') ? buildConsoleTimeline(events) : undefined
};

if (has('json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const flag = probe.ok && route.level === 'ok' ? '✅' : '⚠️';
  console.log(`${flag} 运行态探针：${probe.detail}`);
  console.log(`   校准路由：${route.level} —— ${route.detail}`);
  console.log(`   注入句：${result.injectionLine || '（无事件）'}`);
  if (has('timeline')) console.log(result.timeline);
}
process.exit(probe.ok && route.level === 'ok' ? 0 : 1);
