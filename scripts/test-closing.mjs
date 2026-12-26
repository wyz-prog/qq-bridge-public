// 对话收尾识别测试（2026-10-27；2026-11-04 加弱应答分级）—— node scripts/test-closing.mjs
import assert from 'node:assert/strict';
import { detectClosing, buildClosingNudge, closingCatalog } from '../src/closing-lib.js';

const res = (o) => ({ explicit: false, soft: false, weak: false, word: '', ...o });

// 明确收尾
assert.deepEqual(detectClosing('晚安'), res({ explicit: true, word: '晚安' }));
assert.equal(detectClosing('拜拜，明天见').explicit, true);
assert.equal(detectClosing('先下了，去忙了').explicit, true);
assert.equal(detectClosing('我先走了').explicit, true);
assert.equal(detectClosing('不聊了').explicit, true);
console.log('ok 1 明确收尾（晚安/拜拜/去忙级）');

// 软应答
assert.equal(detectClosing('嗯嗯').soft, true);
assert.equal(detectClosing('好的').soft, true);
assert.equal(detectClosing('哈哈哈').soft, true);
assert.equal(detectClosing('哈哈哈哈哈哈').soft, true);
assert.equal(detectClosing('好的谢谢').soft, true);
assert.equal(detectClosing('6').soft, true);
assert.equal(detectClosing('多谢啦！').soft, true, '带感叹号的谢仍算软应答');
// 纯表情（剥 CQ 码后为空）
assert.equal(detectClosing('[CQ:face,id=178]').soft, true);
console.log('ok 2 软应答与纯表情');

// 弱应答分级（2026-11-04 老大：「私聊收尾太快，像赶着下班」——单字应答不当收尾）
assert.equal(detectClosing('哦').weak, true, '单字「哦」是弱应答');
assert.equal(detectClosing('哦哦').weak, true);
assert.equal(detectClosing('嗯').weak, true);
assert.equal(detectClosing('嗯嗯').weak, true);
assert.equal(detectClosing('好').weak, true);
assert.equal(detectClosing('6').weak, true);
assert.equal(detectClosing('[CQ:face,id=178]').weak, true, '纯表情也是弱应答');
assert.equal(detectClosing('哈哈哈').weak, true);
assert.equal(detectClosing('好的').weak, false, '「好的」是任务确认，不算弱应答');
assert.equal(detectClosing('收到').weak, false);
assert.equal(detectClosing('辛苦了').weak, false);
console.log('ok 3 弱应答分级（哦/嗯嗯/6 ≠ 收尾信号）');

// 非收尾：问号/疑问语气/新话头
assert.equal(detectClosing('晚安？').explicit, false, '带问号的晚安是在问她事');
assert.equal(detectClosing('你睡了吗').explicit, false);
assert.equal(detectClosing('那怎么办呢').soft, false);
assert.equal(detectClosing('好的，明天我去找你玩').soft, false, '软词开头但接了新话头');
assert.equal(detectClosing('忙着呢').explicit, false);
assert.equal(detectClosing('今天天气真不错').soft, false);
assert.equal(detectClosing('好耶！').soft, false, '带情绪的应答不算收尾');
assert.equal(detectClosing('去忙了别等我，你先睡').explicit, false, '收尾词不在句尾且带后续话头');
console.log('ok 4 非收尾不误报');

// 提示文本
assert.match(buildClosingNudge({ explicit: true }), /别在"晚安"后面再开话头/);
const explicitNudge = buildClosingNudge({ explicit: true });
assert.match(explicitNudge, /结束这一轮/);
assert.doesNotMatch(explicitNudge, /qq_mark_read|qq_set_wake_config|mcp__snowluma__/);
assert.match(buildClosingNudge({ soft: true }), /话头落了/);
assert.match(buildClosingNudge({ soft: true, weak: true }), /不是收尾/, '弱应答走「别当收尾」口径');
assert.match(buildClosingNudge({ soft: true, weak: true }), /赶着下班/);
assert.equal(buildClosingNudge({}), '');
assert.equal(buildClosingNudge({ explicit: false, soft: false }), '');
console.log('ok 5 提示文本按需生成');

const cat = closingCatalog();
assert.ok(cat.explicit >= 30 && cat.soft >= 25);
console.log('ok 6 词表规模（明确 ' + cat.explicit + ' / 软 ' + cat.soft + '）');

console.log('全部通过（6 组）。');
