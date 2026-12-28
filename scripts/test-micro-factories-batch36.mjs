// 微型搬运工厂批量直测（第 36 批）：fetchPeerDisplayName 场所分流。
import assert from 'node:assert/strict';

import { createFetchPeerDisplayName } from '../src/bridge-fetch-peer-display-name.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) fetchPeerDisplayName：群聊查群名、私聊查陌生人信息、未知场所返回空
{
  const group = createFetchPeerDisplayName({
    queryGroupMuteV2: async (gid) => ({ groupName: `群-${gid}` }),
    onebotHttpAction: async () => ({ data: {} }),
    logThrottled: () => {},
  });
  assert.equal(await group('group:<group-id>'), '群-<group-id>', '群聊走群名');

  const priv = createFetchPeerDisplayName({
    queryGroupMuteV2: async () => ({ groupName: '不该用群名' }),
    onebotHttpAction: async () => ({ data: { remark: '备注甲' } }),
    logThrottled: () => {},
  });
  assert.equal(await priv('private:<qq-id>'), '备注甲', '私聊走陌生人备注');

  const other = createFetchPeerDisplayName({
    queryGroupMuteV2: async () => ({ groupName: '不该用' }),
    onebotHttpAction: async () => ({ data: { nickname: '不该用' } }),
    logThrottled: () => {},
  });
  assert.equal(await other('home:workbench'), '', '未知场所返回空');
  assert.equal(await other(''), '', '空 key 返回空');
  ok('fetchPeerDisplayName：群聊/私聊/未知场所分流正确');
}

console.log(`\n${n} 条全绿`);
