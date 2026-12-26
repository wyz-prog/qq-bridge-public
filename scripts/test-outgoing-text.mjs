// 出站文本清洗的回归测试。
//
// 这个测试守的是一条很容易被改坏的线：**清洗只能剥噪声，不能改她的正常表达**。
// 每加一条规则都应该在这里补一条「不该动」的反例——剥错了比留两个星号更伤。

import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeOutgoingText } from '../src/outgoing-text.mjs';

test('正常聊天一个字都不改', () => {
  const cases = [
    '今天真累',
    '我刚看到那个视频，笑死',
    '你吃了吗？',
    '嗯',
    'C# 和 F# 你分得清吗',        // 行内 # 不是标题
    '真的（我猜）',              // 括号里没有动作词
    '（等我一下）',              // 括号里没有动作词
    '100 * 3 等于 300',        // 落单星号
    '价格是 5 块，不是 5% 啊',
  ];
  for (const c of cases) {
    assert.equal(sanitizeOutgoingText(c), c, `不该改动：${c}`);
  }
});

test('剥掉成对粗体', () => {
  assert.equal(sanitizeOutgoingText('**重点**是这样'), '重点是这样');
  assert.equal(sanitizeOutgoingText('我**真的**没骗你'), '我真的没骗你');
});

test('落单星号保留（可能是她的语气符号）', () => {
  assert.equal(sanitizeOutgoingText('*叹气*'), '*叹气*');
  assert.equal(sanitizeOutgoingText('**只有一个开头'), '**只有一个开头');
});

test('行首标题与引用前缀去掉，行内不动', () => {
  assert.equal(sanitizeOutgoingText('# 今日总结\n聊天挺好'), '今日总结\n聊天挺好');
  assert.equal(sanitizeOutgoingText('> 引用一句话'), '引用一句话');
  assert.equal(sanitizeOutgoingText('话题 #1 挺有意思'), '话题 #1 挺有意思');
});

test('行内代码与代码块', () => {
  assert.equal(sanitizeOutgoingText('用 `qq_send_message` 发'), '用 qq_send_message 发');
  assert.equal(sanitizeOutgoingText('```js\nconsole.log(1)\n```'), 'console.log(1)');
});

test('剥掉舞台提示，但不动正常括号', () => {
  assert.equal(sanitizeOutgoingText('（眨眨眼）你说呢'), '你说呢');
  assert.equal(sanitizeOutgoingText('行吧（小声）那我走了'), '行吧那我走了');
  assert.equal(sanitizeOutgoingText('(叹气)算了'), '算了');
  assert.equal(sanitizeOutgoingText('（小声嘟囔）不想去'), '不想去');
});

test('链接变成可读文本', () => {
  assert.equal(
    sanitizeOutgoingText('看这个[原文](https://a.com/x)'),
    '看这个原文 https://a.com/x',
  );
});

test('清完为空就返回空串（调用方应跳过不发）', () => {
  assert.equal(sanitizeOutgoingText('（眨眨眼）'), '');
  assert.equal(sanitizeOutgoingText('```\n```'), '');
});

test('非字符串与空值不炸', () => {
  assert.equal(sanitizeOutgoingText(''), '');
  assert.equal(sanitizeOutgoingText(null), '');
  assert.equal(sanitizeOutgoingText(undefined), '');
});
