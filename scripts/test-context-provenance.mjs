#!/usr/bin/env node
/**
 * 2026-12-24 架构对齐社区：同文出处标注 + 补 id 唯一匹配。
 *
 * 两件事都在治同一个病根：**同文的归属不能靠"文本一样"来猜**。
 *   1) 对话记录里同文出现两次（她复读别人的整句），要能看出是两条、谁是谁的；
 *   2) 补 messageId 时同文对上多个候选，宁可不贴也不猜。
 *
 * 运行：node scripts/test-context-provenance.mjs
 */
import assert from 'node:assert';
import { annotateSameText, normCtxText, withoutSelfLines } from '../src/social/context-provenance.js';
import { adoptHistoryIds } from '../src/bridge-islands-peel-1.js';

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e.message}`); }
};

console.log('— 同文出处标注 —');
t('同文不同人：后来那条挂指针，先说的那条不动', () => {
  const items = [
    { text: '想看惨的翻衣衣上面那条视频，比我会哭', line: '【对方·小黛】：想看惨的翻衣衣上面那条视频，比我会哭' },
    { text: '中间插一句', line: '【对方·衣衣】：中间插一句' },
    { text: '想看惨的翻衣衣上面那条视频，比我会哭', line: '【我方】：想看惨的翻衣衣上面那条视频，比我会哭' }
  ];
  const out = annotateSameText(items);
  assert.equal(out.length, 3);
  assert.ok(!out[0].includes('同文'), '先说的人不该被标');
  assert.ok(out[2].endsWith('（同文·见#1）'), `第三条应指回 #1，实际：${out[2]}`);
});

t('表情写法不同也算同文（face 归一）', () => {
  const out = annotateSameText([
    { text: '你也太可爱了吧[face:16]', line: '【对方·小黛】：你也太可爱了吧' },
    { text: '你也太可爱了吧[[face:酷]]', line: '【我方】：你也太可爱了吧' }
  ]);
  assert.ok(out[1].includes('同文·见#1'), out[1]);
});

t('不同文本不误标', () => {
  const out = annotateSameText([
    { text: '晚饭吃啥', line: '【对方·小黛】：晚饭吃啥' },
    { text: '晚饭吃啥了', line: '【我方】：晚饭吃啥了' }
  ]);
  assert.ok(out.every((l) => !l.includes('同文')));
});

t('空文本不参与（避免空行互标）', () => {
  const out = annotateSameText([
    { text: '', line: '【对方】：' },
    { text: '', line: '【我方】：' }
  ]);
  assert.ok(out.every((l) => !l.includes('同文')));
});

t('三连同文：第二条指 #1、第三条也指 #1（都指最先那句）', () => {
  const out = annotateSameText([1, 2, 3].map(() => ({ text: '哈哈', line: '【对方·小黛】：哈哈' })));
  assert.ok(out[1].endsWith('（同文·见#1）'));
  assert.ok(out[2].endsWith('（同文·见#1）'));
});

console.log('— 补 id：唯一匹配才认 —');
const pend = (text, at) => ({ text, plain: text, messageId: null, isSelf: true, byHuman: false, time: at });
const cand = (id, text, at, extra = {}) => ({ messageId: id, text, plain: text, isSelf: true, isOwner: false, time: at, ...extra });

t('只有一个候选对上 → 贴 id', () => {
  const st = { recentMessages: [pend('我也想去', 1000)] };
  const fixed = adoptHistoryIds(st, [cand(11, '我也想去', 3000)]);
  assert.equal(fixed, 1);
  assert.equal(st.recentMessages[0].messageId, '11');
});

t('两个候选同文 → 一条都不贴（宁可不贴，不猜）', () => {
  const st = { recentMessages: [pend('想看惨的翻衣衣上面那条视频', 1000)] };
  const fixed = adoptHistoryIds(st, [
    cand(21, '想看惨的翻衣衣上面那条视频', 2000),
    cand(22, '想看惨的翻衣衣上面那条视频', 3000)
  ]);
  assert.equal(fixed, 0, '同文多候选必须放弃');
  assert.equal(st.recentMessages[0].messageId, null);
});

t('候选是管理员代打的 → 不认成她发的', () => {
  const st = { recentMessages: [pend('我回来了', 1000)] };
  const fixed = adoptHistoryIds(st, [cand(31, '我回来了', 2000, { isOwner: true })]);
  assert.equal(fixed, 0);
});

t('时间差超 12 秒 → 不贴（老规矩不变）', () => {
  const st = { recentMessages: [pend('在吗', 1000)] };
  const fixed = adoptHistoryIds(st, [cand(41, '在吗', 1000 + 13000)]);
  assert.equal(fixed, 0);
});

t('两条待修账抢同一个候选 → 只有一条拿到', () => {
  const st = { recentMessages: [pend('好我马上就来', 1000), pend('好我马上就来', 1500)] };
  const fixed = adoptHistoryIds(st, [cand(51, '好我马上就来', 2000)]);
  assert.equal(fixed, 1);
  assert.equal(st.recentMessages.filter((m) => m.messageId != null).length, 1);
});

t('normCtxText 剥表情与空白', () => {
  assert.equal(normCtxText('个 [face:3] 人'), '个人');
});

t('同文候选里有一条是管理员代打 → 剩下的唯一候选仍可贴', () => {
  const st = { recentMessages: [pend('我回来了呀', 1000)] };
  const fixed = adoptHistoryIds(st, [
    cand(61, '我回来了呀', 2000, { isOwner: true }),
    cand(62, '我回来了呀', 3000)
  ]);
  assert.equal(fixed, 1, '代打那条不该算进候选');
  assert.equal(st.recentMessages[0].messageId, '62');
});

t('候选里同一条消息出现两次（同 id）不重复计数 → 仍可贴', () => {
  const st = { recentMessages: [pend('那我去睡了哦', 1000)] };
  const fixed = adoptHistoryIds(st, [
    cand(71, '那我去睡了哦', 2000),
    cand(71, '那我去睡了哦', 2000)
  ]);
  assert.equal(fixed, 1);
  assert.equal(st.recentMessages[0].messageId, '71');
});

console.log('\n— 视角渲染：自己的话不进 user 位 —');
t('去掉自己那几条，别人的话原样留着', () => {
  const items = [
    { text: '小黛先说的一句', line: '【对方·小黛】：小黛先说的一句' },
    { text: '我回的一句', line: '【我方】：我回的一句', self: true },
    { text: '衣衣接一句', line: '【对方·衣衣】：衣衣接一句' }
  ];
  const out = withoutSelfLines(items);
  assert.equal(out.length, 2);
  assert.ok(!out.some((x) => x.self), '不得留下自己那条');
  assert.equal(out[0].line, '【对方·小黛】：小黛先说的一句');
  assert.equal(out[1].line, '【对方·衣衣】：衣衣接一句');
});
t('管理员代打（isOwner）不算"自己"，必须留着', () => {
  // buildContextBlock 里 self 的判据是 `!m.isOwner && isMineMessage(m)`，这里用同样的形状验纯函数
  const items = [
    { text: '老大用小吉号打的一句', line: '【管理员·对方】：老大用小吉号打的一句', self: false },
    { text: '我回的一句', line: '【我方】：我回的一句', self: true }
  ];
  const out = withoutSelfLines(items);
  assert.equal(out.length, 1);
  assert.ok(out[0].line.includes('管理员'), '管理员那条不能被当自己过滤掉');
});
t('当场只有她自己在说话 → 原样返回，不给空上下文', () => {
  const items = [
    { text: '我先说一句', line: '【我方】：我先说一句', self: true },
    { text: '我再说一句', line: '【我方】：我再说一句', self: true }
  ];
  const out = withoutSelfLines(items);
  assert.equal(out.length, 2, '全被过滤时回落到原样');
});
t('不修改入参（纯函数）', () => {
  const items = [{ text: 'a', line: '【我方】：a', self: true }, { text: 'b', line: '【对方·x】：b' }];
  const before = JSON.stringify(items);
  withoutSelfLines(items);
  assert.equal(JSON.stringify(items), before);
});

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
