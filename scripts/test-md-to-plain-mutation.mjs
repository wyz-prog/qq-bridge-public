#!/usr/bin/env node
/**
 * md-to-plain 的针对性补测（2026-12-12，为变异测试补的）。
 *
 * 变异冒烟首测：md-to-plain 12 个变异体只杀死 4 个（33.3%）。存活的三处都是"格式边缘"：
 *   1. 表格分隔行（`| --- | --- |`）该被丢掉，内容行该留着——原条件用了三个 ||
 *      串起来的分支，测不到任一支就杀不死；
 *   2. 按长度切分时，切点正好落在 emoji 代理对中间——要把切点前移，否则切出乱码；
 *   3. `max=1` 且开头就是代理对时的"至少推进一个完整码点"兜底（否则死循环）。
 * 这三条都不是"好看不好看"，是**发出去的消息会不会变成乱码 / 会不会卡死**。
 */
import { mdToPlain, splitForQQ, stripMarkdownMarkers, truncateText, truncateTextTail } from '../src/md-to-plain.js';

let pass = 0;
const ok = (label, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`  ok   ${label}`); return; }
  console.error(`  FAIL ${label}${detail ? `　${detail}` : ''}`);
  process.exitCode = 1;
};

// ── 表格：分隔行必须丢，内容行必须留 ────────────────────────────────────
const table = ['| 名字 | 价格 |', '| --- | --- |', '| 苹果 | 3 |'].join('\n');
const plainTable = mdToPlain(table);
ok('表格分隔行被丢掉', !/---/.test(plainTable), JSON.stringify(plainTable));
ok('表格内容行保留', /苹果/.test(plainTable) && /3/.test(plainTable), JSON.stringify(plainTable));
// 中间的分隔竖线保留（那是列边界），行首行尾的必须去掉
ok('表格行首尾竖线被去掉', plainTable.split('\n').every((l) => !l.trim().startsWith('|') && !l.trim().endsWith('|')), JSON.stringify(plainTable));

// 只有分隔行（没有内容）也要整段消失，不能留一行破折号
ok('只有分隔行 → 不剩破折号', !/---/.test(mdToPlain('| --- | :---: |')), JSON.stringify(mdToPlain('| --- | :---: |')));

// 但正文里"像分隔行"的内容不能被误删：带实字的行要留
const looksLikeSep = '| --- 这是说明 |';
ok('含实字的分隔行不误删', /说明/.test(mdToPlain(looksLikeSep)), JSON.stringify(mdToPlain(looksLikeSep)));

// ── 切分：不能切开代理对 ────────────────────────────────────────────────
const emoji = '😀'; // 两个 UTF-16 码元
const partsAtPair = splitForQQ(`ab${emoji}cd`, 3);
ok('切点落在代理对中间时前移', partsAtPair.join('') === `ab${emoji}cd`, JSON.stringify(partsAtPair));
ok('切完不出现孤立代理项', partsAtPair.every((p) => !/[\ud800-\udbff]$/.test(p) && !/^[\udc00-\udfff]/.test(p)), JSON.stringify(partsAtPair));

// max=1 且开头就是 emoji：必须完整推进一个码点，不能 0 进度死循环
const tiny = splitForQQ(`${emoji}${emoji}x`, 1);
ok('max=1 开头 emoji 不死循环', tiny.join('') === `${emoji}${emoji}x`, JSON.stringify(tiny));
ok('max=1 每段都推进了内容', tiny.every((p) => p.length > 0), JSON.stringify(tiny));

// 普通文本按上限切、拼回去原文不变
const long = 'a'.repeat(10);
ok('普通文本切分可无损拼回', splitForQQ(long, 3).join('') === long, JSON.stringify(splitForQQ(long, 3)));
ok('段数符合预期（ceil）', splitForQQ(long, 3).length === 4, JSON.stringify(splitForQQ(long, 3)));

// ── 行内标记摘除 ────────────────────────────────────────────────────────
ok('成对粗体摘掉', stripMarkdownMarkers('**粗**') === '粗');
ok('落单 ** 直接删', stripMarkdownMarkers('a **b') === 'a b', stripMarkdownMarkers('a **b'));
ok('落单反引号保留', stripMarkdownMarkers('`code') === '`code', stripMarkdownMarkers('`code'));
ok('行首标题符摘掉', stripMarkdownMarkers('## 标题') === '标题', stripMarkdownMarkers('## 标题'));
// 现行为：`2*3*4` 会被当成斜体摘成 234（起止都不贴空白、不跨行即视为斜体）。
// 这条不是在称赞这个行为，而是把它钉住——想改口径必须同时改这里，避免"悄悄改了没人知道"。
ok('乘法式按斜体处理（现行为，改口径需同步改这里）', stripMarkdownMarkers('2*3*4') === '234', stripMarkdownMarkers('2*3*4'));

// ── 截断：绝不切出半个 emoji ─────────────────────────────────────────────
ok('truncateText 不切代理对', truncateText(`ab${emoji}cd`, 3) === 'ab', JSON.stringify(truncateText(`ab${emoji}cd`, 3)));

// 边界：代理对的上下端要各试一个。
// U+10000 的高代理正好是 0xD800，U+10FFFF 的高代理正好是 0xDBFF——
// 判据写成 `>` 或 `<` 时，只有这两个端点才区分得出来（差一个等号，切出半个字符）。
const lowEdge = String.fromCodePoint(0x10000);
const highEdge = String.fromCodePoint(0x10ffff);
ok('truncateText 端点 U+10000 不切半', !/[\ud800-\udbff]$/.test(truncateText(lowEdge, 1)), JSON.stringify(truncateText(lowEdge, 1)));
ok('truncateText 端点 U+10FFFF 不切半', !/[\ud800-\udbff]$/.test(truncateText(highEdge, 1)), JSON.stringify(truncateText(highEdge, 1)));
ok('splitForQQ 端点 U+10000 不切半', splitForQQ(`${lowEdge}x`, 1).every((p) => !/[\ud800-\udbff]$/.test(p) && !/^[\udc00-\udfff]/.test(p)), JSON.stringify(splitForQQ(`${lowEdge}x`, 1)));

// 高代理后面跟的不是低代理（畸形输入）：不是一对，就按 1 个码元切，不能"凑成两个"往后吃。
ok('孤立高代理 + 普通字 → 只切 1 个码元', truncateText('\ud800a', 1) === '\ud800', JSON.stringify(truncateText('\ud800a', 1)));

// 尾部截断：切点落在低代理上时，前面是高代理就带上它（整字保留），否则丢掉这个孤儿低代理。
ok('truncateTextTail 保留完整字符', truncateTextTail(`x${emoji}`, 2) === emoji, JSON.stringify(truncateTextTail(`x${emoji}`, 2)));
ok('truncateTextTail 丢掉孤儿低代理（只剩空）', truncateTextTail('a\udc00', 1) === '', JSON.stringify(truncateTextTail('a\udc00', 1)));
ok('truncateTextTail 低代理下端 U+DC00 也走同一条路', truncateTextTail(`x${String.fromCodePoint(0x10000)}`, 2) === String.fromCodePoint(0x10000), JSON.stringify(truncateTextTail(`x${String.fromCodePoint(0x10000)}`, 2)));

console.log(`\n共 ${pass} 条通过${process.exitCode ? '（有失败）' : ''}`);