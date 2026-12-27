#!/usr/bin/env node
// 三个"小而常被调用"的纯函数模块的行为断言：pure-helpers / quote-meta / token-ledger-util。
//
// 为什么值得单独写：这三片都在业务最热路径上（每条拼历史行都要判归属、每条引用都要写时间、
// 每张走势图都要选桶宽），但它们体量小、又"看起来不会错"，所以一直没进测试。
// 这里的断言都对着真实会踩的坑，不是为覆盖率凑数：
//   · 归属判定漏认"小吉"→ 自己的话被当成别人说的，模型据此答错
//   · 相对时间对未来时间没夹住 → 出现"−3 分钟前"
//   · 引用时间算"昨天"时跨月 → 会显示成"01-31 21:13"而不是"昨天21:13"
//   · 桶宽选错 → 走势图"近 7 天"变成 200 个点或者只有 1 个点

import { isMineMessage, relativeAgeText } from '../src/pure-helpers.js';
import { formatQuoteWhen } from '../src/quote-meta.js';
import { sampleKeyOf, pickBucketMs, BUCKET_LADDER_MS } from '../src/token/token-ledger-util.js';

let pass = 0;
let fail = 0;
function eq(name, got, want) {
  if (got === want) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`);
  }
}

// ---------------------------------------------------------------- 归属判定
eq('isSelf 直接认', isMineMessage({ isSelf: true, sender: '别人' }), true);
eq('sender 是「我」认', isMineMessage({ sender: '我' }), true);
eq('sender 是「小吉」认（漏这条就是这批测试的意义）', isMineMessage({ sender: '小吉' }), true);
eq('别人不认', isMineMessage({ sender: '张某' }), false);
eq('isSelf=false 但 sender 是我 → 仍认', isMineMessage({ isSelf: false, sender: '我' }), true);
eq('空对象不认', isMineMessage({}), false);
eq('null 不崩', isMineMessage(null), false);
eq('sender 是数字也不崩', isMineMessage({ sender: 1 }), false);

// ---------------------------------------------------------------- 相对时间
// 一律用**本地时区**的构造器（new Date(y, m, d, h, min)），不用带 +08:00 的 ISO 字符串：
// 后者在 CI（UTC）下会被换算成别的钟点，formatQuoteWhen 断言「今天01:05」必红。
// 2026-12-12 就是这么红的：本机绿、CI 红，根因是测试自己假定了 +08:00。
const NOW = new Date(2026, 11, 12, 12, 0, 0).getTime();
eq('0 → 时间不详', relativeAgeText(0, NOW), '时间不详');
eq('负数 → 时间不详', relativeAgeText(-5, NOW), '时间不详');
eq('NaN → 时间不详', relativeAgeText('abc', NOW), '时间不详');
eq('未来时间夹到「刚刚」', relativeAgeText(NOW + 3600_000, NOW), '刚刚');
eq('30 秒 → 刚刚', relativeAgeText(NOW - 30_000, NOW), '刚刚');
eq('1 分钟 → 1 分钟前', relativeAgeText(NOW - 60_000, NOW), '1 分钟前');
eq('59 分钟仍是分钟', relativeAgeText(NOW - 59 * 60_000, NOW), '59 分钟前');
eq('60 分钟进位到小时', relativeAgeText(NOW - 60 * 60_000, NOW), '1 小时前');
eq('47 小时仍是小时', relativeAgeText(NOW - 47 * 60 * 60_000, NOW), '47 小时前');
eq('48 小时进位到天', relativeAgeText(NOW - 48 * 60 * 60_000, NOW), '2 天前');

// ---------------------------------------------------------------- 引用时间
eq('引用时间 0 → 空串（不显示）', formatQuoteWhen(0, NOW), '');
eq('引用时间 NaN → 空串', formatQuoteWhen(undefined, NOW), '');
eq('今天', formatQuoteWhen(new Date(2026, 11, 12, 1, 5, 0).getTime(), NOW), '今天01:05');
eq('昨天', formatQuoteWhen(new Date(2026, 11, 11, 23, 40, 0).getTime(), NOW), '昨天23:40');
eq('前天 → 月-日 时:分', formatQuoteWhen(new Date(2026, 11, 10, 21, 13, 0).getTime(), NOW), '12-10 21:13');
// 跨月：3 月 1 日看 2 月 28 日，必须还是「昨天」，不能算成 02-28
eq(
  '跨月的「昨天」',
  formatQuoteWhen(new Date(2026, 1, 28, 21, 13, 0).getTime(), new Date(2026, 2, 1, 9, 0, 0).getTime()),
  '昨天21:13',
);
// 跨年：1 月 1 日看去年 12 月 31 日
eq(
  '跨年的「昨天」',
  formatQuoteWhen(new Date(2025, 11, 31, 22, 0, 0).getTime(), new Date(2026, 0, 1, 8, 0, 0).getTime()),
  '昨天22:00',
);
eq('个位月日补零', formatQuoteWhen(new Date(2026, 2, 5, 7, 8, 0).getTime(), NOW), '03-05 07:08');

// ---------------------------------------------------------------- 账本工具
eq('采样键拼法固定', sampleKeyOf('s1', 3, 'answer', 0), 's1|3|answer|0');
eq('重试不同则键不同', sampleKeyOf('s1', 3, 'answer', 0) === sampleKeyOf('s1', 3, 'answer', 1), false);
eq('桶宽阶梯单调递增', BUCKET_LADDER_MS.every((v, i) => i === 0 || v > BUCKET_LADDER_MS[i - 1]), true);
eq('1 小时窗口 / 24 桶 → 5 分钟桶', pickBucketMs(60 * 60 * 1000, 24), 5 * 60 * 1000);
eq('7 天窗口 / 24 桶 → 12 小时桶（6 小时装不下：168/6=28 > 24）', pickBucketMs(7 * 24 * 60 * 60 * 1000, 24), 12 * 60 * 60 * 1000);
eq('窗口为 0 → 最细桶（0/x=0 ≤ 桶数）', pickBucketMs(0, 24), BUCKET_LADDER_MS[0]);
eq('桶数给 0 → 回退到最粗桶，不许返回 undefined', pickBucketMs(60 * 60 * 1000, 0), BUCKET_LADDER_MS.at(-1));
eq('超大窗口 → 最粗桶', pickBucketMs(365 * 24 * 60 * 60 * 1000, 24), BUCKET_LADDER_MS.at(-1));

console.log(`\n${fail ? '✗' : '✓'} ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);