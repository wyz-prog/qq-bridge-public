// 直测：桌面侧回传的「假失败」不进熔断闸（2026-12-22）。
// 现场：qqbridge-qoder/qfmodel 端点表里没有，桌面每 5 分钟回传一条 fail/6~9ms，
// 桥把它当「档坏了」累加到 strikes=239，于是假熔断永久占着私聊链第 5~8 位。
// 判据：kind=fail 且耗时 <50ms → 只记健康账，不进 tier-fail-breaker。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureTierFailBreaker, tierFailBlockedFor } from '../src/tier/tier-fail-breaker.js';
import { createDrainDesktopTierEvents } from '../src/bridge-drain-desktop-tier-events.js';

let failed = 0;
const check = (name, cond) => { if (cond) console.log(`✓ ${name}`); else { failed++; console.error(`✗ ${name}`); } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tier-drain-'));
const eventsFile = path.join(dir, 'events.jsonl');
configureTierFailBreaker(path.join(dir, 'breaker.json'));

let offset = 0;
const drain = createDrainDesktopTierEvents({
  fs,
  desktopEventSeen: new Set(),
  logThrottled: () => {},
  log: () => {},
  recordTierOutcome: () => {},
  DESKTOP_EVENTS_FILE: eventsFile,
  setDesktopEventsOffset: (v) => { offset = v; },
  getDesktopEventsOffset: () => offset,
  DESKTOP_EVENT_KINDS: new Set(['fail', 'ok', 'throttle']),
});

const now = Date.now();
fs.writeFileSync(eventsFile, [
  JSON.stringify({ at: now, tier: 'ghost/none', kind: 'fail', ms: 7, code: '' }),   // 没到端点 → 不该进闸
  JSON.stringify({ at: now + 1, tier: 'real/broken', kind: 'fail', ms: 4200, code: '500' }), // 真失败 → 进闸
].join('\n') + '\n', 'utf8');

const applied = drain();
check('两条事件都被读到', applied === 2);
check('7ms 的假失败没进熔断闸', tierFailBlockedFor('ghost/none') === 0);
check('4.2s 的真失败进了熔断闸', tierFailBlockedFor('real/broken') > 0);

fs.rmSync(dir, { recursive: true, force: true });
if (failed) { console.error(`\n${failed} 条断言失败`); process.exit(1); }
console.log('\n3 条断言全部通过');
