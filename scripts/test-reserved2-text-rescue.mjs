// 回归：reserved2「模型只写正文、不调发送工具」的兜底转发护栏
//
// 事故（2026-11-05 00:28:46 private:<qq-id>「大叔」）：
//   hfapi/hy3 输出了「知道啦，反正大叔亲了就不委屈了[[face:憨笑]]」，
//   一个 qq_send_message 都没调；reserved2 的 `currentMode === 'reserved2'` 分支是**空的**，
//   正文不自动转发 → 人那边一条都没收到；而 handled 又把它算成已回复 →
//   未读被自动确认 → 连下一轮重试的机会都没有。
//
// 这里锁三件事（源码级契约，删掉就会红）：
//   ① 兜底转发只对 reserved2 生效（一代本来就走自动转发，插一刀会改坏分条路径）；
//   ② 兜底成功要算「已投递」，否则未读会被误确认；
//   ③ 兜底发出后不能再走一遍自动转发，避免重复发两条。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, '..', 'src', rel), 'utf8');
const source = [
  read('mux/mux-handle-turn-end.js'),
  read('mux/mux-turn-end-completed.js'),
  read('bridge-islands-peel-2.js'),
].join('\n');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`  ✗ ${name}\n      ${String(error?.message ?? error).split('\n')[0]}`);
  }
}

console.log('\n[1] 兜底转发的存在性与作用域');
check('存在 reserved2 正文兜底转发', () => {
  assert.match(source, /模型只写了正文、没调发送工具/);
  assert.match(source, /正文兜底转发/);
});
check('兜底只对 reserved2 生效', () => {
  // 2026-11-12 起整条保底转发分支由 salvageEnabled 总开关控制（默认关），
  // 语义没变：仍然只在 reserved2、零工具、非静默、判定放行（像人话或长文照发）时才兜底。
  // 2026-12-21：条件表达式被重排成多行（不再是一行能匹配回去的文本），
  // 这里改成在「兜底段窗口」里核对语义要素，而不是钉死一整行源码——
  // 钉死整行等于把重构当回归，改一次格式就红一次。
  const anchor = 'const plainOut = mdToPlain(preprocessPaths';
  const at = source.indexOf(anchor);
  assert.ok(at > 0, '找不到兜底段正文清洗那一行');
  const seg = source.slice(Math.max(0, at - 3000), at);
  for (const token of ['salvageEnabled', "currentMode === 'reserved2'", '!sendToolSucceeded', 'nonReplyInfo.nonReply']) {
    assert.ok(seg.includes(token), `兜底条件里缺要素：${token}`);
  }
});
check('兜底前必须先过 looksLikeChatReply 判定', () => {
  assert.match(source, /looksLikeChatReply/);
  assert.match(source, /replyVerdict\.ok/);
});
// 2026-11-05 改口径：原来是「一条气泡整发」，实测 230 字的独白整段糊过去，
// 老大原话「他怎么会恁大一段」。现在改成：先摘舞台提示，再按句子切 2~3 条气泡；
// 仍然**不用** planSocialTimeline（那是主动分条，会把一句拆散）。
check('兜底先摘舞台提示、再切成 2~3 条气泡（不整段糊过去）', () => {
  // 用兜底段真正的第一行当定位锚：`const idx = indexOf('正文兜底转发')` 会先命中
  // 上方几十行外的注释（28755 行「跳过正文兜底转发」），切出来的片段根本不含实现。
  const anchor = 'const plainOut = mdToPlain(preprocessPaths(stripUnknownFaceTags(rawTurnText)))';
  const idx = source.indexOf(anchor);
  assert.ok(idx > 0, '找不到兜底段正文清洗那一行');
  const seg = source.slice(idx, idx + 2600);
  assert.match(seg, /stripStageDirections\(dispatchText\)/, '先摘掉（小声）（眨眨眼）这类动作提示');
  assert.match(seg, /splitChatBubbles\(spoken/, '长段落要切气泡');
  assert.match(seg, /maxBubbles: 3/, '最多三条，不能把回复刷成屏');
  assert.ok(!/planSocialTimeline\(plainOut/.test(seg), '兜底段不该再用分条时间线');
});
check('兜底前先抹掉写错的表情名（免得对方看到 [[face:憨笑]]）', () => {
  assert.match(source, /function stripUnknownFaceTags/);
  assert.match(source, /stripUnknownFaceTags\(rawTurnText\)/);
});

console.log('\n[2] 判定口径：兜底成功 = 已投递');
check('deliveredTurn 合并了 rescuedSend', () => {
  assert.match(source, /const deliveredTurn = sendToolSucceeded \|\| rescuedSend;/);
});
check('emptyTurn 用 deliveredTurn（兜底成功后不再纠偏重投）', () => {
  // 2026-11-15 起 emptyTurn 由 const 改成 let：上面「历史里已有更晚我方回复」的去重闸
  // 会把它就地置回 false（防重复回），语义仍是「没投递才算空回合」。
  assert.match(source, /let emptyTurn = !deliveredTurn/);
});
check('handled 用 deliveredTurn（兜底成功后可以确认未读）', () => {
  // 判定已重写为三选一：真投递过（deliveredTurn）／工具显式收尾且不是「只看没发」／群聊正常完成。
  // 关键契约不变：deliveredTurn 是第一个、也是唯一无条件的通过项。
  assert.match(source, /const handled = deliveredTurn\s*\n\s*\|\| \(turnClosedByTool && !turnOnlyLooked\)/);
});
check('空回合重试计数在已投递时清零', () => {
  assert.match(source, /if \(deliveredTurn\) emptyTurnRetryCount\.delete\(key\);/);
});

console.log('\n[3] 不重复发送');
check('自动转发闸门同时认 rescuedSend', () => {
  assert.match(source, /if \(sendToolSucceeded \|\| rescuedSend\) \{/);
});

console.log('\n[4] 旧口径已彻底替换（防止回退）');
check('handled 不再单独依赖 sendToolSucceeded', () => {
  assert.ok(!/\) \|\| sendToolSucceeded;/.test(source), '仍有 () || sendToolSucceeded; 残留');
});
check('空回合不再只认 nonReplyInfo.nonReply', () => {
  assert.ok(!/const emptyTurn = !sendToolSucceeded\s*\n\s*&& nonReplyInfo\.nonReply/.test(source), '旧 emptyTurn 定义仍在');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
