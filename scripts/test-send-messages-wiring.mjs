// test-send-messages-wiring.mjs —— 第 81 刀的「接线不变量」测试。
// 为什么需要它：/api/socialV2/send-message 与 /api/send/private 都被模式闸挡在 403（实例跑在 chat 模式），
// 运行态探针到不了 sendMessagesV2 的函数体。这里用源码不变量把「搬空之后接线没断」钉住：
//   1) bridge.js 里必须还是「函数声明 + 延迟装配」，否则更早行的路由装配会落进 TDZ；
//   2) 工厂依赖必须一个不少（少一个就是运行时 undefined）；
//   3) 函数体不能留在 bridge.js 里（留了说明替换没成功，行数统计会骗人）。
import fs from 'node:fs';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const bridge = bridgeSource();
const mod = fs.readFileSync(`${ROOT}/src/bridge-send-messages.js`, 'utf8');

let n = 0;
const okA = (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

// 1. 声明形态：必须是函数声明（可提升），不能是 const
okA(/^\s*function sendMessagesV2\(key, messages, delays, replyToMessageId, atUserId = null, leadDelayMs = 0\) \{/m.test(bridge),
  'bridge.js 里 sendMessagesV2 仍是函数声明');
okA(/let sendMessagesV2Impl = null;/.test(bridge), 'bridge.js 有延迟装配的持有变量');
okA(/sendMessagesV2Impl = createSendMessagesV2\(\{/.test(bridge), 'bridge.js 首次调用才装配工厂');

// 2. 工厂依赖一个不少
const need = [
  'cfg', 'captureSendGuard', 'sanitizeOutgoingText', 'consumeAppraisalTag', 'recentSendLedger',
  'isDuplicateSend', 'appendActivity', 'saveSendLedgerSoon', 'onebotSend', 'sleep', 'log',
  'finalizeSend', 'checkOutreach', 'applyRepeatGuardV2', 'getSendChain', 'setSendChain',
];
const wiring = bridge.slice(bridge.indexOf('sendMessagesV2Impl = createSendMessagesV2({'), bridge.indexOf('return sendMessagesV2Impl('));
for (const k of need) okA(wiring.includes(k), '工厂依赖已接线：' + k);

// 3. sendChain 必须走 get/set 写回外层（共享串行队列）
okA(/getSendChain: \(\) => sendChain/.test(wiring), 'sendChain 用 getter 读外层');
okA(/setSendChain: \(v\) => \{ sendChain = v; \}/.test(wiring), 'sendChain 用 setter 写回外层');

// 4. 函数体已经不在 bridge.js 里
okA(!bridge.includes('return finalizeSend('), 'bridge.js 不再残留收尾调用');
okA(!bridge.includes('const emptyDroppedTexts = [];'), 'bridge.js 不再残留函数体局部状态');
okA(/return finalizeSend\(/.test(mod), '函数体确实落在模块里');

// 5. 模块导出与返回
okA(/export function createSendMessagesV2\(deps\)/.test(mod), '模块导出 createSendMessagesV2');
okA(/\n\s*return sendMessagesV2;\n\}/.test(mod), '工厂返回 sendMessagesV2');

// 6. 收尾器的两个计数必须是活取值（第 81 刀回归：数字快照在异步链下永远是 0）
okA(/counters: \{ get dupDropped\(\) \{ return dupDropped; \}, get emptyDropped\(\) \{ return emptyDropped; \} \}/.test(mod),
  '两个计数按 getter 活取值传入收尾器');
okA(!/dupDropped, emptyDropped,/.test(mod), '没有退回「按值快照」写法');

console.log(`✓ ${n} 条接线不变量全部通过`);