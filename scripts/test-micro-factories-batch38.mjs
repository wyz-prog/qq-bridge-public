// 微型搬运工厂批量直测（第 38 批）：kindOfKey 场所判据收口 venueOf。
import assert from 'node:assert/strict';

import { kindOfKey } from '../src/bridge-islands-peel-2.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

assert.equal(kindOfKey('group:<group-id>'), 'group', '群聊判 group');
assert.equal(kindOfKey('private:<qq-id>'), 'private', '私聊判 private');
assert.equal(kindOfKey('home:workbench'), 'private', '未知键沿用现状落 private');
ok('kindOfKey：group/private/未知三档');

console.log(`\n${n} 条全绿`);
