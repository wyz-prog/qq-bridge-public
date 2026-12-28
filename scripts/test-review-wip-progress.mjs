// 回执里 WIP 送审的「进度行」与「结论标签」——2026-12-28 加。
// 起因：跑 review-receipt.mjs 四分钟一字不出（同步等 review-wip.mjs 出结论），看着像挂了。
// 这里只测纯函数（不发真审查、不烧 token）：文案里必须带文件数、秒数、跳过开关；超时要单独成档。
import assert from 'node:assert/strict';
import { wipProgressLine, wipLabel } from './review-wip-auto.mjs';

const line = wipProgressLine(3, 180_000);
assert.match(line, /3 个未提交代码文件/, '进度行要报文件数');
assert.match(line, /最多等 180 秒/, '进度行要报等待秒数（默认 180 秒）');
assert.match(line, /RECEIPT_AUTO_WIP=0/, '进度行要给人一个跳过开关');
assert.ok(line.endsWith('\n'), '进度行自己带换行，调用处直接 write 到 stderr');

// 小数值也要取整，别在回执里打出 0.5 秒这种噪声
assert.match(wipProgressLine(1, 5_000), /最多等 5 秒/);

assert.equal(wipLabel(0), '为绿');
assert.equal(wipLabel(1), '有发现');
assert.equal(wipLabel(2), '排队中');
assert.equal(wipLabel(3), '空跑');
assert.equal(wipLabel(null), '没出结论(超时)', '超时被杀（status=null）不能说成「没审成(null)」');
assert.equal(wipLabel(127), '没审成(127)');

console.log('ok: 回执 WIP 进度行与结论标签 8 条断言全过');
