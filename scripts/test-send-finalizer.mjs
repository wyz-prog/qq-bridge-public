// test-send-finalizer.mjs —— 第 79 刀：createSendFinalizer 直测
// 覆盖：成功 / 部分失败 / 幂等全丢 / 清洗成空 / droppedRepeats 挂载 / defineProperty 不加可枚举键 /
//       **计数必须活取值**（第 81 刀回归：链异步跑完才有数，传数字快照永远是 0）。
import { createSendFinalizer } from '../src/bridge-send-finalizer.js';

let n = 0;
const okA = (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

const f = createSendFinalizer();
const C = (d = 0, e = 0) => ({ dupDropped: d, emptyDropped: e });
const base = () => ({
  sendChain: Promise.resolve(),
  sent: [],
  sentIds: [],
  failed: [],
  counters: C(),
  dupDroppedTexts: [],
  emptyDroppedTexts: [],
  messages: [{ text: 'a' }],
});

// 1. 成功：返回数组，ids 挂上且不可枚举
{
  const args = base();
  args.sent = [{ text: 'a' }];
  args.sentIds = ['m1'];
  const out = await f(args);
  okA(Array.isArray(out) && out.length === 1, '成功：返回数组');
  okA(JSON.stringify(out.ids) === '["m1"]', '成功：挂上 ids');
  okA(!Object.keys(out).includes('ids'), '成功：ids 不可枚举');
}

// 2. 部分失败：抛错且 err.sent 有已发出的
{
  const args = base();
  args.sent = [{ text: 'a' }];
  args.sentIds = ['m1'];
  args.failed = [{ message: 'timeout' }];
  const err = await f(args).then(() => null, (e) => e);
  okA(err instanceof Error && err.message.includes('1/1'), '部分失败：抛错并带比例');
  okA(Array.isArray(err.sent) && err.sent.length === 1, '部分失败：err.sent 是已发出的');
  okA(JSON.stringify(err.sent.ids) === '["m1"]', '部分失败：err.sent 也挂了 ids');
}

// 3. 幂等全丢：duplicate 标记
{
  const args = base();
  args.counters = C(1, 0);
  const err = await f(args).then(() => null, (e) => e);
  okA(err instanceof Error && err.duplicate === true, '幂等丢：err.duplicate=true');
  okA(err.message.includes('复读机'), '幂等丢：提示换一句');
}

// 4. 清洗成空：emptyAfterSanitize 标记且带原文
{
  const args = base();
  args.counters = C(0, 1);
  args.emptyDroppedTexts = ['（微笑）'];
  const err = await f(args).then(() => null, (e) => e);
  okA(err instanceof Error && err.emptyAfterSanitize === true, '清洗空：err.emptyAfterSanitize=true');
  okA(err.message.includes('（微笑）'), '清洗空：带原文');
}

// 5. droppedRepeats 挂上且不可枚举
{
  const args = base();
  args.sent = [{ text: 'a' }];
  args.dupDroppedTexts = ['重复'];
  const out = await f(args);
  okA(JSON.stringify(out.droppedRepeats) === '["重复"]', 'droppedRepeats：挂上');
  okA(!Object.keys(out).includes('droppedRepeats'), 'droppedRepeats：不可枚举');
}

// 6. 没有重复文本时不挂 droppedRepeats（独立数组，避免前面用例属性串过来）
{
  const args = base();
  args.sent = [{ text: 'b' }];
  const out = await f(args);
  okA(out.droppedRepeats === undefined, '无重复：不挂 droppedRepeats');
}

// 7. 失败优先于幂等
{
  const args = base();
  args.failed = [{ message: 'x' }];
  args.counters = C(2, 0);
  const err = await f(args).then(() => null, (e) => e);
  okA(err instanceof Error && err.duplicate === undefined, '失败优先：不当成幂等丢');
}

// 8. 冻结数组：attachIds 不抛，仍返回数组
{
  const args = base();
  args.sent = Object.freeze([{ text: 'a' }]);
  const out = await f(args);
  okA(Array.isArray(out) && out.length === 1, '冻结数组：不抛且返回原数组');
}

// 9. 回归：计数在链跑完之后才产生，收尾必须读到新值（不是调用时的 0）
{
  let dup = 0;
  const live = { get dupDropped() { return dup; }, get emptyDropped() { return 0; } };
  const args = base();
  args.counters = live;
  args.sendChain = new Promise((r) => setTimeout(r, 5)).then(() => { dup = 1; });
  const err = await f(args).then(() => null, (e) => e);
  okA(err instanceof Error && err.duplicate === true, '回归：链里才累加的 dup 能被读到并抛 duplicate');

  let empty2 = 0;
  const live2 = { get dupDropped() { return 0; }, get emptyDropped() { return empty2; } };
  const args2 = base();
  args2.counters = live2;
  args2.sendChain = new Promise((r) => setTimeout(r, 5)).then(() => { empty2 = 1; });
  args2.emptyDroppedTexts = ['（眨眼）'];
  const err2 = await f(args2).then(() => null, (e) => e);
  okA(err2 instanceof Error && err2.emptyAfterSanitize === true, '回归：链里才累加的 empty 能被读到并抛 emptyAfterSanitize');
}

// 10. counters 缺失时按 0 处理，不炸
{
  const args = base();
  args.counters = undefined;
  args.sent = [{ text: 'a' }];
  const out = await f(args);
  okA(Array.isArray(out) && out.length === 1, 'counters 缺失：按 0 处理不抛');
}

console.log(`✓ ${n} 条断言全部通过`);