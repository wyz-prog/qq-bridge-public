// 补投回执去重纯函数测试（2026-12-10）
// isStaleWakeAfterReceipt：回执后无新对方未读 → 旧唤醒丢弃（不重放）；有新未读 → 放行。
import { isStaleWakeAfterReceipt } from '../src/repeat-guard.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

// 1. 无回执 → 不误杀（放行）
check('无回执返回 false（不误杀）',
  isStaleWakeAfterReceipt({ receipt: null, unread: [{ seq: 105, isSelf: false }] }) === false);

// 2. 回执 seq=100，无未读 → 陈旧丢弃
check('回执后无未读 → 陈旧丢弃',
  isStaleWakeAfterReceipt({ receipt: { seq: 100 }, unread: [] }) === true);

// 3. 回执 seq=100，有 seq=105 的对方新未读 → 放行
check('有新对方未读 → 放行（false）',
  isStaleWakeAfterReceipt({ receipt: { seq: 100 }, unread: [{ seq: 105, isSelf: false }] }) === false);

// 4. 只有自己的消息 seq=105 → 不算新未读，陈旧丢弃
check('自己的消息不算新未读 → 丢弃',
  isStaleWakeAfterReceipt({ receipt: { seq: 100 }, unread: [{ seq: 105, isSelf: true }] }) === true);

// 5. 未读都是旧的（seq=90 < 100）→ 陈旧丢弃
check('旧未读不构成新输入 → 丢弃',
  isStaleWakeAfterReceipt({ receipt: { seq: 100 }, unread: [{ seq: 90, isSelf: false }] }) === true);

// 6. 回执缺 seq / 非数字 → 不误杀
check('回执无 seq → 不误杀',
  isStaleWakeAfterReceipt({ receipt: {}, unread: [{ seq: 105 }] }) === false);
check('回执 seq 非数字 → 不误杀',
  isStaleWakeAfterReceipt({ receipt: { seq: 'x' }, unread: [{ seq: 105 }] }) === false);

// 7. 回执 seq=100，多条未读里混一条新的 → 放行
check('混合未读含一条新的 → 放行',
  isStaleWakeAfterReceipt({ receipt: { seq: 100 }, unread: [
    { seq: 90, isSelf: false }, { seq: 101, isSelf: true }, { seq: 120, isSelf: false },
  ] }) === false);

console.log(`\n${fail === 0 ? '全部通过' : `${fail} 项失败`}`);
process.exit(fail === 0 ? 0 : 1);
