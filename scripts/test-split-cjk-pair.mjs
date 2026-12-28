// 「一句话塞两件事」窄条件拆分规则测试（2026-10-28）
// 逐条验证拆与不拆。
//
// 2026-12-11 修正：这里原先**把 bridge.js 的实现抄了一遍**再测（测副本 = 假绿：真代码
// 改了它照样全绿）。函数已搬到 src/text-split.js，现在 import 真身。
import { splitCjkSpacePair } from '../src/text/text-split.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

console.log('\n【该拆的】');
check('"你们聊吃的 我困了" → 2 条',
  JSON.stringify(splitCjkSpacePair('你们聊吃的 我困了')) === JSON.stringify(['你们聊吃的', '我困了']),
  JSON.stringify(splitCjkSpacePair('你们聊吃的 我困了')));
check('"哈哈哈哈 你好好笑啊" → 2 条',
  splitCjkSpacePair('哈哈哈哈 你好好笑啊').length === 2);
check('"你也在啊 我去洗个澡" → 2 条',
  splitCjkSpacePair('你也在啊 我去洗个澡').length === 2);
check('"看到了 我去翻翻。" → 2 条（尾标点算中文边缘）',
  splitCjkSpacePair('看到了 我去翻翻。').length === 2,
  JSON.stringify(splitCjkSpacePair('看到了 我去翻翻。')));
check('两个空格分隔也一样拆',
  splitCjkSpacePair('你们聊吃的  我困了').length === 2);
check('"尾巴又不是刀 — 那你怕什么" → 2 条（破折号）',
  JSON.stringify(splitCjkSpacePair('尾巴又不是刀 — 那你怕什么')) === JSON.stringify(['尾巴又不是刀', '那你怕什么']),
  JSON.stringify(splitCjkSpacePair('尾巴又不是刀 — 那你怕什么')));
check('中文双破折号也能拆',
  splitCjkSpacePair('我不信——你骗我').length === 2,
  JSON.stringify(splitCjkSpacePair('我不信——你骗我')));
check('破折号两侧太短不拆',
  splitCjkSpacePair('啊 — 嗯').length === 1);

console.log('\n【不该拆的】');
check('"我还没吃呢"（无空格）不拆', splitCjkSpacePair('我还没吃呢').length === 1);
check('"我看了下 README.md"（中英文混排）不拆',
  splitCjkSpacePair('我看了下 README.md').length === 1,
  JSON.stringify(splitCjkSpacePair('我看了下 README.md')));
check('"好的 谢谢"（每段 2 字）不拆', splitCjkSpacePair('好的 谢谢').length === 1);
check('"a b c"（三段）不拆', splitCjkSpacePair('a b c').length === 1);
check('"111 222"（数字）不拆', splitCjkSpacePair('111 222').length === 1);
check('含换行的排版不拆', splitCjkSpacePair('第一行\n第二行').length === 1);
check('超 40 字不拆', splitCjkSpacePair('这'.repeat(45) + ' ' + '那'.repeat(45)).length === 1);
check('空串不炸', splitCjkSpacePair('').length === 1);

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
