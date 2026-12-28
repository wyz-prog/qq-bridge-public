// 微型搬运工厂批量直测（第 41 批）：scheduleWakeV2 场所判据收口 venueOf。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createScheduleWakeV2 } from '../src/bridge-wake-schedule.js';

const ROOT = path.resolve(import.meta.dirname, '..');
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 不给 deps.isPrivateKey：工厂应不再依赖它；私聊首条消息走私聊窗口分支不抛
const deps = {
  prewarmService: () => {},
  ttsConfig: () => ({}),
  log: () => {},
  isSessionAllowedInCurrentMode: () => true,
  getSocialV2State: () => ({ pendingWakeTimer: null, pendingWakeReason: null, sleepTimer: null, wakeConfig: {} }),
  wakePriorityV2: () => 0,
  privateWakeDebounceEnabled: () => true,
  sendWakePromptV2: async () => {},
  privateBatchWindowMs: () => 10000,
  isConversationBusyV2: () => false,
  notePendingWakeV2: () => {},
  cancelReplyCheckV2: () => {},
  getCfg: () => ({ socialV2: { enabled: true, wake: { batchWindowMs: 8000 } }, ownerQQ: '<qq-id>', identity: {} }),
  getSocialV2: () => ({ paused: false }),
  selfPresenceElsewhere: () => null,
};
const schedule = createScheduleWakeV2(deps);
assert.equal(typeof schedule, 'function');
schedule('private:<qq-id>', 'prob', { force: true });
ok('scheduleWakeV2：私聊首条走私聊窗口分支，不抛、不取 deps.isPrivateKey');

const src = fs.readFileSync(path.join(ROOT, 'src/bridge-wake-schedule.js'), 'utf8');
assert.match(src, /venueOf\(key\)\.isPrivate/);
assert.doesNotMatch(src, /deps\.isPrivateKey/);
ok('scheduleWakeV2：两处判据收口 venueOf，已无 deps.isPrivateKey 残留');

console.log(`\n${n} 条全绿`);
