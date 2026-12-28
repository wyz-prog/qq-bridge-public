// test-delivery-failure.mjs —— 第 76 刀：createDeliveryFailureHandler 直测
// 覆盖：超限/模型侧拒收/我方窗口提示/折叠/第三方静默/silent/farewell/敏感隐藏。
import { createDeliveryFailureHandler } from '../src/bridge-delivery-failure.js';

let n = 0;
const okA = async (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

const makeDeps = (over = {}) => {
  const calls = [];
  const rec = (name) => (...a) => { calls.push([name, ...a]); };
  const deps = {
    shouldAuditKey: () => false,
    SENSITIVE_RE: /secret/i,
    isPromptOverflowError: () => false,
    recoverPromptOverflow: () => true,
    appendActivity: rec('appendActivity'),
    isModelSideReject: () => false,
    logThrottled: rec('logThrottled'),
    log: rec('log'),
    isOwnPrivateKey: () => true,
    recordDeliveryFailure: rec('recordDeliveryFailure'),
    shouldNoticeDelivery: () => true,
    sendToQQ: async () => { calls.push(['sendToQQ']); },
    ...over,
  };
  return { deps, names: () => calls.map((c) => c[0]), calls };
};

const acc = (code = 'X', msg = 'boom') => ({ result: { ok: false, error: { code, message: msg } } });

// 1. 超限：静默换本，返回 overflow
{
  const { deps, names } = makeDeps({ isPromptOverflowError: () => true });
  const h = createDeliveryFailureHandler(deps);
  const r = await h({ opts: {}, social: { exitingSessions: new Set() }, key: 'k', sessionId: 's', accepted: acc() });
  await okA(r.ok === false && r.overflow === true, '超限：overflow=true');
  await okA(names().includes('appendActivity'), '超限：记活动');
  await okA(!names().includes('sendToQQ'), '超限：不往聊天贴');
}

// 2. 模型侧拒收：只节流日志
{
  const { deps, names } = makeDeps({ isModelSideReject: () => true });
  const h = createDeliveryFailureHandler(deps);
  const r = await h({ opts: {}, social: { exitingSessions: new Set() }, key: 'k', sessionId: 's', accepted: acc() });
  await okA(r.ok === false && !r.overflow, '拒收：普通失败');
  await okA(names().includes('logThrottled') && !names().includes('sendToQQ'), '拒收：只节流日志');
}

// 3. 我方窗口 + 应提示：发 QQ
{
  const { deps, names } = makeDeps();
  const h = createDeliveryFailureHandler(deps);
  await h({ opts: {}, social: { exitingSessions: new Set() }, key: 'k', sessionId: 's', accepted: acc() });
  await okA(names().includes('recordDeliveryFailure'), '我方：记台账');
  await okA(names().includes('sendToQQ'), '我方：发提示');
}

// 4. 我方窗口 + 已折叠：只日志
{
  const { deps, names } = makeDeps({ shouldNoticeDelivery: () => false });
  const h = createDeliveryFailureHandler(deps);
  await h({ opts: {}, social: { exitingSessions: new Set() }, key: 'k', sessionId: 's', accepted: acc() });
  await okA(!names().includes('sendToQQ'), '折叠：不发');
  await okA(names().includes('logThrottled'), '折叠：记日志');
}

// 5. 第三方：静默
{
  const { deps, names } = makeDeps({ isOwnPrivateKey: () => false });
  const h = createDeliveryFailureHandler(deps);
  await h({ opts: {}, social: { exitingSessions: new Set() }, key: 'k', sessionId: 's', accepted: acc() });
  await okA(!names().includes('sendToQQ'), '第三方：不发');
  await okA(!names().includes('recordDeliveryFailure'), '第三方：不记台账');
  await okA(names().includes('logThrottled'), '第三方：记静默日志');
}

// 6. silent：完全不动
{
  const { deps, names } = makeDeps();
  const h = createDeliveryFailureHandler(deps);
  const r = await h({ opts: { silent: true }, social: { exitingSessions: new Set() }, key: 'k', sessionId: 's', accepted: acc() });
  await okA(r.ok === false, 'silent：仍返回失败');
  await okA(!names().includes('sendToQQ') && !names().includes('logThrottled') && !names().includes('recordDeliveryFailure'), 'silent：不提示不记账');
}

// 7. farewell：出会话集合
{
  const set = new Set(['s']);
  const { deps } = makeDeps();
  const h = createDeliveryFailureHandler(deps);
  await h({ opts: { farewell: true }, social: { exitingSessions: set }, key: 'k', sessionId: 's', accepted: acc() });
  await okA(!set.has('s'), 'farewell：移出会话集合');
}

// 8. 敏感信息隐藏
{
  const { deps } = makeDeps({ shouldAuditKey: () => true });
  const h = createDeliveryFailureHandler(deps);
  const r = await h({ opts: {}, social: { exitingSessions: new Set() }, key: 'k', sessionId: 's', accepted: acc('E', 'contains secret token') });
  await okA(r.error === '（含敏感信息，已隐藏）', '敏感：隐藏原文');
}

// 9. 非敏感：原样返回
{
  const { deps } = makeDeps({ shouldAuditKey: () => true });
  const h = createDeliveryFailureHandler(deps);
  const r = await h({ opts: {}, social: { exitingSessions: new Set() }, key: 'k', sessionId: 's', accepted: acc('E', 'plain error') });
  await okA(r.error === 'E: plain error', '非敏感：原样');
}

console.log(`✓ ${n} 条断言全部通过`);