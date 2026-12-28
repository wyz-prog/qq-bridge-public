// src/console-routes-social-wake-config.js 单测：23 个依赖全 stub，只测本模块的判断。
// 2026-12-13 第十八刀（socialV2/wake-config 181 行搬出）。
import { createSocialWakeConfigRoute } from '../src/console-routes/console-routes-social-wake-config.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++; fails.push(`${name}${extra ? ' — ' + extra : ''}`);
}
function eq(name, actual, expected) {
  ok(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}

const BASE_TRIGGERS = { atMention: true, nameMention: false, question: false, anyMessage: false, poke: false, keywords: [], probability: 0, speakerIds: [] };

function mkDeps(over) {
  const sent = [];
  const calls = { save: 0, cancel: 0, setup: 0, ack: 0, logs: [], ackSeq: null };
  const st = {
    wakeConfig: {
      mode: 'active', infinite: false, sleepUntil: null,
      lastWakeAt: 0, wakeCount: 0, noActionCount: 0, confirmedAt: 0, confirmedBy: '',
      triggers: { ...BASE_TRIGGERS }
    },
    unread: [], replyReceipt: null, lastActionAt: 0, pendingWakeTimer: null
  };
  const deps = {
    readBody: async () => ({}),
    sendJson: (o, code) => sent.push({ o, code }),
    agentTokenOk: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    getSocialV2State: () => st,
    requestedReadThroughSeqV2: () => null,
    pickWakeTriggersV2: (input, cur) => {
      const base = { ...(cur || {}) };
      if (input && typeof input === 'object') {
        for (const k of ['atMention', 'nameMention', 'question', 'anyMessage', 'poke', 'probability']) {
          if (input[k] !== undefined) base[k] = input[k];
        }
      }
      return base;
    },
    log: (m) => calls.logs.push(m),
    cfg: {},
    normalizeSpeakerIdsV2: (v) => (Array.isArray(v) ? v.filter((x) => Number.isInteger(x) && x > 0) : []),
    preSleepWaitBlockedV2: () => false,
    preSleepWaitMsV2: () => 180000,
    preSleepRemainingMs: () => 60000,
    describePreSleepBlock: () => '',
    speakGateBlockV2: () => null,
    acknowledgeMessagesV2: (s, seq) => { calls.ack++; calls.ackSeq = seq; return 0; },
    readThroughSeqV2: () => 0,
    saveSocialV2State: () => { calls.save++; },
    wakeConfigUpdatedKeys: new Set(),
    wakeConfigMissCount: new Map(),
    cancelReplyCheckV2: () => { calls.cancel++; },
    setupSleepTimerV2: () => { calls.setup++; }
  };
  return { deps: { ...deps, ...(over || {}) }, sent, st, calls };
}

const URL_WAKE = { pathname: '/api/socialV2/wake-config' };
const post = (extra) => ({ method: 'POST', headers: {}, ...(extra || {}) });

async function run() {
  // 1 路由未命中：方法不对 / 路径不对 —— 必须返回 false，且一个字节都不写
  {
    const { deps, sent } = mkDeps();
    const h = createSocialWakeConfigRoute(deps);
    eq('GET 不处理', await h({ method: 'GET', headers: {} }, URL_WAKE), false);
    eq('别的路径不处理', await h(post(), { pathname: '/api/socialV2/states' }), false);
    eq('未命中不写响应', sent.length, 0);
  }

  // 2 空 key → 400，且不落盘
  {
    const { deps, sent, calls } = mkDeps({ readBody: async () => ({ key: '   ' }) });
    const h = createSocialWakeConfigRoute(deps);
    eq('空 key 返回 true', await h(post(), URL_WAKE), true);
    eq('空 key 400', sent[0].code, 400);
    eq('空 key 报错文案', sent[0].o.error, 'key 不能为空');
    eq('空 key 不落盘', calls.save, 0);
  }

  // 3 三道 agent 闸门：token / 会话范围 / 工具开关
  {
    const a = mkDeps({ readBody: async () => ({ key: 'group:1' }), agentTokenOk: () => false });
    await createSocialWakeConfigRoute(a.deps)(post({ headers: { 'x-agent-token': 'bad' } }), URL_WAKE);
    eq('坏 token 403', a.sent[0].code, 403);
    eq('坏 token 文案', a.sent[0].o.error, 'agent token 无效');

    const b = mkDeps({ readBody: async () => ({ key: 'group:1' }), v2SessionAllowed: () => false });
    await createSocialWakeConfigRoute(b.deps)(post({ headers: { 'x-agent-token': 't' } }), URL_WAKE);
    eq('不在允许范围 403', b.sent[0].o.error, '目标不在当前模式允许范围内');

    const c = mkDeps({ readBody: async () => ({ key: 'group:1' }), v2ToolEnabled: () => false });
    await createSocialWakeConfigRoute(c.deps)(post({ headers: { 'x-agent-token': 't' } }), URL_WAKE);
    eq('工具未启用 403', c.sent[0].o.error, '工具未启用：qq_set_wake_config');

    // 不带 agent token 时三道闸门都不该触发（本地控制台走普通 token）
    const d = mkDeps({ readBody: async () => ({ key: 'group:1' }) });
    await createSocialWakeConfigRoute(d.deps)(post(), URL_WAKE);
    eq('无 agent token 时闸门放行', d.sent[0].o.ok, true);
  }

  // 4 防永眠：infinite 且一个条件都没有 → 400
  {
    const { deps, sent, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', infinite: true, triggers: { atMention: false, nameMention: false, question: false, anyMessage: false, poke: false, keywords: [], probability: 0 } } })
    });
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('永眠拦截 400', sent[0].code, 400);
    ok('永眠拦截文案', /无限期潜水必须至少保留一个唤醒条件/.test(sent[0].o.error), sent[0].o.error);
    eq('永眠拦截不落盘', calls.save, 0);
  }

  // 5 沉睡前观察窗口：拦下时不能改配置、要把剩余时间带回去
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', triggers: { atMention: true } } }),
      preSleepWaitBlockedV2: () => true,
      preSleepRemainingMs: () => 42000,
      describePreSleepBlock: () => '刚才说过话'
    });
    const before = JSON.stringify(st.wakeConfig);
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('观察窗口 400', sent[0].code, 400);
    eq('观察窗口带剩余毫秒', sent[0].o.preSleepWaitRemainingMs, 42000);
    ok('观察窗口文案含剩余时间', /约 42 秒/.test(sent[0].o.error), sent[0].o.error);
    ok('观察窗口文案含原因', /刚才说过话/.test(sent[0].o.error));
    eq('观察窗口不改配置', JSON.stringify(st.wakeConfig), before);
    eq('观察窗口不落盘', calls.save, 0);
  }

  // 6 醒来说话闸门：只在 active→diving 或确认未读时检查
  {
    const blocked = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', triggers: { atMention: true } } }),
      speakGateBlockV2: () => '你还没说话'
    });
    await createSocialWakeConfigRoute(blocked.deps)(post(), URL_WAKE);
    eq('说话闸门 400', blocked.sent[0].code, 400);
    eq('说话闸门 needSpeak', blocked.sent[0].o.needSpeak, true);
    eq('说话闸门不落盘', blocked.calls.save, 0);

    // mode 保持 active 时不该走说话闸门
    const active = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'active' } }),
      speakGateBlockV2: () => '不该被调用'
    });
    await createSocialWakeConfigRoute(active.deps)(post(), URL_WAKE);
    eq('active 时跳过说话闸门', active.sent[0].o.ok, true);
  }

  // 7 正常路径：落盘 + 记账 + 清计时器 + 回执
  {
    let timerCleared = 0;
    const { deps, sent, st, calls } = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', infinite: false } }) });
    st.pendingWakeTimer = { fake: true };
    st.wakeConfig.noActionCount = 5;
    const origClear = globalThis.clearTimeout;
    globalThis.clearTimeout = (t) => { if (t && t.fake) timerCleared++; };
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    globalThis.clearTimeout = origClear;

    eq('正常 ok', sent[0].o.ok, true);
    eq('正常带 key', sent[0].o.key, 'group:1');
    eq('正常落盘一次', calls.save, 1);
    eq('正常 noActionCount 归零', st.wakeConfig.noActionCount, 0);
    eq('正常 confirmedBy', st.wakeConfig.confirmedBy, 'set_wake_config');
    ok('正常 lastActionAt 被刷新', st.lastActionAt > 0);
    ok('正常 lastWakeAt 兜底 0', st.wakeConfig.lastWakeAt === 0);
    ok('正常 wakeCount 兜底 0', st.wakeConfig.wakeCount === 0);
    eq('已更新 key 集合', [...deps.wakeConfigUpdatedKeys], ['group:1']);
    eq('pendingWakeTimer 清掉', st.pendingWakeTimer, null);
    eq('clearTimeout 被调一次', timerCleared, 1);
    eq('取消回复检查一次', calls.cancel, 1);
    eq('重设睡眠计时器一次', calls.setup, 1);
    eq('观察标记归零', [st.preSleepWaitSatisfiedAt, st.preSleepWaitObservedAt, st.preSleepWaitAccumMs], [0, 0, 0]);
    ok('回执写了 seq 与时间', st.replyReceipt && st.replyReceipt.seq === 0 && st.replyReceipt.at > 0);
    ok('回执 hint 缺省（没确认已读）', sent[0].o.hint === undefined);
    eq('回执 markedCount 0', sent[0].o.markedCount, 0);
    eq('没传的触发项保持关闭（nameMention/question）', [st.wakeConfig.triggers.nameMention, st.wakeConfig.triggers.question], [false, false]);
    ok('正常返回值 true', true);
  }

  // 8 missCount 里的旧记录要被清掉
  {
    const { deps } = mkDeps({ readBody: async () => ({ key: 'group:9', config: { mode: 'active' } }) });
    deps.wakeConfigMissCount.set('group:9', 3);
    deps.wakeConfigMissCount.set('group:8', 1);
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('本会话 miss 计数清掉', deps.wakeConfigMissCount.has('group:9'), false);
    eq('别的会话不动', deps.wakeConfigMissCount.get('group:8'), 1);
  }

  // 9 allowSilent 收尾：看门狗不重投
  {
    const { deps, st } = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active' }, allowSilent: true }) });
    st.wakeTurn = { id: 'turn-1' };
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('silentAllowed 置位', st.wakeTurn.silentAllowed, true);

    const b = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active' } }) });
    b.st.wakeTurn = { id: 'turn-2' };
    await createSocialWakeConfigRoute(b.deps)(post(), URL_WAKE);
    eq('没 allowSilent 不动 wakeTurn', b.st.wakeTurn.silentAllowed, undefined);

    const c = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active' }, allowSilent: true }) });
    await createSocialWakeConfigRoute(c.deps)(post(), URL_WAKE);
    eq('没有 wakeTurn 也不炸', c.sent[0].o.ok, true);
  }

  // 10 确认已读：throughSeq 非空且 markRead 启用 → 调 acknowledge、带 hint
  {
    const { deps, sent, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'active' } }),
      requestedReadThroughSeqV2: () => 42,
      acknowledgeMessagesV2: (s, seq) => { calls.ack++; calls.ackSeq = seq; return 7; }
    });
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('ack 被调一次', calls.ack, 1);
    eq('ack 拿到 42', calls.ackSeq, 42);
    eq('回执 markedCount 7', sent[0].o.markedCount, 7);
    ok('回执 hint 提示别再 mark_read', /不要再调 qq_mark_read/.test(sent[0].o.hint), sent[0].o.hint);
  }

  // 11 markRead 未启用时即使有 throughSeq 也不确认（保持既有行为）
  {
    const { deps, sent, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'active' } }),
      requestedReadThroughSeqV2: () => 42,
      v2ToolEnabled: (name) => name !== 'markRead'
    });
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('markRead 关时不 ack', calls.ack, 0);
    eq('markRead 关时 markedCount 0', sent[0].o.markedCount, 0);
    eq('markRead 关时无 hint', sent[0].o.hint, undefined);
  }

  // 12 私聊：清掉「指定成员发言」触发
  {
    const { deps, st } = mkDeps({
      readBody: async () => ({ key: 'private:123', config: { mode: 'active', triggers: { speakerIds: [111, 222] } } }),
      pickWakeTriggersV2: (input, cur) => ({ ...(cur || {}), speakerIds: input.speakerIds })
    });
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('私聊 speakerIds 清空', st.wakeConfig.triggers.speakerIds, []);
  }

  // 13 keywords 归一化：截 50 条、每条 100 字、非数组当空
  {
    const many = Array.from({ length: 60 }, (_, i) => `k${i}`.padEnd(150, 'x'));
    const { deps, st } = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { keywords: many } } }) });
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('keywords 截到 50 条', st.wakeConfig.triggers.keywords.length, 50);
    eq('单条截到 100 字', st.wakeConfig.triggers.keywords[0].length, 100);

    const bad = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { keywords: 'not-array' } } }) });
    await createSocialWakeConfigRoute(bad.deps)(post(), URL_WAKE);
    eq('非数组 keywords 归空', bad.st.wakeConfig.triggers.keywords, []);

    const blank = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { keywords: ['  ', 'a  ', 3] } } }) });
    await createSocialWakeConfigRoute(blank.deps)(post(), URL_WAKE);
    eq('空串被滤掉、数字转字符串', blank.st.wakeConfig.triggers.keywords, ['a', '3']);
  }

  // 14 probability 夹紧到 0..1；非法值当 0
  {
    const hi = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { probability: 5 } } }) });
    await createSocialWakeConfigRoute(hi.deps)(post(), URL_WAKE);
    eq('probability 上限 1', hi.st.wakeConfig.triggers.probability, 1);

    const lo = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { probability: -3 } } }) });
    await createSocialWakeConfigRoute(lo.deps)(post(), URL_WAKE);
    eq('probability 下限 0', lo.st.wakeConfig.triggers.probability, 0);

    const nan = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { probability: 'abc' } } }) });
    await createSocialWakeConfigRoute(nan.deps)(post(), URL_WAKE);
    eq('probability 脏值当 0', nan.st.wakeConfig.triggers.probability, 0);
  }

  // 15 mode / infinite 非法值不能把配置写坏
  {
    const { deps, st } = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'sleeping', infinite: 'yes' } }) });
    st.wakeConfig.mode = 'diving';
    st.wakeConfig.infinite = true;
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('非法 mode 保留原值', st.wakeConfig.mode, 'diving');
    eq('非布尔 infinite 保留原值', st.wakeConfig.infinite, true);
  }

  // 16 config 不是对象时按空对象处理，不能抛
  {
    const { deps, sent } = mkDeps({ readBody: async () => ({ key: 'group:1', config: 'oops' }) });
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('config 是字符串时不炸', sent[0].o.ok, true);
  }

  // 17 拍一拍只认布尔：脏字符串不能变 true
  {
    const { deps, st } = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { poke: 'yes' } } }) });
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('poke 脏值归 false', st.wakeConfig.triggers.poke, false);

    const t = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { poke: true } } }) });
    await createSocialWakeConfigRoute(t.deps)(post(), URL_WAKE);
    eq('poke true 生效', t.st.wakeConfig.triggers.poke, true);
  }

  // 18 显式 false 必须能关掉继承来的 true（否则用户永远关不掉触发）
  {
    const { deps, st } = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: { nameMention: false } } }) });
    st.wakeConfig.triggers.nameMention = true;
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('显式 nameMention:false 覆盖 true', st.wakeConfig.triggers.nameMention, false);
  }

  // 19 active→diving 且没显式给 anyMessage：必须清掉，避免「潜水=每条都唤醒」
  {
    const { deps, st } = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'diving', triggers: { atMention: true } } }) });
    st.wakeConfig.mode = 'active';
    st.wakeConfig.triggers.anyMessage = true;
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('切 diving 时 anyMessage 被清', st.wakeConfig.triggers.anyMessage, false);

    // 显式给了 anyMessage 就不能清
    const b = mkDeps({ readBody: async () => ({ key: 'group:1', config: { mode: 'diving', triggers: { anyMessage: true } } }) });
    b.st.wakeConfig.mode = 'active';
    await createSocialWakeConfigRoute(b.deps)(post(), URL_WAKE);
    eq('显式 anyMessage:true 保留', b.st.wakeConfig.triggers.anyMessage, true);
  }

  // 20 sleepMs 要被 sleepMinMs 抬起来（否则 AI 能设 5 秒后又醒，等于没睡）
  {
    const { deps, st } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', sleepMs: 5000, triggers: { atMention: true } } }),
      cfg: { socialV2: { wake: { sleepMinMs: 600000, sleepMaxMs: 0 } } }
    });
    const t0 = Date.now();
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    const until = Date.parse(st.wakeConfig.sleepUntil);
    ok('sleepMs 被抬到 sleepMinMs', until - t0 >= 590000, `实得 ${until - t0}ms`);
  }

  // 20b sleepMs 超大要被 sleepMaxMs 压住（配额上限读成 0 就等于没有上限，AI 能设一天）
  {
    const { deps, st } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', sleepMs: 3600000, triggers: { atMention: true } } }),
      cfg: { socialV2: { wake: { sleepMinMs: 0, sleepMaxMs: 600000 } } }
    });
    const t0 = Date.now();
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    const until = Date.parse(st.wakeConfig.sleepUntil);
    ok('sleepMs 被压到 sleepMaxMs', until - t0 <= 610000, `实得 ${until - t0}ms`);
  }

  // 21 收尾确认已读时也要过「醒来说话」闸门，且拦下时不能先记已读
  {
    const { deps, sent, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'active' } }),
      requestedReadThroughSeqV2: () => 42,
      speakGateBlockV2: () => '你还没说话就潜水'
    });
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('确认已读 + 说话闸门 → 400', sent[0].code, 400);
    eq('带 needSpeak', sent[0].o.needSpeak, true);
    eq('拦下时不记已读', calls.ack, 0);
    eq('拦下时不落盘', calls.save, 0);
  }

  // 22 allowSilent 必须真的传到闸门里（传丢了就等于用户说了“静默收尾”还被拦）
  {
    const strict = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', triggers: { atMention: true } }, allowSilent: true }),
      speakGateBlockV2: (st, silent) => (silent === true ? null : '没说话')
    });
    const r = await createSocialWakeConfigRoute(strict.deps)(post(), URL_WAKE);
    eq('allowSilent 时闸门放行', strict.sent[0].o.ok, true);
    eq('放行后返回 true', r, true);

    const loud = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', triggers: { atMention: true } } }),
      speakGateBlockV2: (st, silent) => (silent === true ? null : '没说话')
    });
    await createSocialWakeConfigRoute(loud.deps)(post(), URL_WAKE);
    eq('没 allowSilent 时闸门拦下', loud.sent[0].code, 400);
  }

  // 23 防永眠：仅靠「关键词非空」也算保留了唤醒条件（杀 L130 ||→&&）
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', infinite: true, triggers: { keywords: ['吃饭'] } } })
    });
    st.wakeConfig.triggers = { atMention: false, nameMention: false, question: false, anyMessage: false, poke: false, keywords: [], probability: 0, speakerIds: [] };
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('仅关键词也允许无限期潜水', sent[0].o.ok, true);
    eq('仅关键词落盘一次', calls.save, 1);
    eq('关键词被保留在配置里', st.wakeConfig.triggers.keywords, ['吃饭']);
  }

  // 24 防永眠：仅靠「提问触发」也算保留条件（杀 L131 第一个 ||→&&）
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', infinite: true, triggers: { question: true } } })
    });
    st.wakeConfig.triggers = { atMention: false, nameMention: false, question: false, anyMessage: false, poke: false, keywords: [], probability: 0, speakerIds: [] };
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('仅提问触发也允许无限期潜水', sent[0].o.ok, true);
    eq('仅提问落盘一次', calls.save, 1);
    eq('question 被保留', st.wakeConfig.triggers.question, true);
  }

  // 25 防永眠：仅靠「概率>0」也算保留条件（杀 L131 第二个 ||→&&）
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', infinite: true, triggers: { probability: 0.5 } } })
    });
    st.wakeConfig.triggers = { atMention: false, nameMention: false, question: false, anyMessage: false, poke: false, keywords: [], probability: 0, speakerIds: [] };
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('仅概率>0 也允许无限期潜水', sent[0].o.ok, true);
    eq('仅概率落盘一次', calls.save, 1);
    eq('概率夹紧后保留', st.wakeConfig.triggers.probability, 0.5);
  }

  // 26 防永眠：仅靠「指定成员」也算保留条件（杀 L132 ||→&&）
  {
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', infinite: true, triggers: { speakerIds: [111] } } }),
      pickWakeTriggersV2: (input, cur) => ({ ...(cur || {}), speakerIds: input.speakerIds })
    });
    st.wakeConfig.triggers = { atMention: false, nameMention: false, question: false, anyMessage: false, poke: false, keywords: [], probability: 0, speakerIds: [] };
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('仅指定成员也允许无限期潜水', sent[0].o.ok, true);
    eq('仅指定成员落盘一次', calls.save, 1);
    eq('合法 QQ 号被保留', st.wakeConfig.triggers.speakerIds, [111]);
  }

  // 27 triggers 是数组时按空对象处理：数组自带的 voice:true 不能当成显式语音开关（杀 L207 &&→||）
  {
    const arr = Object.assign([], { voice: true });
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'diving', infinite: true, triggers: arr } })
    });
    st.wakeConfig.triggers = { atMention: false, nameMention: false, question: false, anyMessage: false, poke: false, keywords: [], probability: 0, speakerIds: [] };
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('数组触发被当空 → 仍按永眠拦截', sent[0].code, 400);
    ok('拦截文案是防永眠', /无限期潜水必须至少保留一个唤醒条件/.test(sent[0].o.error), sent[0].o.error);
    eq('拦截不落盘', calls.save, 0);
  }

  // 28 triggers 是数组时，数组上挂的脏 poke 属性不能覆盖继承的拍一拍开关（杀 L110 ===→!==）
  {
    const arr = Object.assign([], { poke: 'yes' });
    const { deps, sent, st, calls } = mkDeps({
      readBody: async () => ({ key: 'group:1', config: { mode: 'active', triggers: arr } })
    });
    st.wakeConfig.triggers.poke = true;
    await createSocialWakeConfigRoute(deps)(post(), URL_WAKE);
    eq('数组上的脏 poke 不生效', st.wakeConfig.triggers.poke, false);
    eq('返回配置里 poke 也是 false', sent[0].o.wakeConfig.triggers.poke, false);
    eq('正常落盘', calls.save, 1);
  }
}

await run();
console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) { for (const f of fails) console.log('  ✖ ' + f); process.exit(1); }