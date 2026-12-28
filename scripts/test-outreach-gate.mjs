// test-outreach-gate.mjs —— 第 80 刀：createOutreachGate 直测
// 覆盖：正常放行 / hold 抛 outreachHeld / initiative 记发起 / 闸门自身异常降级放行 / outreachHeld 不被吞。
import { createOutreachGate } from '../src/bridge-outreach-gate.js';

let n = 0;
const okA = async (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

const makeDeps = (over = {}) => {
  const calls = [];
  const rec = (name) => (...a) => { calls.push([name, ...a]); };
  const deps = {
    resolveEmotionConfig: () => ({ outreach: { enabled: true } }),
    evaluateOutreachGate: () => ({ hold: false, reason: 'none', streak: 0, wait: 0 }),
    emotionStore: { markOutreachHeld: rec('markOutreachHeld'), markOutreachInitiation: rec('markOutreachInitiation') },
    log: rec('log'),
    ...over,
  };
  return { deps, names: () => calls.map((c) => c[0]) };
};

const ARGS = { key: 'private:user', messages: [{ text: 'hi' }], replyToMessageId: null, cfg: {} };

// 1. 正常放行：不抛，不记 hold
{
  const { deps, names } = makeDeps();
  const f = createOutreachGate(deps);
  const r = f(ARGS);
  await okA(r === undefined, '正常：返回 undefined');
  await okA(!names().includes('markOutreachHeld'), '正常：不记 hold');
}

// 2. hold：抛 outreachHeld，且 err.sent 为空数组
{
  const { deps, names } = makeDeps({
    evaluateOutreachGate: () => ({ hold: true, reason: 'held', streak: 3, wait: 120000 }),
  });
  const f = createOutreachGate(deps);
  let err = null;
  try { f(ARGS); } catch (e) { err = e; }
  await okA(err instanceof Error && err.outreachHeld === true, 'hold：抛 outreachHeld');
  await okA(Array.isArray(err.sent) && err.sent.length === 0, 'hold：err.sent 为空');
  // 2026-12-27：文案里不许再带「N 次没回音 / N 分钟内不追」这类运行细节——
  // 模型读得到就会当内容复述给用户（现场 12:48 私聊「他 4 次没回音，20 分钟内不能再追」）。
  // 这些数字只该出现在 log 里，模型只需要行为指令。
  await okA(!err.message.includes('次没回音'), 'hold：文案不带「N 次没回音」');
  await okA(!err.message.includes('分钟内不追'), 'hold：文案不带「N 分钟内不追」');
  await okA(err.message.includes('不要把它转述'), 'hold：文案要求不要转述系统提示');
  // 2026-12-23 双发止血：被拦的是紧接着这一条，文案必须明确上一句已发出不算失败、不要重说，
  // 否则模型会把"本条被闸"误读成"上一句也没送达"，下一回合补发第二遍（现场 session-5387fcbb）。
  await okA(err.message.includes('紧接着要发的这一条'), 'hold：文案指明被拦的是紧接着这一条');
  await okA(err.message.includes('不算失败'), 'hold：文案明确上一句不算失败');
  await okA(err.message.includes('重说一遍'), 'hold：文案要求不要重说');
  await okA(names().includes('markOutreachHeld'), 'hold：记 hold');
}

// 3. initiative：记主动发起且不抛
{
  const { deps, names } = makeDeps({
    evaluateOutreachGate: () => ({ hold: false, reason: 'initiative', streak: 0, wait: 0 }),
  });
  const f = createOutreachGate(deps);
  f(ARGS);
  await okA(names().includes('markOutreachInitiation'), 'initiative：记发起');
}

// 4. 闸门自身异常：降级放行，不抛
{
  const { deps, names } = makeDeps({
    evaluateOutreachGate: () => { throw new Error('gate boom'); },
  });
  const f = createOutreachGate(deps);
  let threw = false;
  try { f(ARGS); } catch { threw = true; }
  await okA(!threw, '闸门异常：不抛（降级放行）');
  await okA(names().some((x) => x === 'log'), '闸门异常：写日志');
}

// 5. outreachHeld 不被降级吞掉（重抛）
{
  const held = new Error('held'); held.outreachHeld = true;
  const { deps } = makeDeps({ evaluateOutreachGate: () => { throw held; } });
  const f = createOutreachGate(deps);
  let caught = null;
  try { f(ARGS); } catch (e) { caught = e; }
  await okA(caught === held, 'outreachHeld：原样重抛');
}

// 6. 无 markOutreachInitiation 调用（非 initiative）
{
  const { deps, names } = makeDeps();
  const f = createOutreachGate(deps);
  f(ARGS);
  await okA(!names().includes('markOutreachInitiation'), '非 initiative：不记发起');
}

console.log(`✓ ${n} 条断言全部通过`);