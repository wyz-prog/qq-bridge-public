#!/usr/bin/env node
// 发送闸门覆盖度回归（2026-11-12）
//
// ## 为什么要有这个用例
//
// 复读闸门（applyRepeatGuardV2）和发送幂等闸（isDuplicateSend）早就存在，
// 但它们挂的位置不对：
//   · 复读闸门只挂在 /api/socialV2/send 与 /send-burst 两个端点上；
//   · 幂等闸只挂在 sendToQQ 里，账本也只有它在写。
// 而群里最常见的发送方式是 qq_reply（/api/send/reply）→ sendMessagesV2 →
// onebotSend —— **两道闸都没经过**。于是线上出现：
//   00:32:52 与 00:35:44  「偷笑表情我也存进表情库了，下次直接发」一字不差
//   00:33:43 与 00:34:45  「尾巴要是玩坏了，明早谁给我拍被子？」一字不差
// 没有任何一行日志说"拦下了"，因为根本没人看见。
//
// 这类缺陷的共同特征是**完全不报错**：闸门代码好端端在那儿，只是没被调用。
// 所以这里做「结构契约」测试：把真实代码切出来，断言每条发送路径上都必须
// 出现那几行调用。有人重构时绕过闸门，这里立刻红。
//
// 同时覆盖换本子尾巴的两条治本措施（去重 + 剔系统播报），并用真实函数
// 跑一遍行为，确认「同一句只留最后一次」和「⚠️ 播报不进尾巴」真的生效。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { isSystemNotice } from '../src/system-notice.js';
import { normalizeForRepeat } from '../src/repeat-guard.js';
import { relativeAgeText, isMineMessage } from '../src/pure-helpers.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// 2026-12-12：这份用例原来只读 bridge.js，结果在 12-10~12-12 的拆分里静默失效——
// appendSocialV2Message / buildWakeSnapshotV2 的实现搬进了 src/*-domain.js，bridge.js 里只剩
// 一行转发，于是断言找不到 isSystemNotice 而全红；又因为它不在 check:core 里，红了半年没人知道。
// 现在改成**跨文件找实现、取函数体最长的那份**：
//   · 实现搬家不用改测试（跟着最长的那份走）；
//   · 函数被彻底删掉仍然大声报"锚点漂移"，不会悄悄变成一条永远通过的断言。
const SRC_CACHE = new Map();
function srcOf(rel) {
  if (!SRC_CACHE.has(rel)) SRC_CACHE.set(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  return SRC_CACHE.get(rel);
}
function walkSrc(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkSrc(p, acc);
    else if (ent.name.endsWith('.js')) acc.push(p);
  }
  return acc;
}
const SRC_FILES = walkSrc(path.join(ROOT, 'src'))
  .map((p) => `src/${path.relative(path.join(ROOT, 'src'), p).replace(/\\/g, '/')}`)
  .sort((a, b) => (a === 'src/bridge.js' ? 1 : b === 'src/bridge.js' ? -1 : a.localeCompare(b)));

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
};

/** 按花括号配对，精确切出一个函数定义（含首尾）。锚点漂移立即抛错。 */
function extractBody(src, header) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error(`锚点漂移：找不到「${header}」`);
  let i = src.indexOf('{', start);
  if (i < 0) throw new Error(`锚点漂移：「${header}」没有函数体`);
  let depth = 0;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`无法定位「${header}」的结尾`);
}

/**
 * 跨文件找实现：返回函数体最长的那份（转发壳一定比实现短）。
 * @returns {{body:string, file:string}}
 */
function extractFunction(header) {
  const hits = [];
  for (const file of SRC_FILES) {
    const src = srcOf(file);
    if (!src.includes(header)) continue;
    hits.push({ body: extractBody(src, header), file });
  }
  if (!hits.length) throw new Error(`锚点漂移：src 里没有任何文件含「${header}」`);
  hits.sort((a, b) => b.body.length - a.body.length);
  return hits[0].body;
}

console.log('发送闸门覆盖度（结构契约）');

// ── 1. sendMessagesV2：所有 V2 发送的唯一出口，必须两道闸都在 ─────────────
check('sendMessagesV2 走了复读闸门', () => {
  const body = extractFunction('function sendMessagesV2(key, messages, delays, replyToMessageId');
  assert.ok(body.includes('applyRepeatGuardV2({ key, messages:'), '没调用 applyRepeatGuardV2 —— qq_reply 又绕过闸门了');
  assert.ok(/messages\s*=\s*repeatGate\.messages/.test(body), '闸门结果没有回写 messages，等于没拦');
});

check('sendMessagesV2 走了发送幂等闸', () => {
  const body = extractFunction('function sendMessagesV2(key, messages, delays, replyToMessageId');
  assert.ok(body.includes('isDuplicateSend('), '没调用 isDuplicateSend —— 90 秒内逐字重发拦不住');
  assert.ok(body.includes('recentSendLedger'), '没读写 recentSendLedger —— 与 sendToQQ 各记各的账，跨路径看不见');
  assert.ok(body.includes('recentSendLedger.set('), '只读不写账本 —— 第二次判重还是查不到');
});

check('sendMessagesV2 被幂等丢空时要报错给模型', () => {
  const body = extractFunction('function sendMessagesV2(key, messages, delays, replyToMessageId');
  assert.ok(body.includes('dupDropped'), '没有计数，全被丢掉时模型会以为自己发出去了');
  const finalizer = srcOf('src/bridge-send-finalizer.js');
  assert.ok(finalizer.includes('dupDropped'), 'finalizer 没有消费 dupDropped 计数');
  assert.ok(/duplicate\s*=\s*true/.test(finalizer), '没有标记 duplicate，上层无法区分"被拦"和"发送失败"');
});

// ── 2. /api/send/reply：qq_reply 的端点，必须把拦截理由回给模型 ──────────
check('/api/send/reply 端点接了复读闸门', () => {
  // 端点可能在 bridge.js，也可能被搬进 src/*-routes/console 一类的文件——按"哪个文件含这段"找。
  const anchor = "url.pathname === '/api/send/reply'";
  const file = SRC_FILES.find((f) => srcOf(f).includes(anchor));
  assert.ok(file, '锚点漂移：没有任何文件含 /api/send/reply 分支');
  const src = srcOf(file);
  const at = src.indexOf(anchor);
  // 窗口从 6000 放宽到 9000：2026-11-16 在该端点补了出站清洁层（sanitizeOutgoingBubbles），
  // 复读闸门被推后了十几行，旧窗口刚好切不到它。
  const seg = src.slice(at, at + 9000);
  assert.ok(seg.includes('applyRepeatGuardV2({ key, messages: [message]'), `端点里没有复读闸门（${file}）—— 模型得不到"你刚说过"的提示`);
  assert.ok(/repeat:\s*true/.test(seg), '拦截时没有 repeat 标记，模型会当成工具故障重试');
});

// ── 3. 换本子尾巴：剔系统播报 + 我方逐字去重 ────────────────────────────
check('captureCarryOverBeforeRetire 剔掉系统播报', () => {
  const body = extractFunction('function captureCarryOverBeforeRetire(key)');
  assert.ok(body.includes('isSystemNotice('), '尾巴里还会抄进 ⚠️ 故障播报');
});

check('captureCarryOverBeforeRetire 对我方逐字去重', () => {
  const body = extractFunction('function captureCarryOverBeforeRetire(key)');
  assert.ok(body.includes('normalizeForRepeat('), '尾巴没做逐字去重 —— 同一句抄两遍，新会话继续复读');
  assert.ok(body.includes('lastSelfAt'), '缺少"只留最后一次"的实现');
});

// ── 4. 入站：系统播报不许进未读/回顾 ────────────────────────────────────
check('appendSocialV2Message 丢弃系统播报', () => {
  const body = extractFunction('function appendSocialV2Message(key, sender, textContent');
  assert.ok(body.includes('isSystemNotice(noticeProbe)'), '入站没拦系统播报');
  assert.ok(body.includes('st.lastUnreadSeq = skippedSeq'), '丢弃时没推进水位 —— 会导致已读卡死');
});

check('快照回顾也过滤系统播报', () => {
  const body = extractFunction('function buildWakeSnapshotV2(key)');
  assert.ok(body.includes('isSystemNotice('), '快照回顾里还会出现 ⚠️ 播报');
});

check('快照把系统播报从未读缓冲里剔掉（不是只跳过不显示）', () => {
  const body = extractFunction('function buildWakeSnapshotV2(key)');
  // 只"跳过不显示"不够：它还占着 backlog 名额，skipCount 会连正常消息一起跳掉。
  assert.ok(body.includes('st.unread = st.unread.filter('), '没有从缓冲里剔除 —— 播报会挤占快照名额');
  // 剔除必须留下作废凭据，否则 readThroughSeqV2 会在挖掉的 seq 上永久卡死。
  assert.ok(body.includes('noticeSeqs'), '没有收集被剔除的 seq');
  assert.ok(/seen\.add\(seq\)/.test(body), '被剔除的 seq 没登记进 modelSeenSeqs，水位会卡死');
});

// ── 5. 快照保底她自己的最近发言 ─────────────────────────────────────────
check('快照回顾保底最近 2 条我方发言', () => {
  const body = extractFunction('function buildWakeSnapshotV2(key)');
  assert.ok(body.includes('keepSelf'), '没有保底逻辑 —— 群里刷屏时她看不到自己上一条说了什么，会换个说法重说一遍');
  assert.ok(/keepSelf\.length/.test(body), '保底没有参与预算计算');
});

// ── 6. 行为：尾巴去重与播报过滤真的生效（跑真实函数）──────────────────
const tailSrc = extractFunction('function captureCarryOverBeforeRetire(key)');
// relativeAgeText 早在 12-10 就从 bridge.js 搬进 src/pure-helpers.js 了——这里直接 import，
// 不再从源码里抠（抠源码的写法正是这份用例静默失效的原因）。
// 单条截断字数的**真实值**在 src/bridge-stage-07b.js 的定义行，不手抄（2026-12-27 审查建议）：
// 抄一个 300 进夹具，等于把「线上改成 400 而夹具还是 300」这类漂移又一次藏起来——正是本笔在修的毛病。
const PER_MSG_REAL = (() => {
  const m = srcOf('src/bridge-stage-07b.js').match(/const CARRY_OVER_MAX_CHARS_PER_MSG\s*=\s*(\d+)/);
  if (!m) throw new Error('锚点漂移：src/bridge-stage-07b.js 里找不到 CARRY_OVER_MAX_CHARS_PER_MSG 的定义值');
  return Number(m[1]);
})();
const sandbox = {
  // 这两个是**夹具刻意取小值**，不跟线上真值走（线上 60 条 / 18000 字）：样本只有 6 条，
  // 取小值才能让「超长截断」这条分支在几行内可读；断言的也不是截断长度，是去重与过滤。
  CARRY_OVER_MAX_MSGS: 60,
  CARRY_OVER_MAX_CHARS: 6000,
  /* 2026-12-27 补：单条字数上限是 12-24 新加的依赖（实现在 src/bridge-carryover.js L48 用到），
   * 夹具没跟着加 → 函数一进去就抛 ReferenceError → **被它自己的 try/catch 吞掉**，
   * 只在 log 里留一句「抄轮换尾巴失败」，表现为三条尾巴断言全红「没生成尾巴」，
   * 而真实原因（少一个常量）一个字都不显示。夹具漂移就报夹具漂移，别让它伪装成行为坏了。 */
  CARRY_OVER_MAX_CHARS_PER_MSG: PER_MSG_REAL,
  relativeAgeText,
  isMineMessage,
  isSystemNotice,
  normalizeForRepeat,
  Date,
  console: { log() {} },
  captured: null,
  store: {
    recentMessages: [
      { isSelf: true, text: '抱？我哪敢抱，我就是问问，八点见', time: Date.now() - 300000 },
      { isSelf: true, text: '尾巴要是玩坏了，明早谁给我拍被子？', time: Date.now() - 240000 },
      { isSelf: false, sender: '一尾', text: '⚠️ agent 处理出错：402: 余额不足，账户余额为 0', time: Date.now() - 180000 },
      { isSelf: false, sender: '鲸小曦', text: '人类哪来的尾巴', time: Date.now() - 120000 },
      { isSelf: true, text: '尾巴要是玩坏了，明早谁给我拍被子？', time: Date.now() - 60000 },
      { isSelf: true, text: '抱？我哪敢抱，我就是问问，八点见', time: Date.now() - 30000 }
    ]
  }
};
sandbox.getSocialV2State = () => sandbox.store;
sandbox.saveSocialV2State = () => {};
sandbox.log = (msg) => { sandbox.captured = msg; };
try {
  vm.runInNewContext(`${tailSrc}; captureCarryOverBeforeRetire('group:1');`, sandbox);
} catch (e) {
  console.log(`  ! 沙箱执行失败：${e.message}`);
}

// 2026-12-27：函数自己带 try/catch，任何内部异常（典型：夹具少给一个依赖常量）都被它
// log 一句吞掉，外面只能看到「没生成尾巴」这种误导性结论。加一道体检先看它有没有在内部翻车。
check('尾巴函数在沙箱里没有内部翻车（夹具依赖齐全）', () => {
  const msg = String(sandbox.captured || '');
  // 先验自己的前提（2026-12-27 审查建议）：函数走完正常路径一定会 log 一句「已抄下…」。
  // captured 还是空，说明它压根没跑到收尾（沙箱入口就炸），此时「不含失败」是假绿。
  assert.ok(msg, '尾巴函数一句 log 都没打：它没跑到收尾，沙箱入口就炸了（或 vm 抛错被外层 catch 吃掉）');
  assert.ok(!msg.includes('失败'), `函数内部抛错被吞了，夹具可能少了依赖：${msg}`);
});

check('尾巴里同一句只出现一次（只留最后一次）', () => {
  const text = sandbox.store.carryOver?.text || '';
  assert.ok(text, '没生成尾巴');
  const n1 = text.split('八点见').length - 1;
  const n2 = text.split('拍被子').length - 1;
  assert.equal(n1, 1, `「八点见」出现 ${n1} 次，应为 1`);
  assert.equal(n2, 1, `「拍被子」出现 ${n2} 次，应为 1`);
});

check('尾巴里没有系统播报', () => {
  const text = sandbox.store.carryOver?.text || '';
  assert.ok(!text.includes('agent 处理出错'), '⚠️ 播报还在尾巴里');
  assert.ok(!text.includes('余额不足'), '余额报错还在尾巴里');
  assert.ok(text.includes('人类哪来的尾巴'), '把群友的正常发言也一起删了');
});

check('尾巴里我方与对方标注都还在', () => {
  const text = sandbox.store.carryOver?.text || '';
  assert.ok(text.includes('我方：'), '丢了「我方」标注');
  assert.ok(text.includes('对方·鲸小曦：'), '丢了「对方·XX」标注');
});

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
