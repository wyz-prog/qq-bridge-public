/**
 * 验证「读后延迟」首发延迟（人味改造①，2026-10-30）。
 *
 * 两个关注点：
 *  1. resolveReadDelayV2 的配置语义（未配置不延迟、单边配置不炸、上限兜底）
 *  2. sendMessagesV2 的 lead 延迟是否**真的发生在第一条发出之前**，且被夹在 0~15s
 *
 * 测的是 src/bridge.js 里的生产源码（原样抽出跑在 vm 里），不是复制一份镜像。
 * 边界取「下一个顶层函数声明行」——不要做括号配平，模板字符串会提前收尾。
 */
import { readFileSync as _readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join as _join } from 'node:path';
import vm from 'node:vm';
// 【2026-12-19】拆分后 resolveReadDelayV2 / sendMessagesV2 已搬进 src/*.js，
// 只读 bridge.js 会「未找到」→ 改读 readBridgeSource()（bridge.js + 全部 src 模块）。
import { readBridgeSource, cutFunction } from './lib/bridge-source.mjs';

const _here = dirname(fileURLToPath(import.meta.url));
const src = readBridgeSource();

function extractBlock(source, startSig, endSig) {
  const s = source.indexOf(startSig);
  if (s < 0) throw new Error(`未找到 ${startSig}`);
  let e = source.indexOf(endSig, s);
  // 拆分后下一个顶层函数不一定还排在后面：改成「从本行之后最近的顶层函数/导出函数声明行」兜底，
  // 且必须早于下一模块分节线，否则会把别的模块的 export 一起切进来（vm 会 SyntaxError）。
  const lineEnd = source.indexOf('\n', s);
  const nextTop = /^(?:export\s+)?(?:async\s+)?function\s/m;
  const tail = source.slice(lineEnd + 1);
  const m = nextTop.exec(tail);
  const topE = m ? lineEnd + 1 + m.index : -1;
  const sep = source.indexOf('\n// ══ ', s);
  const candidates = [e, topE, sep].filter((v) => v > s);
  if (candidates.length) e = Math.min(...candidates);
  if (e < 0) throw new Error(`未找到边界 ${endSig}`);
  return source.slice(s, e);
}

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log('✓', name, '→', JSON.stringify(actual)); }
  else { fail++; console.log('✗', name, '\n    期望:', JSON.stringify(expected), '\n    实际:', JSON.stringify(actual)); }
}
function assert(name, cond, detail = '') {
  if (cond) { pass++; console.log('✓', name, detail ? `→ ${detail}` : ''); }
  else { fail++; console.log('✗', name, detail ? `→ ${detail}` : ''); }
}

// ── 1. resolveReadDelayV2 语义 ────────────────────────────────
const readDelayBlock = extractBlock(src, 'function resolveReadDelayV2(sendCfg)', 'function computeGapsV2(messages, gapMode, gapMs, gaps, sendCfg)');

const sandbox1 = {
  // 真实 randInt 是闭区间整数随机；这里用可追踪的桩，同时保留夹紧职责在函数内
  randInt: (min, max) => {
    sandbox1.__calls.push([min, max]);
    return min === max ? min : Math.round((min + max) / 2);
  },
  __calls: [],
  console
};
vm.createContext(sandbox1);
vm.runInContext(readDelayBlock, sandbox1);
const resolveReadDelayV2 = sandbox1.resolveReadDelayV2;

check('未配置 → 0（旧行为，不延迟）', resolveReadDelayV2({}), 0);
check('配置为 null/undefined → 0', [resolveReadDelayV2(null), resolveReadDelayV2(undefined)], [0, 0]);
check('配 0/0 → 0', resolveReadDelayV2({ readDelayMinMs: 0, readDelayMaxMs: 0 }), 0);

sandbox1.__calls.length = 0;
const mid = resolveReadDelayV2({ readDelayMinMs: 600, readDelayMaxMs: 3000 });
assert('600~3000 之间取值', mid >= 600 && mid <= 3000, String(mid));
check('传给 randInt 的区间是 [600,3000]', sandbox1.__calls[0], [600, 3000]);

sandbox1.__calls.length = 0;
const onlyMin = resolveReadDelayV2({ readDelayMinMs: 800 });
check('只配 min → 退化为固定 800', onlyMin, 800);
check('只配 min 时区间收成 [800,800]', sandbox1.__calls[0], [800, 800]);

sandbox1.__calls.length = 0;
resolveReadDelayV2({ readDelayMinMs: 3000, readDelayMaxMs: 600 });
check('max < min 时夹到 [3000,3000]，不产生负区间', sandbox1.__calls[0], [3000, 3000]);

sandbox1.__calls.length = 0;
resolveReadDelayV2({ readDelayMinMs: -500, readDelayMaxMs: 500 });
check('负数 min 归零', sandbox1.__calls[0], [0, 500]);

check('字符串数字也能读', resolveReadDelayV2({ readDelayMinMs: '1000', readDelayMaxMs: '1000' }), 1000);

// ── 2. sendMessagesV2 的 lead 延迟顺序 ───────────────────────
// 【2026-12-19】sendMessagesV2 现在嵌在 createSendMessagesV2(deps) 工厂里（src/bridge-send-messages.js），
// 按「下一个顶层函数」切会把工厂的收尾 `return sendMessagesV2; }` 一起切进来 → vm 报 return 在函数外。
// 改用括号配平只切函数体本身。
const sendBlock = cutFunction(src, 'sendMessagesV2', 'function');
if (!sendBlock) throw new Error('未找到 sendMessagesV2');

function makeSandbox() {
  const events = [];
  const sandbox = {
    events,
    sendChain: Promise.resolve(),
    captureSendGuard: () => () => { events.push('guard'); },
    onebotSend: async (kind, id, msg) => { events.push(`send:${msg}`); },
    sleep: (ms) => { events.push(`sleep:${ms}`); return Promise.resolve(); },
    // 2026-11-13：sendMessagesV2 从生产源码原样抽进 vm，后来陆续下沉了复读闸门、
    // 发送幂等闸等闭包依赖；vm 里没有这些名字就会 ReferenceError（曾误报为代码回归）。
    // 本用例只验证 lead 延迟顺序，下面一律注入语义中立的「放行」桩，不改动被测逻辑：
    //   · cfg 空配置 / applyRepeatGuardV2 原样放行 ≡ 闸门关闭分支；
    //   · 幂等闸永不命中，保证两条消息都发出，事件序列才有意义；
    //   · 被冷落闸门不 hold，避免测试被情绪策略干扰。
    // 复读闸门与幂等闸的真实行为由 scripts/test-send-gate-coverage.mjs 覆盖。
    cfg: {},
    applyRepeatGuardV2: ({ messages } = {}) => ({ messages: Array.isArray(messages) ? messages : [], dropped: [] }),
    recentSendLedger: new Map(),
    isDuplicateSend: () => false,
    appendActivity: () => {},
    resolveEmotionConfig: () => ({ outreach: {} }),
    evaluateOutreachGate: () => ({ hold: false, reason: '' }),
    emotionStore: { markOutreachHeld() {}, markOutreachInitiation() {} },
    log: () => {},
    // 2026-11-28 起 sendMessagesV2 会把文本过一遍出站清洗（outgoing-text.mjs），
    // 并先剥离评价标签（consumeAppraisalTag，bridge 内部函数）。本测试只截了
    // sendMessagesV2 这一个函数块，这两个跨块依赖不会自动带进来——给恒等桩，
    // 清洗与标签剥离的真行为分别由 test-outgoing-text / 情绪相关用例覆盖。
    sanitizeOutgoingText: (s) => s,
    consumeAppraisalTag: (_key, text) => text,
    // 2026-12-15：sendMessagesV2 发出后新增 saveSendLedgerSoon() 落发送台账（bridge.js L14764），
    // 是跨块依赖、vm 里没有这个名字 → 曾报 `saveSendLedgerSoon is not defined` 误判成回归。
    // 本用例只验 lead 延迟顺序，给语义中立的 no-op；台账落盘真行为由 test-send-gate-coverage 覆盖。
    saveSendLedgerSoon: () => {},
    // 【2026-12-19】函数已搬进 createSendMessagesV2(deps) 工厂：串行队列改成 getSendChain()/setSendChain()
    // 存取（必须写回外层共享队列），收尾交给 finalizeSend。这里用同一份局部变量模拟外层队列。
    getSendChain: () => sandbox.sendChain,
    setSendChain: (chain) => { sandbox.sendChain = chain; },
    // 【2026-12-19】真 finalizeSend 会等串行队列跑完再回执；桩若不 await，
    // 有 lead 的用例在微任务还没轮到发送时就断言，事件表只有 sleep。
    finalizeSend: async (summary) => { await sandbox.sendChain; return { summary, sent: [], failed: [] }; },
    checkOutreach: () => {},
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(sendBlock, sandbox);
  return sandbox;
}

// 有 lead：先睡，再发第一条
{
  const box = makeSandbox();
  await box.sendMessagesV2('group:1', ['一', '二'], [500], null, null, 1200);
  check('lead=1200 → 先 sleep 再发首条', box.events, ['sleep:1200', 'guard', 'send:一', 'sleep:500', 'guard', 'send:二']);
}

// 无 lead（默认 0）：行为与旧版完全一致
{
  const box = makeSandbox();
  await box.sendMessagesV2('group:1', ['一'], [], null, null);
  check('lead 缺省 → 完全不插入 sleep', box.events, ['guard', 'send:一']);
}

// 负数 / 非法值：不睡
{
  const box = makeSandbox();
  await box.sendMessagesV2('group:1', ['一'], [], null, null, -100);
  check('lead 负数 → 不睡', box.events, ['guard', 'send:一']);
}
{
  const box = makeSandbox();
  await box.sendMessagesV2('group:1', ['一'], [], null, null, 'abc');
  check('lead 非数字 → 不睡', box.events, ['guard', 'send:一']);
}

// 上限夹紧：配置写错（比如 999999）不能把桥接卡死
{
  const box = makeSandbox();
  await box.sendMessagesV2('group:1', ['一'], [], null, null, 999999);
  check('lead 超上限 → 夹到 15000', box.events, ['sleep:15000', 'guard', 'send:一']);
}

// 空消息数组：没东西可发，不该白睡
{
  const box = makeSandbox();
  await box.sendMessagesV2('group:1', [], [], null, null, 2000);
  check('空消息 + lead → 不睡', box.events, []);
}

console.log(`\n=== readdelay: ${pass} pass / ${fail} fail ===`);
process.exit(fail > 0 ? 1 : 0);
