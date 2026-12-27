// 事件流瞎了时的正文代发：行为 + 静态双证（2026-12-27）
//
// 守的是这条现场：DSH 的 remote.mux 一直 503 → 桥接收不到工具事件帧 →
// turnTools 必然为空 → 旧逻辑判「零工具 + 正文像人话 → 不代发」→ 正文丢。
// 判据靠 src/dsh/mux-health.js 的时间戳分辨「她真没调工具」和「我们没看见」。
//
// 为什么不启真桥接跑端到端：桥接要 DSH 会话/模型链/QQ 连接，进程外起不来
// （@deepseek-ai/dsh-agent-loop 等在 asar 内）。所以这里做两件事：
//   ① 纯函数行为断言（时钟判据本身对错）
//   ② 接线静态断言（谁种钟、谁读钟、读的地方有没有这道分支）
// 缺任何一半都会复现原故障，所以两半都要守。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { markMuxError, lastMuxErrorAt, lastMuxErrorText, streamBlindDuringTurn, resetMuxHealth } from '../src/dsh/mux-health.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const fails = [];
function ok(name, fn) {
  try { fn(); pass += 1; } catch (e) { fails.push(`${name}: ${e.message}`); }
}

// ── 一、纯函数 ────────────────────────────────────────────────
resetMuxHealth();
ok('没报过错时 streamBlindDuringTurn 一律 false', () => {
  assert.equal(streamBlindDuringTurn(1000, 2000), false);
  assert.equal(streamBlindDuringTurn(0, 2000), false);
  assert.equal(lastMuxErrorAt(), 0);
});

markMuxError('Unexpected server response: 503', 5000);
ok('报错后 lastMuxErrorAt 记住时间戳', () => {
  assert.equal(lastMuxErrorAt(), 5000);
  assert.match(lastMuxErrorText(), /503/);
});

ok('回合起点早于报错 → 判为「本轮瞎过」', () => {
  assert.equal(streamBlindDuringTurn(1000, 9000), true);
});

ok('回合起点晚于报错 → 不判瞎（那之前的错与本轮无关）', () => {
  assert.equal(streamBlindDuringTurn(9000, 9500), false);
});

ok('回合起点为 0（重连补发）→ 最近 90 秒内报过错就判瞎', () => {
  assert.equal(streamBlindDuringTurn(0, 5000 + 60_000), true);
  assert.equal(streamBlindDuringTurn(0, 5000 + 91_000), false);
});

ok('起点恰好等于报错时刻 → 判瞎（边界含等于）', () => {
  assert.equal(streamBlindDuringTurn(5000, 5000), true);
});

resetMuxHealth();
ok('reset 后时钟归零、正文清空', () => {
  assert.equal(lastMuxErrorAt(), 0);
  assert.equal(lastMuxErrorText(), '');
  assert.equal(streamBlindDuringTurn(0, Date.now()), false);
});

// ── 二、接线静态断言 ──────────────────────────────────────────
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const clientSrc = read('src/dsh/dsh-client.js');
const turnEndSrc = read('src/mux/mux-handle-turn-end.js');
const salvageSrc = read('src/mux/mux-blind-salvage.js');
const healthSrc = read('src/dsh/mux-health.js');

ok('dsh-client 引了 mux-health 并在两处连接失败回调里种钟', () => {
  assert.match(clientSrc, /from '\.\/mux-health\.js'/, 'dsh-client 没 import mux-health');
  const errBlock = clientSrc.slice(clientSrc.indexOf('const handleError = (event) => {'));
  assert.match(errBlock.slice(0, 500), /markMuxError\(/, 'handleError 没种钟');
  const closeBlock = clientSrc.slice(clientSrc.indexOf('const handleClose = (event) => {'));
  assert.match(closeBlock.slice(0, 500), /markMuxError\(/, 'handleClose 没种钟');
});

ok('抢救模块引了判据，用回合起点而不是「现在」', () => {
  assert.match(salvageSrc, /from '\.\.\/dsh\/mux-health\.js'/, 'salvage 没 import mux-health');
  assert.match(salvageSrc, /streamBlindDuringTurn\(turnStartAt, now\)/, '没用回合起点判据');
});

ok('抢救模块的抑制条件齐全（零工具 / 未作废 / 非 nonReply / 有正文）', () => {
  for (const need of ['if (!(emptyTurn || groupNoSend)) return none;', 'if (turnVoided || turnAnyTool) return none;', 'blindRaw.length < MIN_CHARS', 'nonReplyInfo.nonReply']) {
    assert.ok(salvageSrc.includes(need), `抑制条件缺 ${need}`);
  }
});

ok('抢救走既有出站链（sendToQQ + lastSendSucceeded），不自造发送', () => {
  assert.match(salvageSrc, /await sendToQQ\(key, piece\)/, '没走 sendToQQ');
  assert.match(salvageSrc, /lastSendSucceeded\(key\)/, '没做送达确认');
});

ok('turn-end 只是调用方：调了抢救并在成功后清掉重投计数', () => {
  assert.match(turnEndSrc, /from '\.\/mux-blind-salvage\.js'/, 'turn-end 没 import 抢救模块');
  const i = turnEndSrc.indexOf('await tryBlindSalvage(');
  assert.ok(i > 0, '找不到调用点');
  const after = turnEndSrc.slice(i, i + 900);
  assert.match(after, /blind\.sent > 0/, '调用后没看 sent');
  assert.match(after, /emptyTurnRetryCount\.delete\(key\)/, '成功后没清重投计数');
  // 抢救逻辑不许回流到大文件里（回流会再次顶破 file-cap 的 800 行）
  assert.ok(!/streamBlindDuringTurn/.test(turnEndSrc), '判据被搬回 turn-end 了，file-cap 会再红');
});

ok('调用顺序：先 extractTextSend 把正文里的工具调用抽出来发掉，剩下的才当人话代发', () => {
  // 审查 03e5566e 指出过：盲代发若排在 extractTextSend 之前，正文里写着 <tool_call>…</tool_call> 时
  // 会整段原样贴进聊天框，而且 sent>0 让 extractTextSend 那条分支永远走不到。
  const a = turnEndSrc.indexOf('extractTextSend(rawTurnText)');
  const b = turnEndSrc.indexOf('await tryBlindSalvage(');
  assert.ok(a > 0 && b > 0, '两处调用点缺一');
  assert.ok(a < b, 'tryBlindSalvage 排到了 extractTextSend 前面，正文工具调用会被原样发出');
});

ok('抢救模块自带「清洗后仍是工具外壳就不发」的兜底', () => {
  assert.match(salvageSrc, /looksLikeTextToolCall\(text\)/, '没兜住未认出的工具外壳');
  assert.match(turnEndSrc, /looksLikeTextToolCall,/, '调用点没把打捞器的判据传进去');
});

ok('mux-health 不写文件、不碰网络（纯内存时钟）', () => {
  assert.ok(!/fs\.|node:fs|fetch\(|http/.test(healthSrc), 'mux-health 出现了 IO/网络调用，失去纯函数性质');
});

ok('两个被改的大文件都没超过 file-cap 的 800 行', () => {
  for (const rel of ['src/dsh/dsh-client.js', 'src/mux/mux-handle-turn-end.js']) {
    const src = read(rel);
    // 与 file-cap-gate 同口径（scripts/file-cap-gate.mjs L177 content.split('\n').length）
    const n = src.split('\n').length;
    assert.ok(n <= 800, `${rel} 已 ${n} 行，超 800`);
  }
});

// ── 三、整条抢救链跑真实现（清洗/分句用真函数，只有出站换成记账替身）──
// 这一段是零污染版的端到端：不碰 QQ、不碰 DSH、不往她的会话里塞东西，
// 但走的是生产同一份 tryBlindSalvage + 生产同一份清洗/分句实现。
import { tryBlindSalvage } from '../src/mux/mux-blind-salvage.js';
import { splitChatBubbles, stripStageDirections } from '../src/reply/reply-text-format.js';
import { stripDispatchNarration } from '../src/reply/reply-quality.js';
import { looksLikeTextToolCall } from '../src/text/text-tool-call-salvage.js';

function harness({ text, turnStartAt, muxErrorAt, emptyTurn = true, groupNoSend = false, turnVoided = false, turnAnyTool = false, nonReply = false, now }) {
  resetMuxHealth();
  if (muxErrorAt) markMuxError('Unexpected server response: 503', muxErrorAt);
  const sent = [];
  const logs = [];
  const acts = [];
  const at = now ?? (muxErrorAt ? muxErrorAt + 1000 : 1000);
  return tryBlindSalvage({
    key: 'private:test',
    emptyTurn, groupNoSend, turnVoided, turnAnyTool, turnStartAt,
    rawTurnText: text,
    nonReplyInfo: { nonReply, reason: nonReply ? 'inner-monologue' : '-' },
    sendToQQ: async (key, piece) => { sent.push(piece); },
    lastSendSucceeded: () => true,
    sleep: async () => {},
    splitChatBubbles, stripDispatchNarration, stripStageDirections, stripUnknownFaceTags: (t) => t,
    looksLikeTextToolCall,
    log: (m) => logs.push(m),
    appendActivity: (m) => acts.push(m),
    now: at,
  }).then((r) => ({ r, sent, logs, acts }));
}

const cases = [];
const wait = [];
wait.push(harness({ text: '我在呢，刚才在写东西。', turnStartAt: 1000, muxErrorAt: 2000 }));
wait.push(harness({ text: '我在呢。', turnStartAt: 5000, muxErrorAt: 2000 }));      // 流没瞎
wait.push(harness({ text: '随便说说', turnStartAt: 1000, muxErrorAt: 2000, turnAnyTool: true }));
wait.push(harness({ text: '随便说说', turnStartAt: 1000, muxErrorAt: 2000, turnVoided: true }));
wait.push(harness({ text: '随便说说', turnStartAt: 1000, muxErrorAt: 2000, nonReply: true }));
wait.push(harness({ text: '嗯', turnStartAt: 1000, muxErrorAt: 2000 }));               // 太短
wait.push(harness({ text: '<tool_call>send_qq(text=在吗朋友)</tool_call>', turnStartAt: 1000, muxErrorAt: 2000 })); // 工具外壳
wait.push(harness({ text: '（歪头）我在呀。', turnStartAt: 1000, muxErrorAt: 2000 }));  // 带舞台说明，要被剥掉
wait.push(harness({ text: '我去潜水了，已经划走啦～', turnStartAt: 1000, muxErrorAt: 2000 })); // 整段后台自述
for (const c of wait) cases.push(await c);

ok('流健康 / 有工具 / 作废 / nonReply / 太短 —— 五种情况一条都不发', () => {
  for (const i of [1, 2, 3, 4, 5]) {
    assert.equal(cases[i].r.sent, 0, `第 ${i} 例不该发`);
    assert.equal(cases[i].sent.length, 0, `第 ${i} 例不该真的调 sendToQQ`);
  }
});

ok('流瞎了 + 正文是人话 → 真发出去，并且清了 sent', () => {
  assert.ok(cases[0].r.sent > 0, '该发却没发');
  assert.equal(cases[0].sent.length, cases[0].r.sent);
  assert.match(cases[0].sent[0], /在呢/);
  assert.equal(cases[0].acts.length, 1, '没写活动账');
  assert.match(cases[0].logs.join('\n'), /事件流瞎.*我们没看见/);
  // 防「[object Object]」事故：stripDispatchNarration 返回对象，取错字段就会把这句话原样发出去
  assert.ok(!/\[object Object\]/.test(cases[0].sent.join('')), '发出了 [object Object]，清洗返回值取错');
});

ok('正文是未认出的工具外壳 → 不发，并留痕', () => {
  assert.equal(cases[6].r.sent, 0, '工具外壳被当人话发出去了');
  assert.equal(cases[6].sent.length, 0);
  assert.match(cases[6].logs.join('\n'), /未认出的工具外壳/);
});

ok('舞台说明被剥掉，发出去的是干净那句话', () => {
  assert.ok(cases[7].r.sent > 0);
  assert.ok(!/[（(]歪头[）)]/.test(cases[7].sent.join('｜')), '舞台说明没被剥：' + cases[7].sent.join('｜'));
  assert.match(cases[7].sent.join('｜'), /我在呀/);
});

ok('整段是后台自述 → 一句都不发（monoKind=dispatch）', () => {
  assert.equal(cases[8].r.sent, 0, '后台自述被发出去了：' + cases[8].sent.join('｜'));
  assert.match(cases[8].logs.join('\n'), /后台自述/);
});

// ── 汇报 ────────────────────────────────────────────────────
if (fails.length) {
  console.error(`✗ ${fails.length} 条失败 / ${pass + fails.length} 条`);
  for (const f of fails) console.error('  - ' + f);
  process.exit(1);
}
console.log(`✓ ${pass} 条断言全部通过（纯函数 ${7} + 接线 ${pass - 7}）`);
