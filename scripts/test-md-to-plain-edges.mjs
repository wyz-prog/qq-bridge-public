#!/usr/bin/env node
/**
 * test-md-to-plain-edges.mjs — 代理对与 Markdown 标记的边角（2026-12-11 补）。
 *
 * `md-to-plain.js` 的常规路径早有 `test-md-to-plain.mjs` 覆盖，行覆盖 76%。剩下没走到的
 * 恰好全是"保护性分支"：切在 emoji 中间怎么办、max=1 会不会死循环、落单的低代理怎么处理。
 *
 * 这些分支平时一行都不执行，一旦写错，症状是"QQ 里偶尔出现一个 "，或者更糟——
 * splitForQQ 在 max=1 且开头是 emoji 时零进度死循环，把整个进程卡住。所以必须钉住。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mdToPlain, stripMarkdownMarkers, splitForQQ, truncateText, truncateTextTail } from '../src/md-to-plain.js';

const EMOJI = '😀'; // 一个码点、两个码元

test('stripMarkdownMarkers：没有标记就原样返回', () => {
  assert.equal(stripMarkdownMarkers('纯文本，别动我'), '纯文本，别动我');
});

test('stripMarkdownMarkers：行内代码/标题/粗体/斜体/lone **', () => {
  assert.equal(stripMarkdownMarkers('用 `code` 就行'), '用 code 就行');
  assert.equal(stripMarkdownMarkers('## 最上头\n正文'), '最上头\n正文');
  assert.equal(stripMarkdownMarkers('**重点**在这'), '重点在这');
  assert.equal(stripMarkdownMarkers('这 *是* 斜体'), '这 是 斜体');
  assert.equal(stripMarkdownMarkers('落单的 ** 标记'), '落单的  标记');
  assert.equal(stripMarkdownMarkers('2 * 3 是乘法'), '2 * 3 是乘法', '乘法式不该被当斜体吃掉');
});

test('truncateText：不切开代理对；limit=1 且开头是 emoji 时保留完整码点', () => {
  assert.equal(truncateText(`${EMOJI}abc`, 1), EMOJI, 'limit=1 不能只留半个 emoji');
  assert.equal(truncateText(`${EMOJI}abc`, 3), `${EMOJI}a`, '切点落在高代理上要前移');
  assert.equal(truncateText('abcdef', 0), '');
  assert.equal(truncateText('abcdef', NaN), '', '非有限数返回空串（与 slice(0,NaN) 一致）');
  assert.equal(truncateText('abc', 10), 'abc');
});

test('truncateTextTail：切在低代理上时整对留下，孤儿低代理丢掉', () => {
  const s = `x${EMOJI}y`;
  // 从尾部取 2 个码元会切在 emoji 的低代理上 → 应把整对留下（3 码元）
  assert.equal(truncateTextTail(s, 2), `${EMOJI}y`);
  // 畸形输入：'x' + 孤立低代理 + 'abc'，从尾部取 4 会切到那个低代理 → 丢掉它
  assert.equal(truncateTextTail('x\udc80abc', 4), 'abc');
  assert.equal(truncateTextTail('abcdef', 0), '');
  assert.equal(truncateTextTail('abc', 10), 'abc');
});

test('splitForQQ：max=1 且开头是 emoji 时不零进度死循环', () => {
  const parts = splitForQQ(`${EMOJI}${EMOJI}`, 1);
  assert.deepEqual(parts, [EMOJI, EMOJI], '每个 emoji 必须完整，且循环能推进');
});

test('splitForQQ：优先在换行处切，换行留给前一段', () => {
  const parts = splitForQQ('aaa\nbbb\nccc', 5);
  assert.ok(parts.every((p) => p.length <= 6));
  assert.equal(parts.join(''), 'aaa\nbbb\nccc', '拼回去要一字不差');
});

// ── 2026-12-14 变异补钉：stable 口径下 6/12 剩下的四个边界 ─────────────────
// 这批不是"为了覆盖代码"，是四个极端输入才显现的偏差：表格分隔行判定、U+10FFFF 这种
// 「代理对边界值」、以及长度正好等于上限时该不该动。

test('mdToPlain：单独一行的 --- 不是表格分隔行，必须留下', () => {
  // 三处 `||` 短路只有在「纯分隔字符、且不含 |」的行上才分得出真假。
  // 当前语义：表格分隔行必须含 | 或对齐冒号；单个 --- 是水平线，保留。
  assert.ok(mdToPlain('aaa\n---\nbbb').includes('---'), '水平线不能被当表格分隔行删掉');
  assert.ok(!mdToPlain('|a|b|\n|---|---|\n|1|2|').includes('---'), '真表格分隔行必须删');
});

test('splitForQQ：开头是 U+10FFFF（两个代理边界值）时仍不切半', () => {
  const cp = String.fromCodePoint(0x10ffff); // 高代理 0xDBFF + 低代理 0xDFFF，正压 `<=` 的两个边界
  const parts = splitForQQ(`${cp}${cp}`, 1);
  assert.deepEqual(parts, [cp, cp], '边界码点必须整对切出');
});

test('truncateText：长度正好等于上限、末位是孤立高代理时，前移一个码元', () => {
  // `<=` 改 `<` 后：'ab\uD800' 长度 3 / limit 3 也会进截断分支，再因末位是高代理前移 → 变 'ab'
  assert.equal(truncateText('ab\ud800', 3), 'ab\ud800', 'length === limit 没超限就不该动它');
});

test('truncateTextTail：前一位是 U+D800（而非 D83D）时也要整对留下', () => {
  const cp = String.fromCodePoint(0x10000); // 高代理正好 0xD800，`>=` 改 `>` 才暴露出来
  assert.equal(truncateTextTail(`x${cp}y`, 2), `${cp}y`);
});