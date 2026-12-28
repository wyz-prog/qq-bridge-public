// 微型搬运工厂批量直测（第 40 批）：scheduleReplyCheckV2 场所判据收口 venueOf。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createScheduleReplyCheckV2 } from '../src/bridge-schedule-reply-check-v2.js';

const ROOT = path.resolve(import.meta.dirname, '..');
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 不给 deps.isPrivateV2：工厂应不再依赖它；私聊未配置恢复窗口时直接跳过、不排 timer
const deps = {
  log: () => {},
  getSocialV2State: () => ({ pendingWakeTimer: null, sleepTimer: null, replyCheckTimer: null, recentMessages: [] }),
  replyCheckSkipReasonV2: () => '',
  sendWakePromptV2: async () => {},
  cfg: { socialV2: { enabled: true, autoReplyCheckMs: 30000 } },
  socialV2: { paused: false },
  currentMode: 'reserved2',
};
const schedule = createScheduleReplyCheckV2(deps);
assert.equal(typeof schedule, 'function');
schedule('private:<qq-id>');
ok('scheduleReplyCheckV2：私聊未配置恢复窗口时跳过，不抛、不取 deps.isPrivateV2');

const src = fs.readFileSync(path.join(ROOT, 'src/bridge-schedule-reply-check-v2.js'), 'utf8');
assert.match(src, /venueOf\(key\)\.isPrivate/);
assert.doesNotMatch(src, /deps\.isPrivateV2/);
ok('scheduleReplyCheckV2：两处判据收口 venueOf，已无 deps.isPrivateV2 残留');

console.log(`\n${n} 条全绿`);
