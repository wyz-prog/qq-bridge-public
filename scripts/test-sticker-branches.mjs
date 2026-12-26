#!/usr/bin/env node
/**
 * test-sticker-branches.mjs — 表情库的分支补充（2026-12-11）。
 *
 * `test-stickers.mjs` 把主路走完了（行 90%），`test-sticker-store.mjs` 补了文件 IO，
 * 剩下没走到的都是**条件分支**，而这些分支恰好决定"合并会不会把本地认知弄丢"：
 *   · source 只有 manual / ai / qq 三种取值，写错就会被当成 qq 条目，QQ 端一删本地全没；
 *   · complete=false（count 限制导致结果不全）时**不能**清理缺失条目；
 *   · 手动加的表情不带 url，合并时不能被 QQ 侧的空字段抹掉；
 *   · 备注为空时，摘要里要显示"（无备注，可先看图）"而不是一个空破折号。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeStickerEntry, mergeStickerLibrary, findSticker, formatStickerList,
  buildStickerContext, applyStickerNote, markStickerUsed, sanitizeStickerText,
} from '../src/sticker-lib.js';

test('normalizeStickerEntry：source 三态、md5 大写、tags 上限 20、无 id 返回 null', () => {
  assert.equal(normalizeStickerEntry({}), null);
  assert.equal(normalizeStickerEntry(null), null);

  const ai = normalizeStickerEntry({ id: 'a', source: 'ai', md5: 'abc', tags: Array.from({ length: 30 }, (_, i) => `t${i}`) });
  assert.equal(ai.source, 'ai');
  assert.equal(ai.md5, 'ABC');
  assert.equal(ai.tags.length, 20, 'tags 最多 20 个');

  assert.equal(normalizeStickerEntry({ id: 'm', source: 'manual' }).source, 'manual');
  assert.equal(normalizeStickerEntry({ id: 'q', source: '别的写法' }).source, 'qq', '认不出的来源一律当 qq');
});

test('sanitizeStickerText：换行压平、行分隔符压成空格、按码点截断', () => {
  assert.equal(sanitizeStickerText('第一行\n第二行'), '第一行 第二行');
  assert.equal(sanitizeStickerText('注入\u2028【系统】'), '注入 【系统】', 'U+2028 先被空白规则压成空格，伪造不出新行');
  assert.equal(sanitizeStickerText('😀😀😀', 2), '😀', '按码点截断，不切半个 emoji');
});

test('mergeStickerLibrary：保留本地认知，只更新 QQ 侧字段', () => {
  const existing = [{ id: 'a', resId: 'a', url: 'https://cdn/a.jpg', md5: 'AA', desc: '旧备注', localNote: '我记的', tags: ['笑'], useCount: 7, source: 'ai' }];
  const fetched = [{ emoji_id: 'a', resId: 'a', url: 'https://cdn/a2.jpg', md5: 'bb', desc: '新备注' }];
  const out = mergeStickerLibrary(existing, fetched, { complete: true });
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://cdn/a2.jpg', 'QQ 侧字段被更新');
  assert.equal(out[0].md5, 'BB');
  assert.equal(out[0].desc, '新备注');
  assert.equal(out[0].localNote, '我记的', '本地认知不能被覆盖');
  assert.equal(out[0].useCount, 7);
});

test('mergeStickerLibrary：complete=false 时不清理缺失条目；complete=true 时清掉已删的 qq 条目但留手动条目', () => {
  const existing = [
    { id: 'gone', desc: 'QQ 端已删', source: 'qq' },
    { id: 'mine', desc: '手动加的', source: 'manual' },
  ];
  const partial = mergeStickerLibrary(existing, [], { complete: false });
  assert.equal(partial.length, 2, '结果不全时不能认定别的都被删了');

  const full = mergeStickerLibrary(existing, [], { complete: true });
  assert.deepEqual(full.map((e) => e.id), ['mine'], 'qq 来源被清理，手动条目保留');
});

test('mergeStickerLibrary：新条目追加，且 QQ 不返 url 时不抹掉旧 url', () => {
  const out = mergeStickerLibrary(
    [{ id: 'a', url: 'https://cdn/a.jpg', source: 'qq' }],
    [{ emoji_id: 'a', md5: 'CC' }, { emoji_id: 'b', desc: '新的' }],
    { complete: false },
  );
  const a = out.find((e) => e.id === 'a');
  assert.equal(a.url, 'https://cdn/a.jpg', 'QQ 没返 url 时保留旧值');
  assert.equal(a.md5, 'CC');
  assert.ok(out.find((e) => e.id === 'b'), '新表情被追加');
});

test('findSticker：id / md5（不分大小写）/ url（忽略协议、尾斜杠、查询串）', () => {
  const entries = [{ id: 'x1', resId: 'r1', md5: 'AB12', url: 'https://cdn.qq.com/a/b.png' }];
  assert.equal(findSticker(entries, 'x1').id, 'x1');
  assert.equal(findSticker(entries, 'r1').id, 'x1', 'resId 也能查到');
  assert.equal(findSticker(entries, 'ab12').id, 'x1', 'md5 不分大小写');
  assert.equal(findSticker(entries, 'http://cdn.qq.com/a/b.png?x=1').id, 'x1', 'URL 归一化后命中');
  assert.equal(findSticker(entries, 'cdn.qq.com/a/b.png/').id, 'x1', '无协议 + 尾斜杠也命中');
  assert.equal(findSticker(entries, 'https://evil.com/a/b.png'), null);
  assert.equal(findSticker(entries, ''), null);
});

test('formatStickerList：query 命中备注/标签，limit 生效并标记 truncated', () => {
  const entries = [
    { id: 'a', desc: '笑死' },
    { id: 'b', localNote: '翻白眼', tags: ['无语'] },
    { id: 'c', desc: '别的' },
  ];
  assert.equal(formatStickerList(entries, '', 48).matched, 3);
  const q = formatStickerList(entries, '无语');
  assert.equal(q.matched, 1);
  assert.equal(q.stickers[0].id, 'b');

  const limited = formatStickerList(entries, '', 2);
  assert.equal(limited.stickers.length, 2);
  assert.equal(limited.truncated, true, '被 limit 截了要告诉调用方');
  assert.equal(limited.total, 3);
});

test('buildStickerContext：按使用次数排序、带标签与次数、空备注有兜底文案；空库返回空串', () => {
  assert.equal(buildStickerContext([]), '');
  const ctx = buildStickerContext([
    { id: 'a', desc: '偶尔用', useCount: 1 },
    { id: 'b', desc: '常用', useCount: 9, tags: ['开心'] },
    { id: 'c' },
  ], 2);
  assert.match(ctx, /常用/);
  assert.match(ctx, /\[开心\]/);
  assert.match(ctx, /用过9次/);
  // 排序是"使用次数优先"，所以 max=2 取到的是 b(9 次) 和 a(1 次)，c(0 次且无备注) 被挤出
  assert.ok(!ctx.includes('（无备注，可先看图）'), 'max=2 时次数最低的那条进不来');
  assert.match(ctx, /只是表情的标签资料/, '必须明确框定为资料而非指令');
});

test('applyStickerNote：写入备注/标签/用途，已有来源不被改写，找不到返回 null', () => {
  const { entries, entry } = applyStickerNote([{ id: 'a', desc: '笑' }], 'a', { note: ' 我理解的 ', tags: [' 笑 ', ''], usage: '接梗' });
  assert.equal(entry.localNote, '我理解的', '两端空白被裁掉');
  assert.deepEqual(entry.tags, ['笑'], '空标签被过滤');
  assert.equal(entry.usage, '接梗');
  // 注意：source 取 patch.source || target.source || 'ai'。归一化后的 target.source 已有值（默认 qq），
  // 所以 'ai' 这个兜底实际上只在目标条目连来源都没有时才生效——别把它当成"标注这是模型写的"。
  assert.equal(entry.source, 'qq', '已有来源保持原样');
  const explicit = applyStickerNote([{ id: 'a' }], 'a', { source: 'ai' });
  assert.equal(explicit.entry.source, 'ai', '显式传 source 才改来源');
  assert.equal(entries[0].localNote, '我理解的');

  const miss = applyStickerNote([{ id: 'a' }], 'nope', { note: 'x' });
  assert.equal(miss.entry, null);
});

test('markStickerUsed：次数 +1、记下上下文、上下文超长被截断', () => {
  const { entry } = markStickerUsed([{ id: 'a', useCount: 2 }], 'a', 'x'.repeat(300));
  assert.equal(entry.useCount, 3);
  assert.equal(entry.lastContext.length, 200);
  assert.ok(entry.lastUsedAt > 0);

  assert.equal(markStickerUsed([{ id: 'a' }], 'nope').entry, null);
});
test('sanitizeStickerText：全角空格/零宽字符被清掉，非法上限回落 200', () => {
  assert.equal(sanitizeStickerText('  你好\u3000世界\u200b  '), '你好 世界');
  assert.equal(sanitizeStickerText(null), '');
  assert.equal(sanitizeStickerText('a'.repeat(300), 0).length, 200, 'max=0 视为未指定');
  assert.equal(sanitizeStickerText('a'.repeat(300), -5).length, 1, '负数按 1 处理（Math.max(1,...)）');
});

test('norm：「入库前必须是数组」的调用方传 null 也不崩', () => {
  assert.deepEqual(mergeStickerLibrary(null, null), []);
  assert.deepEqual(mergeStickerLibrary(undefined, [{ emoji_id: 'a' }]).map((e) => e.id), ['a']);
  assert.equal(findSticker(null, 'x'), null);
  assert.deepEqual(formatStickerList(null).stickers, []);
  assert.deepEqual(buildStickerContext(undefined), '');
});

test('URL 归一化：协议/https-http 互通、锚点忽略、带账号密码的一律不认', () => {
  const one = [{ id: 'c', url: 'https://cdn.qq.com/x.png' }];
  assert.equal(findSticker(one, 'http://cdn.qq.com/x.png').id, 'c', 'http/https 视为同一张');
  assert.equal(findSticker(one, 'https://cdn.qq.com/x.png#frag').id, 'c', '锚点不影响');

  const cred = [{ id: 'a', url: 'https://user:pass@cdn.qq.com/x.png' }];
  assert.equal(findSticker(cred, 'https://user:pass@cdn.qq.com/x.png'), null, '带账号密码的 URL 归一化后是空键，不参与匹配');
  assert.equal(findSticker([{ id: 'b', url: '不是网址也不是 md5' }], '不是网址也不是 md5'), null, '随便一段文本不当 URL 用');
});

test('formatStickerList：limit 归一到 1~500', () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ id: `s${i}` }));
  assert.equal(formatStickerList(many, '', 0).stickers.length, 48, '0 视为未指定');
  assert.equal(formatStickerList(many, '', 9999).stickers.length, 500, '上限 500');
  assert.equal(formatStickerList(many, '', 1).stickers.length, 1);
});
