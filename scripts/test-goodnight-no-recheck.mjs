// 说完晚安后别再被叫起来重新打招呼
//
// 2026-10-31 实测（新增账号 private:<qq-id>）：她发完「大叔晚安」→ mark_read 确认
// 下一次唤醒（准备睡）→ 30 秒后 replyCheck 把她叫醒 → 她以为新一轮开始，**又发了一遍
// 打招呼**。真人不会说完晚安再自我重启一次寒暄。
//
// 两道改动：
//   1) scheduleReplyCheckV2 之前先问 replyCheckSkipReasonV2：已经道别 / 刚确认过唤醒配置
//      / 刚等满静默且最后一句不问人 → 不排这次「回复检查」；
//   2) 提示词注入 buildSelfClosingLine：万一她还是被别的原因叫醒，明确告诉她别再打招呼。
//
// 跳过是安全的：真有人回她走的是**入站消息**唤醒（private/question/atMention…），
// 不依赖 replyCheck 这个定时器，所以不会漏接真人消息。

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { listSourceFiles } from './lib/bridge-source.mjs';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const BRIDGE = path.join(ROOT, 'src', 'bridge.js');
const src = fs.readFileSync(BRIDGE, 'utf8');
// 2026-12-16：EXPLICIT_END_RE 随语义规则搬到 src/social-wake-rules.js（bridge 只剩 import/引用）。
// 常量与函数仍从 bridge.js 切（它们还在原地），但「找定义」要能看到全 src。
const srcAll = [src, ...listSourceFiles()
  .map((p) => fs.readFileSync(p, 'utf8'))].join('\n');

function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  let depth = 0;
  let end = -1;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > 0, `${signature} 大括号不配对`);
  return source.slice(start, end);
}

const srcFind = srcAll;
const constOf = (name) => {
  const m = srcFind.match(new RegExp(`const ${name} = ([^;]+);`));
  assert.ok(m, `源码里找不到常量 ${name}`);
  return eval(m[1]);
};
const regexOf = (name) => {
  const m = srcFind.match(new RegExp(`const ${name} = (\\/.*?\\/[a-z]*);`));
  assert.ok(m, `源码里找不到正则 ${name}`);
  return eval(m[1]);
};

const EXPLICIT_END_RE = regexOf('EXPLICIT_END_RE');
const SKIP_AFTER_OBSERVE = constOf('REPLY_CHECK_SKIP_AFTER_OBSERVE_MS');
const SKIP_AFTER_CONFIRM = constOf('REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS');

const skipSrc = sliceFunction(src, 'function replyCheckSkipReasonV2(st, now = Date.now())');
const skipReasonOf = new Function(
  'EXPLICIT_END_RE', 'REPLY_CHECK_SKIP_AFTER_OBSERVE_MS', 'REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS',
  `${skipSrc}\nreturn replyCheckSkipReasonV2;`
)(EXPLICIT_END_RE, SKIP_AFTER_OBSERVE, SKIP_AFTER_CONFIRM);

const selfSrc = sliceFunction(src, 'function buildSelfClosingLine(key, st)');
// 2026-11-18 补 NO_META_NARRATION：buildSelfClosingLine 现在会拼它
// （bridge.js 里的顶层 const），不注入就是
// 'NO_META_NARRATION is not defined' → 「刚说过晚安」那条断言假红。
const NO_META_NARRATION = constOf('NO_META_NARRATION');
const SELF_WINDOW = constOf('SELF_CLOSING_WINDOW_MS');
const selfLineOf = (cfg) => new Function(
  'cfg', 'log', 'EXPLICIT_END_RE', 'SELF_CLOSING_WINDOW_MS', 'NO_META_NARRATION',
  `${selfSrc}\nreturn buildSelfClosingLine;`
)(cfg, () => {}, EXPLICIT_END_RE, SELF_WINDOW, NO_META_NARRATION);

const msg = (text, isSelf, ageMs = 0) => ({ text, plain: text, isSelf, time: Date.now() - ageMs });
const stateOf = ({ incoming = '', self = '', incomingAge = 0, selfAge = 0, confirmedAt = 0, satisfiedAt = 0 } = {}) => ({
  recentMessages: [
    ...(incoming ? [msg(incoming, false, incomingAge)] : []),
    ...(self ? [msg(self, true, selfAge)] : [])
  ],
  wakeConfig: { confirmedAt },
  preSleepWaitSatisfiedAt: satisfiedAt
});

console.log('\n[1] 已经道别 → 不再排回复检查');
check('对方最后一句是「晚安」→ 跳过', () => {
  const why = skipReasonOf(stateOf({ incoming: '晚安', self: '嗯嗯' }));
  assert.ok(why, '应该给出跳过原因');
  assert.match(why, /收尾/);
});
check('自己最后一句是「大叔晚安」→ 跳过（真实 case）', () => {
  const why = skipReasonOf(stateOf({ incoming: '你先睡吧', self: '大叔晚安' }));
  assert.ok(why, '自己道别过也该跳过');
  assert.match(why, /收尾/);
});
check('「拜拜 / 睡了 / 去忙了」同样算道别', () => {
  for (const t of ['拜拜', '我睡了', '先去忙了', '886']) {
    assert.ok(skipReasonOf(stateOf({ self: t })), `${t} 应命中`);
  }
});

console.log('\n[2] 刚确认过下一次唤醒配置（已安排沉睡）→ 不再叫醒');
check('2 分钟前确认过 → 跳过', () => {
  const why = skipReasonOf(stateOf({ incoming: '在吗', self: '在', confirmedAt: Date.now() - 2 * 60 * 1000 }));
  assert.ok(why);
  assert.match(why, /确认过下一次唤醒配置/);
});
check('超过窗口（如 30 分钟前）→ 该排就排', () => {
  assert.strictEqual(skipReasonOf(stateOf({ incoming: '在吗', self: '在', confirmedAt: Date.now() - 30 * 60 * 1000 })), null);
});

console.log('\n[3] 刚等满静默：不问人就别再醒（旧逻辑保持不变）');
check('最后一句是问句 → 仍然要醒来看答案', () => {
  const st = stateOf({ self: '你到底去不去？', satisfiedAt: Date.now() - 30 * 1000 });
  assert.strictEqual(skipReasonOf(st), null, '问句要等回答');
});
check('最后一句不是问句 + 刚等满观察 → 跳过', () => {
  const st = stateOf({ self: '好哒', satisfiedAt: Date.now() - 30 * 1000 });
  assert.ok(skipReasonOf(st));
});
check('等满观察但已超过 3 分钟 → 不再跳过（新的一轮）', () => {
  const st = stateOf({ self: '好哒', satisfiedAt: Date.now() - 5 * 60 * 1000 });
  assert.strictEqual(skipReasonOf(st), null);
});

console.log('\n[4] 正常聊天不受影响');
check('普通对话 → 照常排回复检查', () => {
  assert.strictEqual(skipReasonOf(stateOf({ incoming: '在干嘛', self: '刷手机' })), null);
});
check('被骂的场景（无收尾词）也不跳过', () => {
  assert.strictEqual(skipReasonOf(stateOf({ incoming: '你真烦', self: '我哪烦了' })), null);
});

console.log('\n[5] 接线：scheduleReplyCheckV2 真的会问这个函数');
check('scheduleReplyCheckV2 调用 replyCheckSkipReasonV2 并据此 return', () => {
  const fn = sliceFunction(src, 'function scheduleReplyCheckV2(key)');
  assert.ok(/replyCheckSkipReasonV2\(st\)/.test(fn), '应调用跳过判定');
  assert.ok(/if \(skipReason\)[\s\S]{0,120}return;/.test(fn), '命中后必须直接 return');
});

console.log('\n[6] 提示词兜底：万一还是被叫醒，也别再打招呼');
const cfgOn = { socialV2: { closing: { enabled: true } } };
check('刚说过晚安 → 注入「别再打招呼」', () => {
  const line = selfLineOf(cfgOn)('private:<qq-id>', stateOf({ self: '大叔晚安', selfAge: 30 * 1000 }));
  assert.ok(line.length > 0, '应非空');
  assert.match(line, /别再打招呼/);
  assert.match(line, /大叔晚安/);
});
check('一个小时前的道别 → 不再提醒（那是新的一轮）', () => {
  const line = selfLineOf(cfgOn)('private:<qq-id>', stateOf({ self: '晚安', selfAge: 60 * 60 * 1000 }));
  assert.strictEqual(line, '');
});
check('自己最后一句是正常话 → 不注入', () => {
  assert.strictEqual(selfLineOf(cfgOn)('private:1', stateOf({ self: '好哒', selfAge: 1000 })), '');
});
check('closing 关掉时整段不注入', () => {
  assert.strictEqual(selfLineOf({ socialV2: { closing: { enabled: false } } })('private:1', stateOf({ self: '晚安', selfAge: 1000 })), '');
});
check('提示已拼进每轮唤醒的 base 里', () => {
  assert.ok(/\+ selfClosingLine \+/.test(src), 'buildWakePromptV2 的 base 应拼入 selfClosingLine');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
