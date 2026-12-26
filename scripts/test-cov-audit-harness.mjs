#!/usr/bin/env node
// audit-bridge-harness 包装层直测（2026-12-20 补）。
// 背景：白盒主力 test-audit-bridge.mjs 只在 WHITEBOX 批跑；applyProbeResult /
// loadModelChainState / saveModelChainState / setSelfIdentity / 提醒提示词包装这几条
// 「12-19 白盒补口」在常规批里没人点，行覆盖从基线 91.41 跌到 86.64。
// 本文件只走 bridgeHarness 公共入口 + 临时目录桩：不连网、不起 MCP/DSH、不读真实 STATE_DIR。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeHarness } from './audit-bridge-harness.mjs';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log(`PASS ${name}`); }
  catch (error) { failures++; console.error(`FAIL ${name} — ${error.message}`); }
};

const h = await bridgeHarness({ config: {} });

// 1. state 是 defineProperty 活引用包装：读得到 S.state，且会话/策略两个键都在
check('state 包装返回会话与策略两个键', () => {
  assert.ok(h.state && typeof h.state === 'object', 'state 必须是对象');
  assert.ok('sessions' in h.state, 'state 上要有 sessions');
  assert.ok('sessionPolicies' in h.state, 'state 上要有 sessionPolicies');
});

// 2. 模式包装往返：setMode 写 S，getMode 经活引用读回来
check('setMode/getMode 往返一致', () => {
  h.setMode('closed-agent');
  assert.equal(h.getMode(), 'closed-agent');
  h.setMode('chat');
  assert.equal(h.getMode(), 'chat');
});

// 3. 纪元/计划包装返回结构：epoch 是数字；晋升计划可能为 null（bridge 未挂该口时）
check('纪元与晋升计划包装返回结构', () => {
  assert.equal(typeof h.modelSelectionEpoch(), 'number', 'modelSelectionEpoch 回数字');
  const plan = h.autoPromotionPlan();
  assert.ok(plan === null || typeof plan === 'object', 'autoPromotionPlan 为 null 或对象');
});

// 4. 身份包装：写 S 昵称/账号并清懒装配缓存；身份文本重建后读到新昵称（对齐 #29 用例）
check('setSelfIdentity 写身份，身份文本读到新昵称', () => {
  h.setSelfIdentity('测试号', '10001');
  const line = h.selfIdentityTextV2();
  assert.ok(typeof line === 'string', '身份文本是字符串');
  assert.match(line, /测试号/, '身份文本带上新昵称（缓存已清，不是旧闭包）');
  h.setSelfIdentity('', '');
  assert.equal(h.selfIdentityTextV2(), '', '身份未知时不注入空身份行');
});

// 5. 提醒提示词包装：合法会话键返回非空提示文本
check('buildWakeReminderPromptV2 返回提示文本', () => {
  const text = h.buildWakeReminderPromptV2('private:123');
  assert.ok(typeof text === 'string' && text.length > 0, '提示词是非空字符串');
});

// 6. 回合事件包装：落一条 turn/end 并回读到事件记录
check('trackTurnEvent 落回合事件并返回记录', () => {
  const ev = h.trackTurnEvent('private:123', { type: 'turn/end', data: { turn: 3 } });
  assert.ok(ev && typeof ev === 'object', '回读到事件记录');
  assert.ok('ended' in ev, '事件记录带 ended 字段');
});

// 7. 二代消息落库包装：appendSocialV2Message 写进 v2 域（不抛即落库路径走通）
check('appendSocialV2Message 走通二代落库路径', () => {
  h.appendSocialV2Message('group:456', '群友A', '看这个', '看这个');
  const domain = h.getSocialMediaDomain?.();
  assert.ok(domain, 'v2 域可取到');
});

// 8. 探针闸门包装：长隔离档被 usage 正常探针放行（对齐 PROBE_GATE ② 的档位侧）
check('applyProbeResult：usage 正常清掉档位长隔离', () => {
  const tier = 'modelscope/ZhipuAI/GLM-5.2';
  h.modelTierQuarantine.set(tier, Date.now() + 24 * 3600_000);
  h.modelProviderQuarantine.set('modelscope', Date.now() + 24 * 3600_000);
  const q = h.quotaMonitorState;
  q.tiers = q.tiers || {};
  q.tiers[tier] = { at: Date.now(), kind: 'ok', detail: '可用' };
  h.applyProbeResult(
    { tier, provider: 'modelscope' },
    { kind: 'usage', detail: 'ok', ratio: 0.12, reqRatio: 0.1, reqUsed: 70, reqLimit: 700 },
    'usage'
  );
  assert.equal(h.modelTierQuarantine.has(tier), false, '档位长隔离被清');
});

// 9. 模型链状态落盘/回灌包装：加载先建工厂 → 保存落盘 → 清内存 → 加载回灌（覆盖缓存构造与复用两支）
check('saveModelChainState/loadModelChainState 落盘回灌', () => {
  // 首次加载：工厂还没缓存，这里走构造分支（磁盘无文件也不能炸）
  h.loadModelChainState();
  const tier = 'modelscope/ZhipuAI/GLM-5.2';
  h.modelTierQuarantine.set(tier, Date.now() + 24 * 3600_000);
  h.modelProviderQuarantine.set('modelscope', Date.now() + 24 * 3600_000);
  h.saveModelChainState();
  const statePath = path.join(h.temp, 'state', 'model-chain-state.json');
  assert.ok(fs.existsSync(statePath), '落盘文件存在');
  const disk = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.ok(disk.quarantine?.[tier], '磁盘含档位隔离');
  assert.ok(disk.providerQuarantine?.modelscope, '磁盘含整厂隔离');
  h.modelTierQuarantine.clear();
  h.modelProviderQuarantine.clear();
  h.loadModelChainState(); // 第二次：走缓存复用分支
  assert.ok(Number(h.modelTierQuarantine.get(tier) || 0) > Date.now(), '重启后档位隔离回灌');
  assert.ok(Number(h.modelProviderQuarantine.get('modelscope') || 0) > Date.now(), '重启后整厂隔离回灌');
});

// 10. files 入参：额外状态文件落进临时目录（对象走 JSON、字符串原样写），实例照常起来
{
  const h2 = await bridgeHarness({
    config: {},
    files: {
      'state/extra-fixture.json': { note: 'fixture' },
      'state/notes.txt': 'corrupt-not-json',
    }
  });
  try {
    assert.ok(fs.existsSync(path.join(h2.temp, 'state/extra-fixture.json')), '对象状态文件落盘');
    assert.ok(fs.existsSync(path.join(h2.temp, 'state/notes.txt')), '字符串状态文件原样落盘');
    // 这一实例先 save 再 load：走 save 工厂构造分支（主实例是 load 先建缓存）
    h2.saveModelChainState();
    h2.loadModelChainState();
  } finally { await h2.close(); }
}

// 11. 假网关直调：把 FakeBot 的成员/取图/发送/兜底方法走一遍。
// 这几支原本只有 test-voice / test-sticker-http-fallback 那类重测试才会碰到；
// 常规批里没人点，harness 自己的行覆盖就一直在 86 上下打转。
try {
  const list = await h.bot.getGroupMemberList({ group_id: 456 });
  assert.equal(list.status, 'ok', '成员列表回 ok');
  assert.equal(list.data.length, 3, '成员列表三个夹具成员');
  const one = await h.bot.getGroupMemberInfo({ user_id: 111, group_id: 456 });
  assert.equal(one.data.user_id, 111, '单成员回传 user_id');
  const img = await h.bot.getImage({ file: 'fixture.png' });
  assert.ok(img.base64, '取图回 base64');
  assert.equal(h.calls.images.at(-1), 'fixture.png', '取图调用被记录');
  const req1 = await h.bot.request('get_group_member_list', { group_id: 456 });
  assert.equal(req1.data.length, 3, 'raw request 的成员列表分支');
  const req2 = await h.bot.request('fetch_custom_face_detail', {});
  assert.ok(Array.isArray(req2.data), 'raw request 兜底回表情数组');
  await h.bot.fetchFaceEntity('face-1');
  assert.equal(h.calls.faces.at(-1), 'face-1', '取表情实体被记录');
  await h.bot.sendPrivateMessage(123, '私聊夹具');
  assert.equal(h.calls.sent.at(-1).kind, 'private', '私聊发送被记录');
  await h.bot.sendGroupMessage(456, '群聊夹具');
  assert.equal(h.calls.sent.at(-1).kind, 'group', '群聊发送被记录');
  console.log('PASS 假网关 FakeBot 方法全覆盖');
} catch (error) {
  failures++;
  console.error(`FAIL 假网关 FakeBot 方法全覆盖 — ${error.message}`);
}

// 12. HTTP 兜底分支：ptt_text / stranger_info / group_info / get_msg / custom_face_detail。
// 这些 action 只在语音、会话标题、群名、语音落地校验时才走；harness 的假网关必须逐个点一次，
// 否则 CI 上一旦相关重测试没登记，这几十行就是「永久未覆盖」。
if (typeof h.onebotHttpAction === 'function') {
  try {
    const results = [];
    results.push(await h.onebotHttpAction('fetch_ptt_text', { file: 'fixture-record.amr', out_format: 'text' }));
    results.push(await h.onebotHttpAction('get_stranger_info', { user_id: 1016074470 }));
    results.push(await h.onebotHttpAction('get_stranger_info', { user_id: 999999 }));
    results.push(await h.onebotHttpAction('get_group_info', { group_id: 456 }));
    results.push(await h.onebotHttpAction('get_msg', { message_id: 9001 }));
    results.push(await h.onebotHttpAction('fetch_custom_face_detail', {}));
    for (const r of results) assert.notEqual(typeof r, 'undefined', 'HTTP 兜底每个 action 都要有返回');
    const http = h.calls.http.filter((c) => /fetch_ptt_text|get_stranger_info|get_group_info|get_msg|fetch_custom_face_detail/.test(c.url));
    assert.ok(http.length >= 6, '假网关记录到 HTTP 调用');
    console.log('PASS HTTP 兜底五分支全覆盖');
  } catch (error) {
    failures++;
    console.error(`FAIL HTTP 兜底五分支全覆盖 — ${error.message}`);
  }
}

await h.close();
if (failures) { console.error(`\n${failures} 组断言失败`); process.exit(1); }
console.log('✓ test-cov-audit-harness：包装层直测通过');
