// 回归：正文保底转发已关闭 + 配套闸在位（2026-11-12 改向）
//
// 为什么需要这个测试：保底转发这次不是「再补一条正则」，而是**整条链路默认关掉**，
// 改成「正文=内部独白，零工具回合走纠偏重投」。这类改动的风险不在判定器，
// 而在**配置被悄悄改回去**或**有人顺手把 if 条件删掉**——那种回归不会再报错，
// 只会过几天又漏几条状态汇报到群里，跟今天一模一样。
//
// 所以这里做两层断言：
//   ① 配置层：socialV2.salvage.enabled 必须是 false（显式声明，不靠缺省）
//   ② 代码层：放行分支必须由 salvageEnabled 把关；硬独白必须标读收尾且不进重投
// 行为层（哪些语料直发 / 哪些转重投）在 repro-receipt-leak.mjs 里跑。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAllSrc } from './_src-all.mjs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => fs.readFileSync(fileURLToPath(new URL(p, ROOT)), 'utf8');

// 2026-12-16：TEXT_IO_LINE 等文案已随 prompt 模板搬到 src/prompt-templates.js，
// 只读 bridge.js 会假红「TEXT_IO_LINE 没有兜底代发」。接线核对按原意扫全 src。
const bridge = readAllSrc();
// 2026-12-20：buildNoSendRetryPrompt 函数体在 reply-text-format.js（reply-quality.js 仅再导出），
// 读旧文件会假红。纠偏提示口径：说话用 qq_say，收尾回合结束即结束，无 mark_read/wake_config。
const quality = read('src/reply/reply-text-format.js');
const cfg = JSON.parse(read('config.json'));

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`✅ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
}

console.log('══ ① 配置层：保底转发必须是显式关闭 ══');
const salvageCfg = cfg?.socialV2?.salvage;
check('config.socialV2.salvage 存在', !!salvageCfg && typeof salvageCfg === 'object');
check('config.socialV2.salvage.enabled === false', salvageCfg?.enabled === false, `实际 ${JSON.stringify(salvageCfg?.enabled)}`);

console.log('\n══ ② 代码层：开关读数与把关 ══');
// 2026-12-16：状态对象化后写成 scope.salvageEnabled = scope.cfg…，断言留两种形态。
const flagDecl = /salvageEnabled = (?:scope\.)?cfg\.socialV2\?\.salvage\?\.enabled === true;/;
check('开关按「=== true」读数（缺省即关，不靠 falsy 兜底）', flagDecl.test(bridge));
// 2026-12-20：分支下沉到 mux-handle-turn-end.js；把关标志改名 salvageOn。
// 2026-12-23：撤销「私聊单独放行」——老大原话「私聊怎么老是把收尾发出来」「这是你架构的问题」。
// 保底转发不是补漏，是替她说：它把独白发出去的同时把 deliveredTurn 置真，纠偏重投就永不触发，
// 她也就永远学不会自己调工具。现在说话只有一个出口（工具），私聊群聊一律只在 salvageEnabled 下走。
// 断言随之对齐（旧断言断言的是已撤掉的私聊例外，留着就是一条红）。
const gateIdx = bridge.indexOf("if (salvageOn && currentMode === 'reserved2' && !sendToolSucceeded && !nonReplyInfo.nonReply && (replyVerdict.ok || salvageLong)");
check('保底开关参与把关定义（salvageOn 只看 salvageEnabled，无私聊例外）', /salvageOn = Boolean\(salvageEnabled\);/.test(bridge));
check('私聊例外已撤销（源码里不再有 || isPrivateTurn 的保底开关）', !/salvageOn = Boolean\(salvageEnabled\) \|\| isPrivateTurn/.test(bridge));
check('保底转发分支由 salvageOn 把关（私聊群聊同一口径）', gateIdx > 0);
check('开关关掉时有可审计日志（不静默跳过）', bridge.includes('保底转发已关闭：本回合零工具'));

console.log('\n══ ③ 配套闸：硬独白标读收尾、不进重投 ══');
const hardSkip = bridge.indexOf("if (!salvageEnabled && draftingKind === 'hard' && (emptyTurn || groupNoSend)");
// 注意：`if (emptyTurn || groupNoSend) {` 在收尾提醒那段也出现过一次，必须从硬独白分支之后开始找，
// 否则会拿前面那个当「重投块」，得出「顺序反了」的假失败。
const retryBlock = hardSkip > 0 ? bridge.indexOf('if (emptyTurn || groupNoSend) {', hardSkip) : -1;
check('硬独白跳过重投的分支存在', hardSkip > 0);
check('该分支位于纠偏重投之前（同一回合内先标读、后到重投判定）', hardSkip > 0 && retryBlock > hardSkip, `hard=${hardSkip} retry=${retryBlock}`);
if (hardSkip > 0) {
  const seg = bridge.slice(hardSkip, hardSkip + 1200);
  check('分支内确实标读（acknowledgeMessagesV2）', seg.includes('acknowledgeMessagesV2(stHard'));
  check('分支内清掉 emptyTurn / groupNoSend（不落进重投）', seg.includes('emptyTurn = false') && seg.includes('groupNoSend = false'));
  check('分支内清重投计数', seg.includes('emptyTurnRetryCount.delete(key)'));
}

console.log('\n══ ④ 提示词：不承诺兜底，且堵住「回执塞进工具」 ══');
check('TEXT_IO_LINE 明确「没有任何兜底代发」', bridge.includes('也没有任何兜底代发'));
check('纠偏提示告知「回执/状态汇报不算回话」', quality.includes('那不是回话，是在念给你自己听'));
const retrySeg = quality.slice(quality.indexOf('export function buildNoSendRetryPrompt'), quality.indexOf('export function buildNoSendRetryPrompt') + 1400);
check('纠偏提示给了下台阶（不出声也行，回合结束即收尾）', /回合结束(本身)?就是收尾|不用再调任何已读\/收尾\/唤醒工具/.test(retrySeg));
check('纠偏提示不再指引已下线的二代收尾工具', !/qq_mark_read|qq_set_wake_config|qq_send_message|mcp__snowluma__/.test(retrySeg));

console.log(`\n${fail === 0 ? `全部通过（${pass}/${pass}）` : `${fail} 项不符合预期（${pass} 通过 / ${fail} 失败）`}`);
process.exit(fail === 0 ? 0 : 1);
