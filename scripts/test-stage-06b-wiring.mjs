// bridge-stage-06b.js 阶段函数装配 + 可独立验证的辅助函数直测（不跑真实桥接）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runStage06b } from '../src/bridge-stage-06b.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-stage06b-'));
const scope = {
  KNOWN_AGENT_TOKENS: ['abc', 'tok-secret'],
  cfg: { dsh: { baseUrl: 'http://127.0.0.1:9999/' } },
  manualPromotion: () => null,
  autoPromotion: () => null,
  TIER_TRANSPORT_RE: /ECONNRESET|timeout/i,
  TIER_QUOTA_RE: /quota|额度/i,
  TIER_CONTENT_REFUSAL_RE: /内容安全|content policy/i,
  STATE_DIR: tmp,
  LINGXI_AUTO_FILE: path.join(tmp, 'lingxi-auto.json'),
  WAKE_TRIGGER_KEYS: ['a', 'b'],
  socialV2: { conversations: new Map() },
  promptQueues: new Map(),
  social: { states: new Map(), silentContext: new Map(), pendingTimers: new Map() },
  cancelSocialTimers: () => {},
  isWaitBusyV2: () => false,
  roleHintForMode: (mode) => `hint:${mode}`,
  readJsonSafe: () => [{ f: 1 }],
  FEEDBACK_FILE: path.join(tmp, 'feedback.json'),
  wait: null,
};
assert.equal(await runStage06b({ scope }), false);
ok('runStage06b 装配完返回 false，把工具函数挂到 scope');
assert.equal(typeof scope.sendBurstToQQ, 'function');
assert.equal(typeof scope.toModelMedia, 'function');
assert.equal(typeof scope.effectivePromotion, 'function');

assert.equal(scope.redactKnownTokensOnly('xx abc yy tok-secret'), 'xx *** yy ***');
ok('redactKnownTokensOnly 抹掉已知 agent token');

assert.equal(scope.effectivePromotion('chat'), null);
ok('effectivePromotion：无人工/自动促销返回 null');

assert.equal(scope.restoreInboundText('group:1', '原样返回'), '原样返回');
ok('restoreInboundText：脱敏开关关闭时原样返回');

assert.equal(scope.isContentRefusal('网络 timeout'), false);
assert.equal(scope.isContentRefusal('额度 quota 用尽'), false);
assert.equal(scope.isContentRefusal('触发内容安全策略'), true);
ok('isContentRefusal：传输/额度类不算内容拒答，内容安全才算');

assert.deepEqual(scope.workbuddyProxyPorts(), [8787, 8789]);
ok('workbuddyProxyPorts 默认只留两号');
assert.equal(scope.routerV1Endpoint(), 'http://127.0.0.1:9999/v1/chat/completions');
ok('routerV1Endpoint 拼出 v1 端点');
assert.equal(scope.readLingxiAuto(), null);
scope.writeLingxiAuto({ token: 'x' });
assert.deepEqual(scope.readLingxiAuto(), { token: 'x' });
ok('writeLingxiAuto / readLingxiAuto 落盘读回');

assert.deepEqual(scope.pickWakeTriggersV2({ a: 1 }, { a: 9, b: 2 }), { a: 1, b: 2 });
ok('pickWakeTriggersV2 源优先、缺的用兜底');
assert.equal(scope.initialPromptMaxChars(), 2000);
scope.cfg.socialV2 = { initialPromptMaxChars: 300 };
assert.equal(scope.initialPromptMaxChars(), 300);
ok('initialPromptMaxChars 默认 2000、可被 cfg 覆盖');
assert.equal(scope.pendingWakeMaxWaitMs(), 90000);
ok('pendingWakeMaxWaitMs 默认 90000');
assert.equal(scope.currentRoleHint({}), 'hint:v1');
ok('currentRoleHint 委托给 roleHintForMode');
assert.deepEqual(scope.readFeedbackEntries(), [{ f: 1 }]);
ok('readFeedbackEntries 读不到数组时回落空数组');
scope.socialV2.conversations.set('group:1', { replyCheckTimer: null });
scope.cancelReplyCheckV2('group:1');
assert.equal(scope.socialV2.conversations.get('group:1').replyCheckTimer, null);
ok('cancelReplyCheckV2 无 timer 时安全返回');
assert.equal(scope.hasRealInflightV2('group:2'), false);
scope.promptQueues.set('group:2', { running: true, queue: [] });
assert.equal(scope.hasRealInflightV2('group:2'), true);
scope.promptQueues.delete('group:2');
ok('hasRealInflightV2 认 running 队列');
let rej = '';
scope.promptQueues.set('group:3', { running: false, queue: [{ reject: (e) => { rej = e.message; } }] });
scope.drainPromptQueue('group:3', '排队取消');
assert.equal(rej, '排队取消');
assert.equal(scope.promptQueues.size, 0);
ok('drainPromptQueue 拒绝排队项并清队列');
scope.social.states.set('group:4', {});
scope.leaveActive('group:4');
assert.equal(scope.social.states.has('group:4'), false);
ok('leaveActive 清掉会话状态');
scope.social.pendingTimers.set('group:5', [setTimeout(() => {}, 50)]);
scope.cancelAllSocialTimers();
assert.equal(scope.social.pendingTimers.size, 0);
ok('cancelAllSocialTimers 清空所有计时器');
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${n} 条全绿`);