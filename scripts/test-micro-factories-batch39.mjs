// 微型搬运工厂批量直测（第 39 批）：privateTurnWatchdogTick 场所判据收口 venueOf。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createPrivateTurnWatchdogTick } from '../src/bridge-private-turn-watchdog-tick.js';

const ROOT = path.resolve(import.meta.dirname, '..');
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 不给 deps.isPrivateKey：工厂应不再依赖它，构造与空轮询都不抛
const deps = {
  privateTurnWatchdog: new Map(),
  isDeepSleep: () => false,
  log: () => {},
  isSessionAllowedInCurrentMode: () => true,
  hasRealInflightV2: () => false,
  privateTurnWatchdogMs: () => 1000,
  rollbackReadStateIfNoReplyV2: () => false,
  dropPendingWakeKey: () => {},
  disarmPendingWakeLease: () => {},
  scheduleWakeV2: () => {},
  cfg: {},
  socialV2: { conversations: new Map(), paused: false },
  v2TurnStartAt: new Map(),
  pendingWakeKeys: new Set(),
  TURN_BUSY_LEASE_MS: 10000,
  pendingWakeStats: { watchdog: 0 },
  api: {},
  getState: () => ({ sessions: {} }),
};
const tick = createPrivateTurnWatchdogTick(deps);
assert.equal(typeof tick, 'function');
tick();
ok('watchdog-tick：不再取 deps.isPrivateKey，空轮询不抛');

const src = fs.readFileSync(path.join(ROOT, 'src/bridge-private-turn-watchdog-tick.js'), 'utf8');
assert.match(src, /venueOf\(key\)\.isPrivate/, '判据走 venueOf');
assert.doesNotMatch(src, /deps\.isPrivateKey/, '已无 deps.isPrivateKey 残留');
ok('watchdog-tick：源码判据收口 venueOf');

console.log(`\n${n} 条全绿`);
