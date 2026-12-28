// batch30：10 个 72~89 行的发送/恢复/研究类工厂，覆盖 5~7%。
import assert from 'node:assert/strict';
import path from 'node:path';

import { createDeliverGeneratedImageV2 } from '../src/bridge-deliver-generated-image-v2.js';
import { createRebuildInFlightCollector } from '../src/bridge-rebuild-in-flight-collector.js';
import { createKickMindWebSearch } from '../src/bridge-kick-mind-web-search.js';
import { createHandlePendingAnswer } from '../src/bridge-handle-pending-answer.js';
import { createSendGeneratedImageV2 } from '../src/bridge-send-generated-image-v2.js';
import { createMaybeRotateBeforeCompaction } from '../src/bridge-maybe-rotate-before-compaction.js';
import { createSendMemeV2 } from '../src/bridge-send-meme-v2.js';
import { createSendPhotoFileV2 } from '../src/bridge-send-photo-file-v2.js';
import { createIsConversationBusyV2 } from '../src/bridge-is-conversation-busy-v2.js';
import { createRunSlangResearchBatch } from '../src/bridge-run-slang-research-batch.js';

let n = 0;
const ok = (label) => { n += 1; console.log(`  ✓ ${label}`); };
const tick = () => new Promise((r) => setImmediate(r));

const newChain = () => {
  let chain = Promise.resolve();
  return { getSendChain: () => chain, setSendChain: (p) => { chain = p; } };
};
const okFetch = (data = { message_id: 'm-1' }) => async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data }) });

// 1) deliver-generated-image-v2
{
  const mk = (o = {}) => {
    const st = o.st ?? {
      sendTimes: [], recentMessages: [], wakeTurn: { sent: 2 }, wakeConfig: {},
      preSleepWaitSatisfiedAt: 5, preSleepWaitObservedAt: 5, preSleepWaitAccumMs: 5,
    };
    const calls = [];
    const fn = createDeliverGeneratedImageV2({
      shouldBlockSilentReply: () => o.silent === true,
      groupBudgetSendError: () => o.budget ?? '',
      getSocialV2State: () => st,
      sendGeneratedImageV2: async (key, id, opt) => { if (o.sendThrows) throw new Error('发图炸了'); calls.push({ key, id, opt }); return { messageId: 42 }; },
      saveSocialV2State: () => calls.push('save'),
      scheduleReplyCheckV2: (k) => calls.push(`reply:${k}`),
      cfg: o.cfg ?? { socialV2: { send: {}, context: { recentLimit: 2 } } },
    });
    return { fn, st, calls };
  };
  await assert.rejects(() => mk().fn('bad', 1), /key 格式应为 group:群号 或 private:QQ号/);
  await assert.rejects(() => mk({ silent: true }).fn('group:1', 1), /静默模式已开启/);
  await assert.rejects(() => mk({ budget: '群里今天发太多了' }).fn('group:1', 1), /群里今天发太多了/);
  // 频率闸：一分钟内已经 2 条，上限 2
  const now = Date.now();
  const limited = mk({ cfg: { socialV2: { send: { maxSendPerMinute: 2 }, context: {} } }, st: {
    sendTimes: [now - 1000, now - 2000], recentMessages: [], wakeTurn: {}, wakeConfig: {},
  } });
  await assert.rejects(() => limited.fn('group:1', 1), (e) => e.statusCode === 429 && /发送频率超限/.test(e.message));
  const hourly = mk({ cfg: { socialV2: { send: { maxSendPerHour: 1 }, context: {} } }, st: {
    sendTimes: [now - 5000], recentMessages: [], wakeTurn: {}, wakeConfig: {},
  } });
  await assert.rejects(() => hourly.fn('group:1', 1), /发送频率超限/);
  // 成功路径
  const a = mk({ cfg: { socialV2: { context: { recentLimit: 2 } } } });
  a.st.recentMessages = [{ messageId: 'old1' }, { messageId: 'old2' }, { messageId: 'old3' }];
  const sent = await a.fn('group:1', 9, { replyToMessageId: 'm0' });
  assert.equal(sent.messageId, 42);
  assert.deepEqual(a.calls[0], { key: 'group:1', id: 9, opt: { replyToMessageId: 'm0' } });
  assert.equal(a.st.sendTimes.length, 1);
  assert.equal(a.st.recentMessages.length, 2, '按 recentLimit 裁掉老消息');
  assert.equal(a.st.recentMessages.at(-1).text, '[图片:AI生成]');
  assert.equal(a.st.recentMessages.at(-1).isSelf, true);
  assert.equal(a.st.recentMessages.at(-1).messageId, '42');
  assert.equal(a.st.lastAiReplyAt, a.st.sendTimes[0], '发图也算说过话');
  assert.equal(a.st.wakeTurn.sent, 3, 'wakeTurn.sent 也要 +1');
  assert.equal(a.st.wakeConfig.noActionCount, 0);
  assert.equal(a.st.preSleepWaitSatisfiedAt, 0);
  assert.deepEqual(a.calls.slice(1), ['save', 'reply:group:1']);
  // sendTimes 上限 500
  const cap = mk();
  cap.st.sendTimes = new Array(500).fill(now - 59000);
  await cap.fn('group:1', 1);
  assert.equal(cap.st.sendTimes.length, 500, '最多留 500 条时间戳');
  // 发送失败：把刚塞进去的时间戳撤掉再抛
  const b = mk({ sendThrows: true });
  await assert.rejects(() => b.fn('group:1', 1), /发图炸了/);
  assert.equal(b.st.sendTimes.length, 0, '失败不占频率额度');
  assert.equal(b.calls.at(-1), 'save', '失败也要落盘');
  // 幂等：窗口内同一张图第二次不重发包，返回 dedup 标记
  const d = mk();
  const r1 = await d.fn('private:<qq-id>', 'img-dup-1');
  const r2 = await d.fn('private:<qq-id>', 'img-dup-1');
  assert.equal(d.calls.filter((c) => c.id === 'img-dup-1').length, 1, '同一图只真发一次');
  assert.ok(r1 && !r1.dedup, '第一次不命中幂等');
  assert.equal(r2.dedup, true, '第二次命中幂等');
  assert.equal(d.st.recentImages.length, 1, '成功记账一枚 imageId');
  // 并发同图：在途锁保证只真发一次
  const c = mk();
  const [cr1, cr2] = await Promise.all([
    c.fn('private:<qq-id>', 'img-flight-1'),
    c.fn('private:<qq-id>', 'img-flight-1'),
  ]);
  assert.equal(c.calls.filter((x) => x.id === 'img-flight-1').length, 1, '并发同图只发一次');
  assert.ok(cr1.messageId === 42 && cr2.messageId === 42, '两个调用都拿到首次结果');
  // 跨会话隔离：不同 key 同 imageId 并发，在途锁按会话分开，各发一次
  const c2 = mk();
  const [g1, g2] = await Promise.all([
    c2.fn('private:111', 'img-flight-2'),
    c2.fn('private:222', 'img-flight-2'),
  ]);
  assert.equal(c2.calls.filter((x) => x.id === 'img-flight-2').length, 2, '不同会话同图各发一次，锁不跨会话复用');
  assert.ok(g1.messageId === 42 && g2.messageId === 42, '两个会话各自拿到结果');
  ok('deliver-generated-image-v2：静默/群预算/频率三道闸、成功记账并清 preSleep、失败回滚时间戳、同图幂等、并发在途锁');
}

// 2) rebuild-in-flight-collector
{
  const mk = (o = {}) => {
    const pushed = [];
    const collectors = new Map(o.collectors ?? []);
    const restored = new Set(o.restored ?? []);
    const starts = new Map(o.starts ?? []);
    const logs = [];
    const fn = createRebuildInFlightCollector({
      createTurnCollector: () => ({ push: (e) => pushed.push(e) }),
      collectors,
      log: (m) => logs.push(m),
      visionWorkerSessionId: 'vision-worker',
      restoredDeliveredTurns: restored,
      v2TurnStartAt: starts,
      aiSent: { lastSentAt: (k) => (o.lastSent ?? 0) },
      getSlangLearnerSessionId: () => 'slang-worker',
      getState: () => ({ sessions: o.sessions ?? { 'group:1': 'sid-1' } }),
    });
    return { fn, pushed, collectors, restored, starts, logs };
  };
  mk().fn('sid-1', []);
  mk().fn('sid-1', null);
  // 退役会话不恢复
  const dead = mk();
  dead.fn('sid-old', [{ type: 'turn/start', data: { turn: 1 } }]);
  assert.equal(dead.collectors.size, 0);
  // 全结束 → 不恢复
  const closed = mk();
  closed.fn('sid-1', [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
  ]);
  assert.equal(closed.collectors.size, 0);
  // 未结束回合：只回放该回合的 start/assistant
  const a = mk();
  a.fn('sid-1', [
    { type: 'turn/start', data: { turn: 7 }, time: 1000 },
    { type: 'assistant/message', data: { turn: 7 }, content: 'a' },
    { type: 'assistant/message', data: { turn: 8 }, content: 'b' },
    { type: 'turn/start', data: { turn: 9 }, time: 5000 },
    { type: 'turn/end', data: { turn: 9 } },
    { type: 'tool/call', data: { turn: 7 } },
  ]);
  assert.equal(a.collectors.size, 1);
  assert.equal(a.pushed.length, 2, '只回放未结束回合的 start + assistant');
  assert.equal(typeof a.starts.get('sid-1'), 'number', '回合起点缺失时补「现在」，别让租约无从生效');
  assert.match(a.logs.at(-1), /重连后恢复了进行中的回合（sid-1，turn 7）/);
  // 所有回合都结束（open 为空）→ 早退
  const allEnded = mk();
  allEnded.fn('sid-1', [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'turn/end', data: { turn: 2 } },
  ]);
  assert.equal(allEnded.collectors.size, 0);
  // 断线前已开过口：记进 restoredDeliveredTurns，不重投
  const delivered = mk({ lastSent: 2000 });
  delivered.fn('sid-1', [{ type: 'turn/start', data: { turn: 3 }, time: 1000 }]);
  assert.equal(delivered.restored.has('sid-1:3'), true);
  assert.match(delivered.logs.find((m) => /已开过口/.test(m)), /重连恢复的在途回合断线前已开过口（sid-1，turn 3）/);
  // 没有起始时间（time 缺失）→ 不猜，不标 delivered
  const noTime = mk({ lastSent: 2000 });
  noTime.fn('sid-1', [{ type: 'turn/start', data: { turn: 4 } }]);
  assert.equal(noTime.restored.size, 0);
  // 起点没记录时补上「现在」
  assert.equal(typeof noTime.starts.get('sid-1'), 'number');
  // 已有起点不覆盖
  const keep = mk({ starts: [['sid-1', 111]] });
  keep.fn('sid-1', [{ type: 'turn/start', data: { turn: 5 } }]);
  assert.equal(keep.starts.get('sid-1'), 111);
  // 后台工作者会话：不在映射里也恢复，但不算 delivered（拿不到 key）
  const worker = mk({ sessions: { 'group:1': 'sid-1' }, lastSent: 999999 });
  worker.fn('vision-worker', [{ type: 'turn/start', data: { turn: 6 }, time: 1 }]);
  assert.equal(worker.collectors.has('vision-worker'), true);
  assert.equal(worker.restored.size, 0, '工作者会话没有会话 key，不判已开口');
  // 已恢复 400 条就先清空，防止无限长
  const overflow = mk({ sessions: { 'group:1': 'sid-1' }, lastSent: 2000 });
  for (let i = 0; i < 401; i += 1) overflow.restored.add(`x:${i}`);
  overflow.fn('sid-1', [{ type: 'turn/start', data: { turn: 11 }, time: 1000 }]);
  assert.equal(overflow.restored.size, 1, '超过 400 条先清空再记');
  ok('rebuild-in-flight-collector：只救活着的会话、只回放未结束回合、断线前已开口的不重投、起点缺失补现在');
}

// 3) kick-mind-web-search
{
  const mk = (o = {}) => {
    const logs = [];
    const planted = [];
    let pending = o.pending ?? null;
    const fn = createKickMindWebSearch({
      resolveMindConfig: () => {
        if (o.cfgThrows) throw new Error('配置坏了');
        return { webSearch: { enabled: o.enabled !== false, snippetMaxChars: 200 } };
      },
      log: (m) => logs.push(m),
      webSearch: (subject, opt) => {
        if (o.searchThrows) return Promise.reject(new Error('网络断了'));
        return Promise.resolve({ results: [{ text: subject, domain: 'x.com' }], opt });
      },
      pickWebSnippet: () => o.picked ?? { ok: true, text: '查到的东西', domain: 'x.com', confidence: 'multi' },
      pickStudySeed: () => { if (o.seed) planted.push(o.seed); return o.seed ?? null; },
      cfg: { socialV2: { curiosity: { guard: { requireMultiSource: true } } } },
      mindStore: {
        pendingWebSearch: () => pending,
        seedStudyQuestion: (key, seed) => { if (o.seedFails) return ''; pending = o.plantedText ?? '自生题'; return pending; },
        recordWebAnswer: (key, subject, text, mcfg, at, meta) => { if (o.saveFails) return false; planted.push({ key, subject, text, meta }); return true; },
      },
      PRIVATE_SUBJECT_RE: /^(我叫|我的钱包)/,
      ROOT: 'D:/root',
    });
    return { fn, logs, planted };
  };
  assert.equal(mk({ cfgThrows: true }).fn('private:1'), null, '配置解析抛错也返回 null');
  assert.equal(mk({ enabled: false }).fn('private:1'), null);
  assert.equal(mk().fn('group:1'), null, '群里不查资料');
  assert.equal(mk().fn('', 'x'), null);
  // 题库空 → 自生一题
  const seeded = mk({ seed: '量子力学' });
  assert.equal(seeded.fn('private:1'), '自生题');
  assert.match(seeded.logs[0], /\[求知\] private:1 题库空，自生一道：「自生题」/);
  await tick(); await tick();
  // 种不出来就返回 null
  const seedFail = mk({ seed: '词', seedFails: true });
  assert.equal(seedFail.fn('private:1'), null);
  // 疑似隐私词跳过
  const privacy = mk({ pending: '我叫魏衍喆' });
  assert.equal(privacy.fn('private:1'), null);
  assert.match(privacy.logs.at(-1), /跳过疑似隐私\/个人信息词：「我叫魏衍喆」/);
  // 正常查到：多源印证
  const good = mk({ pending: '可控核聚变' });
  assert.equal(good.fn('private:1', '入站'), '可控核聚变');
  assert.match(good.logs[0], /\[求知\] private:1 入站：自己去查「可控核聚变」/);
  await tick(); await tick();
  assert.equal(good.planted.some((p) => p.subject === '可控核聚变'), true, '查到的结果入心念层');
  assert.match(good.logs.at(-1), /查到「可控核聚变」（多源印证｜x\.com）/);
  // 单源未印证 → 不入库但要留痕
  const single = mk({ pending: '某个词', picked: { ok: false, dropped: [], confidence: 'single' } });
  single.fn('private:1');
  await tick(); await tick();
  assert.match(single.logs.at(-1), /单源未印证，未入库：「某个词」/);
  // 有可疑来源 → 打丢弃原因
  const dropped = mk({ pending: '某个词', picked: { ok: false, dropped: [{ reason: '像指令注入' }, { reason: '广告' }] } });
  dropped.fn('private:1');
  await tick(); await tick();
  assert.match(dropped.logs.at(-1), /丢弃可疑搜索结果：像指令注入、广告/);
  // 入库失败静默
  const saveFail = mk({ pending: '词', saveFails: true });
  saveFail.fn('private:1');
  await tick(); await tick();
  assert.equal(saveFail.logs.length, 1, '入库失败不再多打日志');
  // 搜索 promise 抛错被吞掉
  const netErr = mk({ pending: '词', searchThrows: true });
  netErr.fn('private:1');
  await tick(); await tick();
  assert.equal(netErr.planted.length, 0);
  ok('kick-mind-web-search：群聊不查、题库空自生题、隐私词拦截、单源不入库、可疑来源打原因');
}

// 4) handle-pending-answer
{
  const mk = (o = {}) => {
    const logs = [];
    const sent = [];
    const pending = o.pending ?? new Map();
    const fn = createHandlePendingAnswer({
      log: (...a) => logs.push(a.map(String).join(' ')),
      sendToQQ: async (k, m) => { sent.push({ k, m }); if (o.sendThrows) throw new Error('发不出去'); },
      api: { respond: async (body) => { if (o.respondThrows) throw new Error('回执失败'); return { ok: true, body }; } },
      APPROVE_WORDS: ['通过', '同意'],
      REJECT_WORDS: ['拒绝', '不行'],
      getPending: () => pending,
    });
    return { fn, logs, sent, pending };
  };
  const question = {
    kind: 'question', clientId: 'c1', eventId: 'e1',
    questions: [
      { id: 'q1', options: [{ label: ' 北京 ' }, { label: '上海' }] },
      { id: 'q2', options: [] },
    ],
  };
  const a = mk({ pending: new Map([['group:1', question]]) });
  await a.fn(question, ' 北京 ', 'group:1');
  assert.equal(a.pending.has('group:1'), false, '回执成功才摘挂起');
  assert.match(a.logs.at(-1), /已回答提问 \(group:1\):/);
  // 选项没命中 → 走 custom 原文
  const b = mk({ pending: new Map([['group:1', question]]) });
  await b.fn(question, '我自己写的', 'group:1');
  assert.equal(b.pending.has('group:1'), false);
  // 回执失败：保留挂起并回一条提示
  const c = mk({ pending: new Map([['group:1', question]]), respondThrows: true });
  await c.fn(question, '北京', 'group:1');
  assert.equal(c.pending.has('group:1'), true, '失败要保留挂起好重试');
  assert.deepEqual(c.sent.at(-1), { k: 'group:1', m: '⚠️ 回答提交失败，请再回复一次。' });
  // 期间被新请求覆盖：不能误删新的
  const newer = { kind: 'question', clientId: 'c9', eventId: 'e9', questions: [] };
  const d = mk({ pending: new Map([['group:1', newer]]) });
  await d.fn(question, '北京', 'group:1');
  assert.equal(d.pending.get('group:1'), newer, '只删自己那一个挂起');
  // 审批：非管理员直接拒
  const approval = { kind: 'approval', clientId: 'c2', eventId: 'e2' };
  const e = mk({ pending: new Map([['group:1', approval]]) });
  await e.fn(approval, '通过', 'group:1', false);
  assert.deepEqual(e.sent.at(-1), { k: 'group:1', m: '审批仅管理员可操作' });
  assert.equal(e.pending.has('group:1'), true);
  // 词不认
  const f = mk({ pending: new Map([['group:1', approval]]) });
  await f.fn(approval, '随便吧', 'group:1', true);
  assert.match(f.sent.at(-1).m, /请回复「通过」或「拒绝」/);
  // 通过
  const g = mk({ pending: new Map([['group:1', approval]]) });
  await g.fn(approval, ' 同意 ', 'group:1', true);
  assert.match(g.sent.at(-1).m, /✅ 已通过审批/);
  assert.equal(g.pending.has('group:1'), false);
  assert.match(g.logs.at(-1), /已处理审批 \(group:1\): allowed-once/);
  // 拒绝
  const h = mk({ pending: new Map([['group:1', approval]]) });
  await h.fn(approval, '不行', 'group:1', true);
  assert.match(h.sent.at(-1).m, /❌ 已拒绝审批/);
  // 审批回执失败
  const i = mk({ pending: new Map([['group:1', approval]]), respondThrows: true });
  await i.fn(approval, '通过', 'group:1', true);
  assert.equal(i.pending.has('group:1'), true);
  assert.match(i.sent.at(-1).m, /⚠️ 审批回执提交失败/);
  // 未知类型什么都不做
  const j = mk();
  await j.fn({ kind: 'other' }, 'x', 'group:1');
  assert.equal(j.sent.length, 0);
  ok('handle-pending-answer：选项命中/自定义原文、失败保留挂起、只删自己那一个、审批仅管理员');
}

// 5) send-generated-image-v2
{
  const realFetch = globalThis.fetch;
  const mk = (o = {}) => {
    const store = new Map(o.store ?? [['9', { key: 'group:1', file: 'D:/img/9.png', prompt: '一只猫' }]]);
    const { getSendChain, setSendChain } = newChain();
    const calls = [];
    const fn = createSendGeneratedImageV2({
      fs: { readFileSync: (p) => { if (o.readThrows) throw new Error('没了'); return o.buffer ?? Buffer.from('png-bytes'); } },
      randInt: () => 0,
      ensureGeneratedIndexLoaded: () => { calls.push('load'); },
      assertGroupSpeakable: async (kind, id) => { calls.push(`speak:${kind}:${id}`); if (o.blocked) throw new Error('本群禁言'); },
      captureSendGuard: () => () => { if (o.guardThrows) throw new Error('风控挡住'); },
      generatedImageStore: { get: (id) => store.get(id) },
      GENERATED_IMAGE_MAX_BYTES: o.maxBytes ?? 1024,
      cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000/' } },
      setSendChain,
      getSendChain,
      sleep: async () => {},
    });
    return { fn, calls };
  };
  globalThis.fetch = okFetch({ message_id: 'mid-1' });
  try {
    await assert.rejects(() => mk().fn('group:1', '404'), /找不到这张生成图/);
    await assert.rejects(() => mk().fn('group:2', '9'), /不是本会话生成的/);
    await assert.rejects(() => mk({ readThrows: true }).fn('group:1', '9'), /生成图文件已丢失/);
    await assert.rejects(() => mk({ maxBytes: 2 }).fn('group:1', '9'), /超过 20MB/);
    await assert.rejects(() => mk().fn('group:1', '9', { replyToMessageId: '0' }), /必须是非零整数/);
    const a = mk();
    const r = await a.fn('group:1', '9', { replyToMessageId: '-123' });
    assert.deepEqual(r, { messageId: 'mid-1', prompt: '一只猫', file: 'D:/img/9.png' }, 'file 一并返回给换头像用');
    assert.deepEqual(a.calls, ['load', 'speak:group:1']);
    // 私聊走 send_private_msg，且带 accessToken 才加 Authorization
    let seenUrl = ''; let seenInit = null;
    globalThis.fetch = async (url, init) => { seenUrl = url; seenInit = init; return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 7 } }) }; };
    const priv = mk({ store: [['9', { key: 'private:5', file: 'D:/img/9.png', prompt: '' }]] });
    assert.equal((await priv.fn('private:5', '9')).messageId, 7);
    assert.match(seenUrl, /\/send_private_msg$/);
    assert.equal(seenInit.headers.authorization, undefined);
    // OneBot 报错要带 426 提示
    globalThis.fetch = async () => ({ ok: false, status: 426, json: async () => ({ status: 'failed', retcode: 100 }) });
    await assert.rejects(() => mk().fn('group:1', '9'), /HTTP 426：snowluma\.httpUrl 可能指向了 WebSocket 端口/);
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: 'failed', wording: '被禁言', retcode: 100 }) });
    await assert.rejects(() => mk().fn('group:1', '9'), /OneBot send_group_msg 失败: 被禁言/);
    globalThis.fetch = async () => { throw new Error('连接被拒'); };
    await assert.rejects(() => mk().fn('group:1', '9'), /连接被拒/);
    // 风控闸门抛错
    globalThis.fetch = okFetch();
    await assert.rejects(() => mk({ guardThrows: true }).fn('group:1', '9'), /风控挡住/);
    await assert.rejects(() => mk({ blocked: true }).fn('group:1', '9'), /本群禁言/);
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('send-generated-image-v2：文件/大小/会话/回复 id 四道校验、私聊私发、426 给排错提示');
}

// 6) maybe-rotate-before-compaction
{
  const mk = (o = {}) => {
    const pending = new Set(o.pending ?? []);
    const rotated = new Map(o.rotated ?? []);
    const retries = new Map(o.retries ?? []);
    const throttled = [];
    const scheduled = [];
    const fn = createMaybeRotateBeforeCompaction({
      pendingRotateOnTurnStart: pending,
      logThrottled: (k, ms, m) => throttled.push({ k, ms, m }),
      compactionRotatedAt: rotated,
      compactionGuardCfg: () => o.guard ?? { enabled: true, includePrivate: true, minContext: 80000, ratio: 0.95, minIntervalMs: 60000 },
      currentContextTokens: () => o.ctx ?? 100000,
      chainContextRoom: () => o.room ?? { maxWin: 200000, total: 3, fit: 3 },
      scheduleSessionRotateBeforeCompaction: (k, sid, msg) => scheduled.push({ k, sid, msg }),
      chainPolicy: () => ({ contextPreferRatio: 1.3 }),
      compactionTriggerTokens: () => o.trigger ?? 98000,
      reverse: { get: (sid) => (o.noKey ? null : (o.key ?? `group:${sid}`)) },
      emptyTurnRetryCount: retries,
      HARD_ROTATE_MIN_GAP_MS: 120000,
    });
    return { fn, pending, rotated, throttled, scheduled };
  };
  assert.equal(mk({ guard: { enabled: false } }).fn('1'), false);
  assert.equal(mk({ noKey: true }).fn('1'), false);
  assert.equal(mk({ guard: { enabled: true, includePrivate: false }, key: 'private:5' }).fn('5'), false, '不开私聊就只管群');
  assert.equal(mk({ guard: { enabled: true, includePrivate: false }, key: 'weird:9' }).fn('9'), false, '未知场所键不当群聊');
  assert.equal(mk({ ctx: 1000 }).fn('1'), false, '没到最低上下文不管');
  // 刚投过零发送纠偏 → 延后一轮
  const hold = mk({ retries: [['group:1', 1]] });
  assert.equal(hold.fn('1'), false);
  assert.equal(hold.pending.has('group:1'), true);
  assert.equal(hold.throttled[0].k, 'compact-hold-retry:group:1');
  assert.equal(hold.throttled[0].ms, 300000);
  assert.match(hold.throttled[0].m, /先让它在当前本子上跑完（延后一轮，不做废）/);
  // 硬上限：整链只剩一档 → 无视冷却
  const hard = mk({ room: { maxWin: 131000, total: 3, fit: 1 } });
  assert.equal(hard.fn('1'), true);
  assert.equal(typeof hard.rotated.get('group:1'), 'number');
  assert.match(hard.scheduled[0].msg, /压缩规避·硬上限/);
  assert.match(hard.scheduled[0].msg, /链上 3 档只剩 1 档装得下/);
  // 硬上限冷却内不重复换
  const hardCool = mk({ room: { maxWin: 131000, total: 3, fit: 1 }, rotated: [['group:1', Date.now() - 1000]] });
  assert.equal(hardCool.fn('1'), false);
  // 只有一档链上（total<2）不算冗余归零，走常规触发点判定
  const oneTier = mk({ room: { maxWin: 131000, total: 1, fit: 1 }, ctx: 1000 });
  assert.equal(oneTier.fn('1'), false);
  // 读不到压缩触发点 → 不管
  const noTrigger = mk({ trigger: 0 });
  assert.equal(noTrigger.fn('1'), false);
  // 未到触发点 95%
  const below = mk({ ctx: 90000, trigger: 98000 });
  assert.equal(below.fn('1'), false, '90000 < 93100');
  // 到点换本子
  const rot = mk({ ctx: 95000, trigger: 98000 });
  assert.equal(rot.fn('1'), true);
  assert.match(rot.scheduled[0].msg, /已到 DSH 触发点 98K 的 95%/);
  assert.match(rot.scheduled[0].msg, /不让它去调 20-30 秒的免费摘要模型/);
  // 私聊单独一档：private: 走 ratioPrivate，群聊走 ratio。ratioPrivate=1.2 阈值 117.6K，
  // 110K 还没到；若误用 ratio=0.9（阈值 88.2K）就会误判成到点。
  const privTier = mk({ guard: { enabled: true, includePrivate: true, minContext: 80000, ratio: 0.9, ratioPrivate: 1.2, minIntervalMs: 60000 }, key: 'private:5', ctx: 110000, trigger: 98000 });
  assert.equal(privTier.fn('5'), false, '私聊走 ratioPrivate=1.2，110K < 117.6K 不换本子');
  assert.equal(privTier.scheduled.length, 0, '私聊未到阈值不得排换本子');
  // 正向对照：私聊过 ratioPrivate 阈值 117.6K，应排一次换本子
  const privOver = mk({ guard: { enabled: true, includePrivate: true, minContext: 80000, ratio: 0.9, ratioPrivate: 1.2, minIntervalMs: 60000 }, key: 'private:5', ctx: 120000, trigger: 98000 });
  assert.equal(privOver.fn('5'), true, '私聊过 117.6K 阈值应换本子');
  assert.equal(privOver.scheduled.length, 1, '私聊超阈值排一次换本子');
  // 刚换过（冷却内）不重复
  const cool = mk({ ctx: 95000, rotated: [['group:1', Date.now() - 1000]] });
  assert.equal(cool.fn('1'), false);
  // 内部异常吞掉
  const fn2 = createMaybeRotateBeforeCompaction({ ...{}, ...{
    pendingRotateOnTurnStart: new Set(),
    logThrottled: () => {},
    compactionRotatedAt: new Map(),
    compactionGuardCfg: () => { throw new Error('配置炸'); },
    currentContextTokens: () => 1,
    chainContextRoom: () => ({}),
    scheduleSessionRotateBeforeCompaction: () => {},
    chainPolicy: () => ({}),
    compactionTriggerTokens: () => 0,
    reverse: { get: () => 'group:1' },
    emptyTurnRetryCount: new Map(),
    HARD_ROTATE_MIN_GAP_MS: 1,
  } });
  assert.equal(fn2('1'), false, '任何异常都当不换');
  // 私聊（includePrivate 默认 false 的守卫）也走一遍正常换本子
  const priv = mk({ guard: { enabled: true, includePrivate: true, minContext: 80000, ratio: 0.95, minIntervalMs: 60000 }, ctx: 95000 });
  priv.fn('5');
  ok('maybe-rotate-before-compaction：纠偏重投时延后一轮、整链只剩一档无视冷却、到点先换本子');
}

// 7) send-meme-v2
{
  const realFetch = globalThis.fetch;
  const mk = (o = {}) => {
    const { getSendChain, setSendChain } = newChain();
    const used = [];
    const fn = createSendMemeV2({
      fs: { readFileSync: () => { if (o.readThrows) throw new Error('没了'); return o.buffer ?? Buffer.from('gif'); } },
      randInt: () => 0,
      memeEnabled: () => o.enabled !== false,
      loadMemeIndex: () => ({ memes: [{ id: 'M1', rel: 'a.gif' }, { id: 'M2', rel: 'b.gif' }] }),
      resolveMemeFile: (rel) => (o.noFile ? null : `D:/memes/${rel}`),
      assertGroupSpeakable: async () => {},
      captureSendGuard: () => () => {},
      rememberMemeUsed: (id) => used.push(id),
      memePublicView: (m, mark) => ({ id: m.id, rel: m.rel, mark }),
      cfg: { socialV2: { memes: { maxBytes: o.maxBytes ?? 1024 } } },
      setSendChain,
      getSendChain,
      sleep: async () => {},
    });
    return { fn, used };
  };
  globalThis.fetch = okFetch({ message_id: 'mm-1' });
  try {
    await assert.rejects(() => mk({ enabled: false }).fn('group:1', 'M1'), /本地表情库已关闭/);
    await assert.rejects(() => mk().fn('group:1', '   '), /memeId 不能为空/);
    await assert.rejects(() => mk().fn('group:1', 'NOPE'), /找不到表情 NOPE/);
    await assert.rejects(() => mk({ noFile: true }).fn('group:1', 'M1'), /表情文件不可用/);
    await assert.rejects(() => mk({ readThrows: true }).fn('group:1', 'M1'), /表情文件读取失败/);
    await assert.rejects(() => mk({ maxBytes: 1 }).fn('group:1', 'M1'), /超过 0MB 上限/, '体积上限按 MB 报');
    await assert.rejects(() => mk().fn('group:1', 'M1', { replyToMessageId: '1.5' }), /必须是非零整数/);
    const a = mk();
    const r = await a.fn('group:1', 'M1', { replyToMessageId: '77' });
    assert.equal(r.messageId, 'mm-1');
    assert.deepEqual(r.meme, { id: 'M1', rel: 'a.gif', mark: true });
    assert.deepEqual(a.used, ['M1'], '发出去才记「用过了」');
    // 按 rel 也能命中
    assert.equal((await mk().fn('group:1', 'b.gif')).meme.id, 'M2');
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: 'failed', retcode: 1200 }) });
    await assert.rejects(() => mk().fn('group:1', 'M1'), /OneBot send_group_msg 失败: 1200/);
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: {} }) });
    assert.equal((await mk().fn('group:1', 'M1')).messageId, null, '没有 message_id 就回 null');
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('send-meme-v2：开关/空 id/找不到/文件不可用/超体积/坏回复 id 全拦、发成功才记用过');
}

// 8) send-photo-file-v2
{
  const realFetch = globalThis.fetch;
  const realpath = (p) => path.resolve(p);
  const mk = (o = {}) => {
    const { getSendChain, setSendChain } = newChain();
    const fn = createSendPhotoFileV2({
      path,
      fs: {
        realpathSync: (p) => {
          if (o.realThrows) throw new Error('ENOENT');
          return realpath(p);
        },
        statSync: () => (o.stat ?? { isFile: () => true, size: 5 }),
        readFileSync: () => o.buffer ?? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]),
      },
      randInt: () => 0,
      shouldBlockSilentReply: () => o.silent === true,
      groupBudgetSendError: () => o.budget ?? '',
      assertGroupSpeakable: async () => { if (o.blocked) throw new Error('本群禁言'); },
      captureSendGuard: () => () => {},
      ALBUM_OUT_DIR: 'D:/bridge/album-out',
      cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000', accessToken: 'tk' } },
      setSendChain,
      getSendChain,
      sleep: async () => {},
    });
    return fn;
  };
  globalThis.fetch = okFetch({ message_id: 5 });
  try {
    await assert.rejects(() => mk()('bad', 'x.png'), /key 格式应为/);
    await assert.rejects(() => mk({ silent: true })('group:1', 'x.png'), /静默模式已开启/);
    await assert.rejects(() => mk({ budget: '群预算用完' })('group:1', 'x.png'), /群预算用完/);
    await assert.rejects(() => mk({ realThrows: true })('group:1', 'x.png'), /相册文件不存在/);
    await assert.rejects(() => mk()('group:1', 'D:/outside/x.png'), /只允许发 album-out 里导出的相册图/);
    await assert.rejects(() => mk({ stat: { isFile: () => true, size: 0 } })('group:1', 'D:/bridge/album-out/a.png'), /8MB 以内/);
    await assert.rejects(() => mk({ stat: { isFile: () => true, size: 9 * 1024 * 1024 } })('group:1', 'D:/bridge/album-out/a.png'), /8MB 以内/);
    await assert.rejects(() => mk({ stat: { isFile: () => false, size: 5 } })('group:1', 'D:/bridge/album-out/a.png'), /8MB 以内/);
    await assert.rejects(() => mk({ buffer: Buffer.from('not an image') })('group:1', 'D:/bridge/album-out/a.png'), /只认 png\/jpg\/gif\/webp/);
    // 四种魔数都能过
    for (const magic of [
      [0x89, 0x50], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46],
      [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57],
    ]) {
      const buf = Buffer.alloc(12);
      magic.forEach((b, i) => { buf[i] = b; });
      assert.equal((await mk({ buffer: buf })('group:1', 'D:/bridge/album-out/a.png')).messageId, 5);
    }
    const r = await mk()('private:7', 'D:/bridge/album-out/a.png', { replyToMessageId: '-3' });
    assert.deepEqual(r, { messageId: 5, path: realpath('D:/bridge/album-out/a.png') });
    await assert.rejects(() => mk({ blocked: true })('group:1', 'D:/bridge/album-out/a.png'), /本群禁言/);
    await assert.rejects(() => mk()('group:1', 'D:/bridge/album-out/a.png', { replyToMessageId: '0x1' }), /必须是非零整数/);
    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({ status: 'failed', retcode: 500 }) });
    await assert.rejects(() => mk()('group:1', 'D:/bridge/album-out/a.png'), /OneBot send_group_msg 失败: 500/);
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('send-photo-file-v2：只认 album-out 内、8MB 内、四种魔数，静默/群预算/禁言先拦');
}

// 9) is-conversation-busy-v2
{
  const now = Date.now();
  const mk = (o = {}) => {
    const logs = [];
    const broken = [];
    const noted = new Set(o.noted ?? []);
    const fn = createIsConversationBusyV2({
      collectors: new Set(o.collectors ?? []),
      log: (m) => logs.push(m),
      isWaitBusyV2: () => o.waitBusy === true,
      forceBreakStuckTurn: (k, sid, why) => broken.push({ k, sid, why }),
      pendingWakeKeys: new Set(o.pendingWake ?? []),
      pendingWakeSince: new Map(o.pendingSince ?? []),
      PENDING_WAKE_STUCK_MS: 10 * 60000,
      promptQueues: new Map(o.queues ?? []),
      v2TurnStartAt: new Map(o.starts ?? []),
      TURN_BUSY_LEASE_MS: 3 * 60000,
      TURN_HARD_LIMIT_MS: 8 * 60000,
      turnLastEventAt: new Map(o.lastEvent ?? []),
      TURN_EVENT_IDLE_BREAK_MS: 5 * 60000,
      turnLeaseNoted: noted,
      getState: () => ({ sessions: o.sessions ?? { 'group:1': 'sid-1' } }),
    });
    return { fn, logs, broken, noted };
  };
  assert.equal(mk().fn('group:1', { pendingWakeTimer: 'x' }), true);
  assert.equal(mk({ waitBusy: true }).fn('group:1'), true, '长轮询期间算忙，别往队列里塞');
  assert.equal(mk({ pendingWake: ['group:1'], pendingSince: [['group:1', now - 1000]] }).fn('group:1'), true);
  // pendingWake 卡太久 → 强行拆掉再继续判
  const stuck = mk({ pendingWake: ['group:1'], pendingSince: [['group:1', now - 11 * 60000]] });
  assert.equal(stuck.fn('group:1'), false);
  assert.equal(stuck.broken.length, 1);
  assert.match(stuck.broken[0].why, /pendingWake 标记 11 分钟未清/);
  assert.equal(mk({ queues: [['group:1', { running: true, queue: [] }]] }).fn('group:1'), true);
  assert.equal(mk({ queues: [['group:1', { running: false, queue: [1] }]] }).fn('group:1'), true);
  assert.equal(mk({ queues: [['group:1', { running: false, queue: [] }]] }).fn('group:1'), false);
  assert.equal(mk({ sessions: {} }).fn('group:1'), false, '没会话就不忙');
  assert.equal(mk({ starts: [] }).fn('group:1'), false, '没有回合起始时间不判忙');
  assert.equal(mk({ starts: [['sid-1', now - 60000]] }).fn('group:1'), true, '租约内算忙');
  // 超过硬上限 → 强拆
  const hard = mk({ starts: [['sid-1', now - 9 * 60000]] });
  assert.equal(hard.fn('group:1'), false);
  assert.match(hard.broken[0].why, /回合已持续 9 分钟/);
  // 租约过了但最近还有事件 → 继续忙
  assert.equal(mk({
    starts: [['sid-1', now - 4 * 60000]],
    collectors: ['sid-1'],
    lastEvent: [['sid-1', now - 1000]],
  }).fn('group:1'), true, '租约过了但回合还在动，继续判忙');
  // 事件也停了 → 放行，并打一次租约过期说明
  const expired = mk({ starts: [['sid-1', now - 5 * 60000]], collectors: ['sid-1'], lastEvent: [['sid-1', now - 10 * 60000]] });
  assert.equal(expired.fn('group:1'), false);
  assert.equal(expired.noted.has('sid-1'), true);
  assert.match(expired.logs[0], /回合判忙租约已过期（sid-1，起始 5 分钟前），解除忙碌；collector 保留/);
  // 同一个回合计只提示一次
  const again = mk({ starts: [['sid-1', now - 5 * 60000]], collectors: ['sid-1'], noted: ['sid-1'] });
  assert.equal(again.fn('group:1'), false);
  assert.equal(again.logs.length, 0);
  // 有回合但没 collector（残留）→ 直接放行
  assert.equal(mk({ starts: [['sid-1', now - 5 * 60000]] }).fn('group:1'), false);
  ok('is-conversation-busy-v2：pendingWake 卡死强拆、长轮询判忙、租约+硬上限+事件活跃三重判定');
}

// 10) run-slang-research-batch
{
  const mk = (o = {}) => {
    const logs = [];
    const throttled = [];
    const notes = [];
    const saved = [];
    const invalidated = [];
    const entries = o.entries ?? [
      { id: 's1', content: '绝绝子', count: 3 },
      { id: 's2', content: '已确认', count: 1 },
    ];
    const researching = new Set(o.researching ?? []);
    const backoff = new Map(o.backoff ?? [['s1', 2]]);
    const fn = createRunSlangResearchBatch({
      logThrottled: (k, ms, m) => throttled.push({ k, ms, m }),
      log: (...a) => logs.push(a.map(String).join(' ')),
      buildResearchPrompt: (t) => `研究：${t.map((x) => x.content).join('、')}`,
      parseResearchJson: () => o.results ?? [
        { content: '已确认', confirmed: true, meaning: '懂了', usage: '夸人', example: '绝绝子！', risk: '低', sources: [' a ', '', null] },
        { content: '绝绝子', confirmed: false },
        { content: '不存在', confirmed: true },
      ],
      ensureSlangLearnerSession: async () => { if (o.sessionThrows) throw new Error('会话建不出来'); return 'ling-session'; },
      noteSlangResearchFailure: (ids, msg) => notes.push({ ids, msg }),
      waitLearnerTurn: async () => { if (o.turnThrows) throw new Error('session not found 404'); return 'output'; },
      saveSlangStore: () => saved.push('save'),
      invalidateSlangLearnerSession: () => invalidated.push('x'),
      slangResearchingIds: researching,
      api: { sessions: { prompt: async (body) => (o.reject ? { result: { ok: false, error: { code: 'denied', message: '没额度' } } } : { result: { ok: true } }) } },
      cfg: { slang: { researchTimeoutMs: 1000 } },
      slangResearchBackoff: backoff,
      getModelPausedUntil: () => (o.paused ? Date.now() + 60000 : 0),
      getModelPauseReason: () => o.pauseReason,
      getSlangEntries: () => entries,
    });
    return { fn, logs, throttled, notes, saved, invalidated, researching, backoff, entries };
  };
  // 模型熔断中：直接跳过并清 researching
  const paused = mk({ paused: true });
  await paused.fn([{ id: 's1', content: '绝绝子' }]);
  assert.equal(paused.researching.size, 0, '跳过也要把研究中的标记摘掉');
  assert.equal(paused.throttled[0].k, 'slang-research-hold');
  assert.match(paused.throttled[0].m, /黑话研究跳过：模型侧熔断中（额度耗尽）/);
  assert.equal(paused.throttled[0].ms, 600000);
  // 会话建不出来
  const noSession = mk({ sessionThrows: true });
  await noSession.fn([{ id: 's1', content: '绝绝子' }]);
  assert.match(noSession.logs[0], /黑话研究会话创建失败: 会话建不出来/);
  assert.deepEqual(noSession.notes[0], { ids: ['s1'], msg: '会话建不出来' });
  // 被拒
  const rejected = mk({ reject: true });
  await rejected.fn([{ id: 's1', content: '绝绝子' }]);
  assert.match(rejected.logs[0], /黑话研究被拒: denied: 没额度/);
  assert.deepEqual(rejected.notes[0], { ids: ['s1'], msg: 'denied: 没额度' });
  // 正常：只写确认过的，未确认的留候选，覆盖来源清洗
  const a = mk();
  await a.fn([{ id: 's1', content: '绝绝子' }, { id: 's2', content: '已确认' }]);
  const done = a.entries[1];
  assert.equal(done.meaning, '懂了');
  assert.equal(done.usage, '夸人');
  assert.equal(done.example, '绝绝子！');
  assert.equal(done.risk, '低');
  assert.deepEqual(done.sources, ['a'], '来源去空去 null');
  assert.equal(done.lastInferenceCount, 1);
  assert.equal(typeof done.updatedAt, 'string');
  assert.equal(a.entries[0].meaning, undefined, '未确认的不写解释');
  assert.match(a.logs[0], /黑话研究：绝绝子 未确认，保留候选待后续研究/);
  assert.match(a.logs.at(-1), /已更新 3 条候选解释/);
  assert.equal(a.saved.length, 1);
  assert.equal(a.backoff.has('s1'), false, '跑通就清掉退避');
  assert.equal(a.researching.size, 0);
  // 来源超过 10 条截断
  const manySources = mk({ results: [{ content: '已确认', confirmed: true, sources: Array.from({ length: 15 }, (_, i) => ` s${i} `) }] });
  await manySources.fn([{ id: 's2', content: '已确认' }]);
  assert.equal(manySources.entries[1].sources.length, 10);
  // 回合抛 404 → 作废研究会话
  const boom = mk({ turnThrows: true });
  await boom.fn([{ id: 's1', content: '绝绝子' }]);
  assert.match(boom.logs.at(-1), /黑话研究失败（绝绝子）：session not found 404/);
  assert.equal(boom.invalidated.length, 1, '会话没了就作废，下次重建');
  assert.equal(boom.researching.size, 0);
  // 非会话类错误不作废
  const other = mk({ results: [] });
  other.fn = other.fn;
  await other.fn([{ id: 's1', content: '绝绝子' }]);
  assert.equal(other.invalidated.length, 0);
  ok('run-slang-research-batch：熔断跳过并清标记、被拒/建会话失败都记账、只写确认过的、404 才作废会话');
}

console.log(`\n${n} 条全绿`);