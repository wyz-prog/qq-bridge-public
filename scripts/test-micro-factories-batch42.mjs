// 微型搬运工厂批量直测（第 42 批）：markRead 私聊硬闸判据收口 venueOf。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createMarkReadRoute } from '../src/console-routes/console-routes-social-markread.js';

const ROOT = path.resolve(import.meta.dirname, '..');
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

let captured = null;
// 不给 deps.isPrivateKey：工厂应不再依赖它；私聊未回先标读应被硬闸拦下（400）
const deps = {
  readBody: async () => ({ key: 'private:<qq-id>', allowSilent: false }),
  sendJson: (body, status) => { captured = { body, status }; },
  agentTokenOk: () => true,
  v2SessionAllowed: () => true,
  v2ToolEnabled: () => true,
  getSocialV2State: () => ({ unread: [{ seq: 1 }], wakeConfig: {}, recentMessages: [] }),
  requestedReadThroughSeqV2: () => null,
  unreadNewerThanReplyV2: () => [{ seq: 1 }],
  isSleepingConfigV2: () => false,
  preSleepWaitBlockedV2: () => false,
  preSleepWaitMsV2: () => 0,
  preSleepRemainingMs: () => 0,
  describePreSleepBlock: () => '',
  formatRemainingMs: () => '',
  speakGateBlockV2: () => '',
  acknowledgeMessagesV2: () => 0,
  ensureWakeableV2: () => {},
  markReadCalledKeys: new Set(),
  readThroughSeqV2: () => 0,
  saveSocialV2State: () => {},
  computeWakeSafetyV2: () => ({ guaranteed: false }),
  log: () => {},
};
const route = createMarkReadRoute(deps);
await route({ req: { headers: {} } });
assert.equal(captured.status, 400, '私聊未回先标读被硬闸拦下');
ok('markRead：私聊未回先标读被硬闸拦下，工厂不取 deps.isPrivateKey');

const src = fs.readFileSync(path.join(ROOT, 'src/console-routes/console-routes-social-markread.js'), 'utf8');
assert.match(src, /venueOf\(key\)\.isPrivate/);
assert.doesNotMatch(src, /deps\.isPrivateKey/);
ok('markRead：判据收口 venueOf，已无 deps.isPrivateKey 残留');

console.log(`\n${n} 条全绿`);
