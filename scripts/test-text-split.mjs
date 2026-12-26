// 文本切段的单元测试（2026-12-11 抽出 src/text-split.js 后新建）
//
// 以前这块没有"测真身"的测试，只有两个替代品：
//   · scripts/test-voice.mjs 从 bridge.js 里 text-slice 出 splitLongSegment 再 eval；
//   · scripts/test-split-cjk-pair.mjs 把实现**抄了一遍**再测抄件（测副本 = 假绿）。
// 现在三个函数都在 src/text-split.js，直接 import。
//
// 拿这四条判据：URL 不丢、占位符不碎、代理对不劈、CJK 空格规则不误伤。
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLongSegment, splitByCjkSpaces, splitCjkSpacePair, isCjkChar, isCjkEdgeChar } from '../src/text/text-split.js';

const URL1 = 'https://example.com/very/long/path?q=1&x=2';

test('splitLongSegment：短文本原样一条', () => {
  assert.deepEqual(splitLongSegment('你好', 500), ['你好']);
  assert.deepEqual(splitLongSegment('', 500), []);
  assert.deepEqual(splitLongSegment(null, 500), []);
  assert.deepEqual(splitLongSegment('  前后空白  ', 500), ['前后空白']);
});

test('splitLongSegment：max 非法时退回 500', () => {
  const long = '啊'.repeat(4999);
  const parts = splitLongSegment(long, NaN);
  assert.ok(parts.every((p) => p.length <= 500), `最长 ${Math.max(...parts.map((p) => p.length))}`);
  assert.equal(parts.join(''), long);
});

test('splitLongSegment：拼接后与原文等长（不丢字符）', () => {
  const src = `${'句子一，'.repeat(80)}${URL1}${'尾巴'.repeat(30)}`;
  const parts = splitLongSegment(src, 120);
  assert.equal(parts.join(''), src.trim());
});

test('splitLongSegment：1~520 所有长度下 URL 完整、无 NUL 泄漏', () => {
  const max = 500;
  const bad = [];
  for (let n = 1; n <= max + 20; n++) {
    const joined = splitLongSegment('啊'.repeat(n) + URL1, max).join('');
    if (!joined.includes(URL1) || joined.includes('\u0000') || joined.includes('URL0')) bad.push(n);
  }
  assert.deepEqual(bad, [], `损坏长度：${bad.slice(0, 5).join(',')}`);
});

test('splitLongSegment：两个 URL 都保留，且每段长度不超 max 太多', () => {
  const text = '啊'.repeat(600) + URL1 + '中间' + URL1;
  const parts = splitLongSegment(text, 500);
  assert.equal(parts.join('').split(URL1).length - 1, 2);
  assert.ok(Math.max(...parts.map((p) => p.length)) <= 540, '占位符不可切带来的让步应在 40 字内');
});

test('splitLongSegment：不在代理对中间下刀（emoji 不被劈成半个）', () => {
  const emoji = '😀'; // 代理对
  const text = '啊'.repeat(499) + emoji + '啊'.repeat(20);
  for (const part of splitLongSegment(text, 500)) {
    const codes = [...part].map((c) => c.codePointAt(0));
    assert.ok(!codes.some((c) => c >= 0xd800 && c <= 0xdbff), '出现了孤立高位代理');
    assert.ok(!codes.some((c) => c >= 0xdc00 && c <= 0xdfff), '出现了孤立低位代理');
  }
});

test('splitByCjkSpaces：空格两侧有汉字就分条，纯英文空格不分', () => {
  assert.deepEqual(splitByCjkSpaces('你好 世界'), ['你好', '世界']);
  assert.deepEqual(splitByCjkSpaces('hello world'), ['hello world']);
  assert.deepEqual(splitByCjkSpaces('   '), []);
});

test('splitCjkSpacePair：该拆的', () => {
  assert.deepEqual(splitCjkSpacePair('你们聊吃的 我困了'), ['你们聊吃的', '我困了']);
  assert.equal(splitCjkSpacePair('哈哈哈哈 你好好笑啊').length, 2);
  assert.deepEqual(splitCjkSpacePair('我不信——你骗我'), ['我不信', '你骗我']);
  assert.deepEqual(splitCjkSpacePair('尾巴又不是刀 — 那你怕什么'), ['尾巴又不是刀', '那你怕什么']);
});

test('splitCjkSpacePair：不该拆的（误伤面）', () => {
  assert.deepEqual(splitCjkSpacePair('啊 — 嗯'), ['啊 — 嗯']);            // 两段不足 3 字
  assert.deepEqual(splitCjkSpacePair('我还没吃呢'), ['我还没吃呢']);       // 无分隔
  assert.deepEqual(splitCjkSpacePair('我看了下 README.md'), ['我看了下 README.md']); // 中英混排
  assert.deepEqual(splitCjkSpacePair('好的 谢谢'), ['好的 谢谢']);
  assert.deepEqual(splitCjkSpacePair('a b c'), ['a b c']);               // 三段
  assert.deepEqual(splitCjkSpacePair('111 222'), ['111 222']);
  assert.deepEqual(splitCjkSpacePair('第一行\n第二行'), ['第一行\n第二行']); // 排版不乱拆
  assert.deepEqual(splitCjkSpacePair(''), ['']);
});

test('字符判定：汉字与中文标点分开认', () => {
  assert.equal(isCjkChar('好'), true);
  assert.equal(isCjkChar('，'), false);   // isCjkChar 只认汉字
  assert.equal(isCjkChar('a'), false);
  assert.equal(isCjkEdgeChar('，'), true); // isCjkEdgeChar 更宽
  assert.equal(isCjkEdgeChar('A'), false);  // 半角 ASCII 不在 0xff01 起全角区间
  assert.equal(isCjkEdgeChar(''), false);
});