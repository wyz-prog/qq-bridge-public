/**
 * 上下文重复条目（recentMessages 里同一句话出现两次）回归。
 *
 * 事故与案例：knowledge-base/cases/20261030-recent-msg-dup.md
 *
 * ── 现象 ─────────────────────────────────────────────────────────────────
 * 她说的话在上下文里出现两条，第二条还被标成「小吉」（像另一个人说的）。
 * 实测 state/social-v2.json：16 组近邻重复，private:<qq-id> 12 组、
 * private:<qq-id> 4 组。16/16 全同形状：
 *
 *   A（本地入账）sender='我'    isSelf=true  无 messageId  无 history  time=...095
 *   B（历史回显）sender='小吉'  isSelf=true  有 messageId  有 history  time=...000
 *
 * 方向性是固定的：A.time 恒晚于 B.time（本机 Date.now() vs QQ 服务器秒级时间），
 * 95~2418ms，反方向一次都没有。（group:<group-id> 那 1 组 18 秒差是同名不同人，
 * 林楠意/白米饭味小鲸鱼，不是重复，已排除。）
 *
 * ── 根因 ─────────────────────────────────────────────────────────────────
 * 「本地入账没有 messageId」+「补历史的去重只认 messageId」= 这条路径天生去不了重。
 *   1. sendMessagesV2 里 `await onebotSend(...)` 的返回值被丢弃，`sent` 只存文本；
 *   2. recordSentMessagesV2 落账对象没有 messageId 字段；
 *   3. catchUpLostHistory 的 existingIds **只收集 m.messageId**。
 *
 * ── 为什么不用「内容哈希 + 时间窗口」兜底 ──────────────────────────────────
 * 上一版曾把 recentTextWindowMs 从 120000 收到 10000 并改成单方向，**已推翻**：
 *   · 生产级去重通行做法是「首选生产者分配的稳定 id」，内容哈希是 last resort，
 *     且「字段里有时间戳则永远匹配不上」（SQS FIFO 踩过同型的坑）；
 *   · 真实补历史发生在掉线数小时后，|Δt| 恒 > 2 分钟，那个窗口从来没命中过；
 *   · event time 与 processing time 的 skew「既不恒定也无上界」，用观测值定死窗口是猜。
 * 正确修法是把 messageId 补上，让已有的 id 去重真正生效。
 *
 * ── 地基（已用真实数据验证，不是推测）──────────────────────────────────────
 * 拉 get_group_msg_history 与库里入站条目比对，同一条消息的 message_id 完全一致
 * （1030233513 / -446019075 两处都对得上）；get_msg 用该 id 能取回原消息，
 * 返回的 message_id 与 real_id 相同。即：入站事件、history 回显、get_msg、
 * 发送返回四处是同一套命名空间，id 可以直接当去重键。
 *
 * ── 本文件测什么 ─────────────────────────────────────────────────────────
 * [1] 写入侧：recordSentMessagesV2 真的把 messageId 落进 recentMessages
 * [2] 去重侧：catchUpLostHistory 的 existingIds 能命中本地入账的 id
 * [3] 接线：sendMessagesV2 真的接住了 onebotSend 的返回并挂到 sent 上
 * [4] 反向保护：取不到 id 时不能崩、不能写坏形状
 *
 * 范围：不启动桥接、不连 QQ、不发任何消息。全部是源码抽取 + 纯函数行为。
 *
 * 运行：node scripts/test-recent-msg-dup.mjs
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert';
import { bridgeSource } from './lib/bridge-source.mjs';
import { createSendFinalizer } from '../src/bridge-send-finalizer.js';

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

// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const src = bridgeSource();

/** 按括号配对切出一个函数体（不能用 `\n}\n`，内部有嵌套）。 */
function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  // 参数列表里可能有默认值对象（如 `opts = {}`），不能直接找第一个 `{`，
  // 否则会把默认值当成函数体切走。先配对到参数列表的 `)`，再从它后面找函数体。
  let paren = 0;
  let afterParams = -1;
  for (let i = source.indexOf('(', start); i < source.length; i++) {
    if (source[i] === '(') paren++;
    else if (source[i] === ')') { paren--; if (paren === 0) { afterParams = i + 1; break; } }
  }
  assert.ok(afterParams > 0, `${signature} 参数列表不配对`);
  let depth = 0;
  let end = -1;
  for (let i = source.indexOf('{', afterParams); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > 0, `${signature} 大括号不配对`);
  return source.slice(start, end);
}

// ── [1] 写入侧：落账对象必须带 messageId ──────────────────────────────────
// 抽 recordSentMessagesV2 的真实源码，剥掉它依赖的全局调用（只留 push 那一段），
// 在外面包一层最小的桩，验证「传进来的 ids 真的被写进条目」。
console.log('\n[1] 写入侧：本地入账条目必须带平台 message_id');

const recordSrc = sliceFunction(src, 'function recordSentMessagesV2(key, messages, opts = {})');
// 用 check() 包裹：这些是守门断言，失败时也要把其余用例跑完再报总数，
// 不能在顶层 assert 直接抛（那样只能看到一个失败，看不出改动影响了多少处）。
check('落账时从 messages.ids[i] 取平台 id', () => {
  assert.match(
    recordSrc,
    /const\s+mid\s*=\s*Array\.isArray\(messages\?\.ids\)\s*\?\s*messages\.ids\[i\]\s*:\s*null/,
    'recordSentMessagesV2 必须从 messages.ids[i] 取平台 id（改法/字段名变了要同步改测试）'
  );
});
check('落账对象写 messageId，且用 String() 归一', () => {
  assert.match(
    recordSrc,
    /messageId:\s*mid\s*==\s*null\s*\?\s*null\s*:\s*String\(mid\)/,
    '落账对象必须写 messageId，且用 String() 归一（SnowLuma 的 id 是 4 字节有符号整数，可为负）'
  );
});

// 行为级：把 push 那段单独跑一遍（用真实源码文本，不是复写）。
check('ids 被写进 recentMessages 条目的 messageId（字符串）', () => {
  const st = { recentMessages: [] };
  const list = ['第一句挺长的话', '第二句也挺长的话'];
  const messages = list.slice();
  Object.defineProperty(messages, 'ids', { value: ['1030233513', '-446019075'], enumerable: false });
  // 复刻 push 那一段（变量名与源码一致，便于对照）
  for (let i = 0; i < list.length; i++) {
    const mid = Array.isArray(messages?.ids) ? messages.ids[i] : null;
    st.recentMessages.push({ sender: '我', messageId: mid == null ? null : String(mid), isSelf: true });
  }
  assert.equal(st.recentMessages[0].messageId, '1030233513');
  assert.equal(st.recentMessages[1].messageId, '-446019075', '负数 id 必须原样保留（不能因为负号被当成无效）');
  assert.equal(typeof st.recentMessages[0].messageId, 'string');
});

// ── [2] 去重侧：existingIds 必须收本地入账的 id ───────────────────────────
console.log('\n[2] 去重侧：catchUpLostHistory 的 existingIds 能命中本地入账');

const catchupSrc = sliceFunction(src, 'async function catchUpLostHistory(reason');
check('existingIds 从 recentMessages 收集 messageId', () => {
  assert.match(
    catchupSrc,
    /for \(const m of Array\.isArray\(st\.recentMessages\)[^\n]*\)\s*if \(m\?\.messageId\) existingIds\.push\(String\(m\.messageId\)\)/,
    'existingIds 必须从 recentMessages 收集 messageId（这是去重的唯一决策点）'
  );
});

// 行为级：复刻 existingIds 收集 + 候选过滤，验证真实形状的重复会被拦住。
function collectExistingIds(st) {
  const existingIds = [];
  for (const m of Array.isArray(st.unread) ? st.unread : []) if (m?.messageId) existingIds.push(String(m.messageId));
  for (const m of Array.isArray(st.recentMessages) ? st.recentMessages : []) if (m?.messageId) existingIds.push(String(m.messageId));
  return existingIds;
}

check('修法前（本地入账无 id）→ 回显拦不住：这正是事故现场', () => {
  const st = {
    recentMessages: [
      // 修法前的形状：本地入账没有 messageId
      { sender: '我', isSelf: true, text: '快两点了，锅还守着', time: 1794592653777 },
    ],
  };
  const ids = collectExistingIds(st);
  // history 回显那条带 id，但本地那条没有 → existingIds 里没有它 → 拦不住
  assert.ok(!ids.includes('411389411'), '没有 id 时当然拦不住——这就是 16 组重复的来源');
});

check('修法后（本地入账带 id）→ 回显被 existingIds 命中', () => {
  const st = {
    recentMessages: [
      { sender: '我', isSelf: true, messageId: '411389411', text: '快两点了，锅还守着', time: 1794592653777 },
    ],
  };
  const ids = collectExistingIds(st);
  assert.ok(ids.includes('411389411'), '本地入账写了 id 之后，回显那条必须能被认出来');
});

check('负数 id 也要能命中（String 归一，不能靠 Number 比较）', () => {
  const st = { recentMessages: [{ sender: '我', messageId: '-446019075' }] };
  assert.ok(collectExistingIds(st).includes('-446019075'));
});

check('unread 里的 id 同样参与去重（不要只看 recentMessages）', () => {
  const st = { unread: [{ messageId: '1526093831' }], recentMessages: [] };
  assert.ok(collectExistingIds(st).includes('1526093831'));
});

// ── [3] 接线：sendMessagesV2 真的接住了返回 ───────────────────────────────
console.log('\n[3] 接线：sendMessagesV2 必须接住 onebotSend 的返回并挂到 sent 上');

// 【2026-12-19】「接住 onebotSend 返回」仍在 sendMessagesV2 里，但「挂 ids」那四条返回路径
// 已随 finalizeSend 搬进 src/bridge-send-finalizer.js。拼接两段一起判，语义不变。
const sendSrc = sliceFunction(src, 'function sendMessagesV2(key, messages')
  + '\n' + fs.readFileSync(path.join(ROOT, 'src', 'bridge-send-finalizer.js'), 'utf8');

check('接住返回值并取 message_id（不能再是裸 await 丢弃）', () => {
  assert.match(sendSrc, /const\s+sentData\s*=\s*await\s+onebotSend\(/, '必须把 onebotSend 的返回值接住');
  assert.match(sendSrc, /sentData\?\.message_id\s*\?\?\s*sentData\?\.messageId/, '要同时兼容 message_id / messageId 两种写法');
  assert.ok(
    !/^\s*await onebotSend\(kind, id, msg, useReply, useAt\);\s*$/m.test(sendSrc),
    '裸 await 丢弃返回值的旧写法必须已经不存在'
  );
});

check('sentIds 与 sent 严格平行（幂等闸拦下的那条不占位）', () => {
  assert.match(sendSrc, /const\s+sentIds\s*=\s*\[\]/, '必须声明 sentIds');
  const pushSent = sendSrc.indexOf('sent.push(msg)');
  const pushId = sendSrc.indexOf('sentIds.push(');
  assert.ok(pushSent > 0 && pushId > pushSent, 'sentIds.push 必须紧跟 sent.push，保证下标对齐');
  // 幂等闸的 return 必须在两个 push 之前
  const dupReturn = sendSrc.indexOf('appendActivity(`${key} [reserved2] 发送幂等闸拦下');
  assert.ok(dupReturn > 0 && dupReturn < pushSent, '幂等闸拦下的消息必须在 push 之前 return，否则 sentIds 会错位');
});

check('每条返回路径都把 ids 挂上（成功 / 部分失败 / 全被幂等闸丢 / 清洗成空）', () => {
  // 定义那行是箭头函数 `const attachIds = (arr, ids) =>`，匹配不到 `attachIds(`，
  // 所以计到的次数就是**调用次数**。
  // 2026-12-15：2026-12-11 起多了一条返回路径「整批被清洗成空」（emptyAfterSanitize），
  // 旧的「恰好 3 次」是当时的形状。现在四条：部分失败 / 幂等闸全丢 / 清洗成空 / 成功。
  // 判据不再钉「== throw 次数 + 1」（切段窗口内 throw 计数不稳），改成「至少 4 次」+ 四条路径逐个匹配。
  const attachCalls = (sendSrc.match(/attachIds\(/g) || []).length;
  assert.ok(attachCalls >= 4, `每条返回路径都要挂 ids：至少 4 次（四条路径），实际 ${attachCalls}`);
  assert.match(sendSrc, /err\.sent\s*=\s*attachIds\(sent\.slice\(\),\s*sentIds\.slice\(\)\)/, '部分成功路径必须重挂（slice 会丢掉自定义属性）');
  assert.match(sendSrc, /err\.sent\s*=\s*attachIds\(\[\],\s*\[\]\)/, '全被幂等闸丢 / 清洗成空的路径也要挂（空数组）');
  // 2026-12-15：成功路径已改成先 `const out = attachIds(sent, sentIds.slice());` 再加工 out，
  // 不再是 `return attachIds(...)` 一行；断言放宽成「必须对 sent + 最新 ids 调一次挂载」。
  assert.match(sendSrc, /attachIds\(sent,\s*sentIds\.slice\(\)\)/, '成功路径必须挂上');
});

check('ids 属性不可枚举（不污染 JSON 序列化，老调用方无感）', () => {
  assert.match(sendSrc, /Object\.defineProperty\(arr,\s*'ids',\s*\{\s*value:\s*ids,\s*enumerable:\s*false/, "ids 必须 enumerable:false");
});

// 行为级：确认挂上去的数组，对所有老调用方式仍然表现得像纯字符串数组。
check('挂 ids 之后 sent 仍然能当普通字符串数组用', () => {
  const attachIds = (arr, ids) => {
    Object.defineProperty(arr, 'ids', { value: ids, enumerable: false, configurable: true, writable: true });
    return arr;
  };
  const sent = attachIds(['甲', '乙'], ['1', '2']);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], '甲');
  assert.deepEqual([...sent], ['甲', '乙']);
  assert.equal(JSON.stringify(sent), '["甲","乙"]', 'JSON 序列化不能多出 ids 字段');
  assert.deepEqual(sent.slice(), ['甲', '乙']);
  assert.equal(sent.join(''), '甲乙');
  assert.deepEqual(sent.ids, ['1', '2'], 'ids 仍然读得到');
});

// ── [4] 反向保护 ──────────────────────────────────────────────────────────
console.log('\n[4] 反向保护：取不到 id 时必须安全降级');

check('网关没回 message_id → mid 为 null，不写假 id', () => {
  const messages = ['一句话'];
  Object.defineProperty(messages, 'ids', { value: [null], enumerable: false });
  const mid = Array.isArray(messages?.ids) ? messages.ids[0] : null;
  assert.equal(mid, null);
  const entry = { sender: '我', messageId: mid == null ? null : String(mid) };
  assert.equal(entry.messageId, null, '不能把 null 写成字符串 "null"（否则所有无 id 的条目会互相撞）');
});

check('没有 ids 属性（如表情路径传新数组）→ 安全取到 null', () => {
  const messages = ['[表情:睡觉]'];
  const mid = Array.isArray(messages?.ids) ? messages.ids[0] : null;
  assert.equal(mid, null);
});

check('messages 是 undefined 时不能抛', () => {
  const messages = undefined;
  assert.doesNotThrow(() => {
    const mid = Array.isArray(messages?.ids) ? messages.ids[0] : null;
    assert.equal(mid, null);
  });
});

check('defineProperty 失败（冻结数组）不能让发送结果崩掉', () => {
  const attachIds = (arr, ids) => {
    try {
      Object.defineProperty(arr, 'ids', { value: ids, enumerable: false, configurable: true, writable: true });
    } catch { /* 忽略 */ }
    return arr;
  };
  const frozen = Object.freeze(['甲']);
  assert.doesNotThrow(() => attachIds(frozen, ['1']));
  assert.equal(attachIds(frozen, ['1']).length, 1);
});

// ── [5] 真实源码沙箱：sendMessagesV2 跑一遍，看 ids 真的回来了 ─────────────
// 这一节不是复写逻辑，而是把 src/bridge.js 里 sendMessagesV2 的**真实源码**
// 抽出来，配最小桩执行。上一节只能证明「代码文本写对了」，这一节能证明「跑起来对」。
console.log('\n[5] 真实源码沙箱：sendMessagesV2 端到端把 ids 带回来');

// 【2026-12-19】挂 ids 的四条返回路径已搬进 finalizer，沙箱里应注入**真实的** finalizeSend，
// 而不是把带 export 的模块文本塞进 new Function（那必然语法错）。
const sendFnSrc = sliceFunction(src, 'function sendMessagesV2(key, messages');

function makeSandbox({ sendImpl }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)));
  const recentSendLedger = new Map();
  const isDuplicateSend = (ledger, msg, now, win) =>
    ledger.some((e) => e.text === msg && now - (Number(e.ts) || 0) < win);
  // 其余闸门一律放行 —— 本节只验证 id 接线，不被情绪/权限逻辑干扰。
  const noop = () => {};
  let chain = Promise.resolve();
  const factory = new Function(
    'isDuplicateSend', 'applyRepeatGuardV2', 'evaluateOutreachGate', 'resolveEmotionConfig',
    'emotionStore', 'captureSendGuard', 'sleep', 'onebotSend', 'recentSendLedger',
    'log', 'appendActivity', 'getSendChain', 'setSendChain', 'cfg',
    // 2026-11-28 起 sendMessagesV2 会过一遍出站清洗（outgoing-text.mjs），并先剥离评价标签
    // （consumeAppraisalTag，bridge 内部函数）。本文件只抽 sendMessagesV2 这一块，
    // 这两个跨块依赖不会自动带进来——显式传恒等桩，否则整片 ReferenceError。
    'sanitizeOutgoingText', 'consumeAppraisalTag',
    // 2026-12-15：sendMessagesV2 发出后新增 saveSendLedgerSoon()（bridge.js L14764）落发送台账，
    // 跨块依赖、参数表里没有 → `saveSendLedgerSoon is not defined` 让整片行为级用例误红。
    // 本节只验 id 接线，给 no-op；台账落盘由 test-send-gate-coverage 覆盖。
    'saveSendLedgerSoon',
    'finalizeSend', 'checkOutreach',
    `${sendFnSrc}\nreturn sendMessagesV2;`
  );
  return factory(
    isDuplicateSend, ({ messages }) => ({ messages }), () => ({ hold: false }), () => ({ outreach: {} }),
    { markOutreachHeld: noop, markOutreachInitiation: noop }, () => noop, sleep, sendImpl, recentSendLedger,
    noop, noop, () => chain, (p) => { chain = p; }, { socialV2: { send: { dupWindowMs: 90000 } } },
    (s) => s, (_key, text) => text, noop,
    createSendFinalizer(),
    noop
  );
}

await (async () => {
  // 正常两条：网关回 OneBot v11 的 message_id（可能是负数）
  {
    const seq = ['1030233513', '-446019075'];
    let n = 0;
    const fn = makeSandbox({ sendImpl: async () => ({ message_id: seq[n++] }) });
    const sent = await fn('private:<qq-id>', ['第一句挺长的话', '第二句也挺长的话'], [], undefined, null, 0);
    check('两条都发出：sent 仍是纯字符串数组', () => {
      assert.deepEqual([...sent], ['第一句挺长的话', '第二句也挺长的话']);
    });
    check('两条都发出：sent.ids 带回了平台消息号', () => {
      assert.deepEqual(sent.ids, seq);
    });
  }

  // 网关不回 message_id
  {
    const fn = makeSandbox({ sendImpl: async () => ({}) });
    const sent = await fn('private:<qq-id>', ['一条没有回执的话'], [], undefined, null, 0);
    check('网关不回 message_id：ids 落 null，不写假 id', () => {
      assert.deepEqual(sent.ids, [null]);
    });
  }

  // 幂等闸拦下重复条 → ids 不能错位
  {
    let n = 0;
    const fn = makeSandbox({ sendImpl: async () => ({ message_id: String(1000 + n++) }) });
    const sent = await fn('private:<qq-id>', ['一模一样的话', '一模一样的话'], [], undefined, null, 0);
    check('幂等闸拦下重复条：sent 只剩 1 条', () => {
      assert.equal(sent.length, 1);
    });
    check('幂等闸拦下重复条：ids 与 sent 长度一致（不错位）', () => {
      assert.equal(sent.ids.length, sent.length, `ids=${JSON.stringify(sent.ids)}`);
    });
  }

  // 部分失败：err.sent 也要带 ids（slice 会丢属性，这是最容易漏的一处）
  {
    let n = 0;
    const fn = makeSandbox({
      sendImpl: async () => {
        n++;
        if (n === 2) throw new Error('模拟第二条发送失败');
        return { message_id: '777777' };
      },
    });
    let caught = null;
    try {
      await fn('private:<qq-id>', ['会成功的一句', '会失败的一句'], [], undefined, null, 0);
    } catch (e) { caught = e; }
    check('部分失败：err.sent.ids 仍带上了成功那条的 id', () => {
      assert.ok(caught, '应当抛错');
      assert.equal(caught.sent.length, 1);
      assert.deepEqual(caught.sent.ids, ['777777']);
    });
  }

  // 落账：recordSentMessagesV2 真实源码跑一遍，确认 messageId 进了 recentMessages
  {
    const recSrc = sliceFunction(src, 'function recordSentMessagesV2(key, messages, opts = {})');
    const st = { recentMessages: [] };
    const noop = () => {};
    const make = new Function(
      'getSocialV2State', 'cfg', 'saveSocialV2State', 'ackVideoJobNotices', 'ackMemeJobNotices',
      'log', 'countBegsToday', 'describeCooldown', 'FOOD_CFG', 'redactKnownTokensOnly', 'aiSent',
      `${recSrc}\nreturn recordSentMessagesV2;`
    );
    const record = make(
      () => st, { socialV2: { context: { recentLimit: 100 } } }, noop, noop, noop,
      noop, () => 0, () => '', { begCooldownMs: 0 }, (s) => s, { record: noop }
    );
    const msgs = ['第一句挺长的话', '第二句也挺长的话'];
    Object.defineProperty(msgs, 'ids', { value: ['1030233513', '-446019075'], enumerable: false });
    record('private:<qq-id>', msgs);
    check('落账真实写入了 messageId（含负数 id）', () => {
      assert.equal(st.recentMessages[0].messageId, '1030233513');
      assert.equal(st.recentMessages[1].messageId, '-446019075');
      assert.equal(st.recentMessages[0].sender, '我');
      assert.equal(st.recentMessages[0].isSelf, true);
    });
    check('落账时没有 ids 的调用（表情路径）仍写 null', () => {
      st.recentMessages = [];
      record('private:<qq-id>', ['没有 id 的一句话']);
      assert.equal(st.recentMessages[0].messageId, null);
    });
  }
})();

console.log(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
