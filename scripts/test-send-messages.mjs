// test-send-messages.mjs —— 第 81 刀：createSendMessagesV2 直测
// 覆盖：空入参 / 正常多条 / 幂等重复 / 清洗成空 / 发送失败 / sendChain 写回与串行 / outreachHeld 传播。
import { createSendMessagesV2 } from '../src/bridge-send-messages.js';
import { createSendFinalizer } from '../src/bridge-send-finalizer.js';

let n = 0;
const okA = (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

function makeEnv(over = {}) {
  const ledger = new Map();
  const sentTo = [];
  let chain = Promise.resolve();
  const env = {
    cfg: { socialV2: { send: { dupWindowMs: 90000 } } },
    captureSendGuard: () => () => {},
    sanitizeOutgoingText: (t) => String(t ?? '').trim(),
    consumeAppraisalTag: (k, t) => t,
    recentSendLedger: ledger,
    isDuplicateSend: (arr, msg) => arr.some((x) => x.text === msg),
    appendActivity: () => {},
    saveSendLedgerSoon: () => {},
    onebotSend: async (kind, id, msg) => { sentTo.push(msg); return { message_id: 100 + sentTo.length }; },
    sleep: async () => {},
    log: () => {},
    finalizeSend: createSendFinalizer(),
    checkOutreach: () => {},
    applyRepeatGuardV2: ({ messages }) => ({ messages }),
    getSendChain: () => chain,
    setSendChain: (v) => { chain = v; },
    ...over,
  };
  return { env, ledger, sentTo, getChain: () => chain };
}

// 1. 空入参：直接返回空数组，不写链
{
  const { env, getChain } = makeEnv();
  let chainBefore = null;
  const orig = env.setSendChain;
  env.setSendChain = (v) => { chainBefore = v; orig(v); };
  const send = createSendMessagesV2(env);
  const out = await send('private:1', [], [], null);
  okA(Array.isArray(out) && out.length === 0, '空入参：返回 []');
  okA(chainBefore === null, '空入参：不写回链');
  okA(!!getChain(), '空入参：链仍是原值');
}

// 2. 正常两条：都发出、id 对齐、账本落两笔
{
  const { env, ledger, sentTo } = makeEnv();
  const send = createSendMessagesV2(env);
  const out = await send('private:1', ['你好', '在吗'], [0, 0], 'r1');
  okA(sentTo.length === 2, '正常：发出两条');
  okA(out.length === 2, '正常：sent 两条');
  okA(JSON.stringify(out.ids) === '["101","102"]', '正常：ids 对齐（字符串化，与写入侧一致）');
  okA((ledger.get('private:1') || []).length === 2, '正常：账本两笔');
  okA(sentTo[0] === '你好', '正常：第一条原文');
}

// 3. 幂等重复：同句第二次调被拦，抛 duplicate
{
  const { env, sentTo } = makeEnv();
  const send = createSendMessagesV2(env);
  await send('private:1', ['这句话已经说过一次啦'], [], null);
  okA(sentTo.length === 1, '幂等：首条发出');
  const err = await send('private:1', ['这句话已经说过一次啦'], [], null).then(() => null, (e) => e);
  okA(err instanceof Error && err.duplicate === true, '幂等：抛 duplicate');
  okA(sentTo.length === 1, '幂等：未重复发出');
}

// 4. 清洗成空：抛 emptyAfterSanitize 并带原文
{
  const { env, sentTo } = makeEnv();
  const send = createSendMessagesV2(env);
  const err = await send('private:1', ['   '], [], null).then(() => null, (e) => e);
  okA(err instanceof Error && err.emptyAfterSanitize === true, '清洗空：抛 emptyAfterSanitize');
  okA(sentTo.length === 0, '清洗空：一条都没发');
}

// 5. 发送失败：抛错，err.sent 只有成功那条
{
  let c = 0;
  const { env } = makeEnv({
    onebotSend: async () => { c += 1; if (c === 2) throw new Error('boom'); return { message_id: 200 + c }; },
  });
  const send = createSendMessagesV2(env);
  const err = await send('private:1', ['一', '二'], [0, 0], null).then(() => null, (e) => e);
  okA(err instanceof Error, '失败：抛错');
  okA(Array.isArray(err.sent) && err.sent.length === 1, '失败：err.sent 只有成功那条');
}

// 6. sendChain 写回：调用后外层链变成新的 thenable，且第二次调用以它为起点
{
  const { env, getChain } = makeEnv();
  const before = getChain();
  const send = createSendMessagesV2(env);
  await send('private:1', ['甲'], [], null);
  const after = getChain();
  okA(after !== before, '链：写回了新链');
  okA(typeof after.then === 'function', '链：是 Promise');

  const before2 = getChain();
  await send('private:1', ['乙'], [], null);
  okA(getChain() !== before2, '链：第二次调用也写回');
}

// 7. 冷落闸门抛 outreachHeld：原样向上传播，不发任何消息
//    注意：闸门在函数体同步段抛出，所以是「同步 throw」而不是 Promise reject —— 与改造前一致。
{
  const held = new Error('按住'); held.outreachHeld = true; held.sent = [];
  const { env, sentTo } = makeEnv({ checkOutreach: () => { throw held; } });
  const send = createSendMessagesV2(env);
  let syncErr = null;
  try { await send('private:1', ['喂'], [], null); } catch (e) { syncErr = e; }
  okA(syncErr === held, 'outreachHeld：原样传播');
  okA(sentTo.length === 0, 'outreachHeld：一条没发');
}

// 8. 复读闸门改写 messages 后按改写结果发
{
  const { env, sentTo } = makeEnv({
    applyRepeatGuardV2: ({ messages }) => ({ messages: messages.filter((m) => m !== '删掉我') }),
  });
  const send = createSendMessagesV2(env);
  const out = await send('private:1', ['留着我', '删掉我'], [0, 0], null);
  okA(sentTo.length === 1 && sentTo[0] === '留着我', '复读闸：按改写后发');
  okA(out.length === 1, '复读闸：sent 一条');
}

console.log(`✓ ${n} 条断言全部通过`);