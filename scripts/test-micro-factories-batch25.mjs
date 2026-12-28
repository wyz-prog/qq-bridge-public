// 微型搬运工厂批量直测（第 25 批）：10 个模块。
import assert from 'node:assert/strict';
import nodePath from 'node:path';

import { createDecideWakeV2 } from '../src/bridge-decide-wake-v2.js';
import { createReplyCheckSkipReasonV2 } from '../src/bridge-reply-check-skip-reason-v2.js';
import { createRollbackReadStateIfNoReplyV2 } from '../src/bridge-rollback-read-state-if-no-reply-v2.js';
import { relationshipDynamicsBlock } from '../src/relationship-dynamics.js';
import { createFlushPermissionNotifications } from '../src/bridge-flush-permission-notifications.js';
import { createEvaluateOutreachGate } from '../src/bridge-evaluate-outreach-gate.js';
import { createDropStickySession } from '../src/bridge-drop-sticky-session.js';
import { createPromotionTierOf } from '../src/bridge-promotion-tier-of.js';
import { createAutoSleepFromEmotionV2 } from '../src/bridge-auto-sleep-from-emotion-v2.js';
import { createResolveReplyTargetV2 } from '../src/bridge-resolve-reply-target-v2.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) decide-wake-v2
{
  const logs = [];
  const shadows = [];
  const seen = [];
  const f = createDecideWakeV2({
    WAKE_SCENES: { IDLE_MESSAGE: 'idle' },
    cfg: { ownerQQ: '999' },
    log: (m) => logs.push(m),
    formatScoreLine: (scene, d) => `[score] ${scene} ${d.score}`,
    wakeScoreConfig: () => ({ mode: 'shadow' }),
    pendingTopicsFor: (k) => [`topic-${k}`],
    recordWakeScoreShadow: (k, scene, d, via) => shadows.push({ k, scene, d, via }),
    decideWake: (arg) => { seen.push(arg); return { trigger: true, legacyTrigger: false, score: 7 }; },
  });
  const now = Date.now();
  const st = {
    recentMessages: [
      { sender: '老魏', at: now - 1000 },
      { sender: '老魏', time: now - 2000 },
      { sender: '老魏', at: now - 120000 },
      { sender: '别人', at: now - 1000 },
      null,
    ],
    silentWakeStreak: 2,
  };
  const d = f('group:1', st, { sender: { card: '老魏' }, user_id: '999' }, '你好', 0.3, 'sweep');
  assert.equal(d.trigger, true);
  assert.equal(seen[0].scene, 'idle');
  assert.equal(seen[0].legacyProbability, 0.3);
  assert.equal(seen[0].text, '你好');
  assert.equal(seen[0].isOwner, true, '主人按 ownerQQ 判定');
  assert.equal(seen[0].sameSenderRecent, 2, 'at 与 time 两种字段都认，超 60s 不算');
  assert.equal(seen[0].proactiveUnanswered, 2);
  assert.deepEqual(seen[0].pendingTopics, ['topic-group:1']);
  assert.equal(seen[0].config.mode, 'shadow');
  assert.deepEqual(shadows[0], { k: 'group:1', scene: 'idle', d, via: 'sweep' });
  assert.equal(logs.length, 1, '改变结论才进主日志');
  assert.match(logs[0], /\[score\] idle 7 group:1 via=sweep/);
  // 结论没变就不打日志
  const same = createDecideWakeV2({
    WAKE_SCENES: { IDLE_MESSAGE: 'idle' },
    cfg: {},
    log: (m) => logs.push(m),
    formatScoreLine: () => 'x',
    wakeScoreConfig: () => ({}),
    pendingTopicsFor: () => [],
    recordWakeScoreShadow: () => {},
    decideWake: () => ({ trigger: true, legacyTrigger: true, score: 1 }),
  });
  same('k', null, { sender: { nickname: '昵称' } }, 't', 0, 'v');
  assert.equal(logs.length, 1, '结论一样不刷日志');
  // 没有 card/nickname 时退回 user_id；没有 state 也能跑
  const byId = createDecideWakeV2({
    WAKE_SCENES: { IDLE_MESSAGE: 'idle' },
    cfg: {},
    log: () => {},
    formatScoreLine: () => 'x',
    wakeScoreConfig: () => ({}),
    pendingTopicsFor: () => [],
    recordWakeScoreShadow: () => {},
    decideWake: (arg) => { seen.push(arg); return { trigger: false, legacyTrigger: false }; },
  });
  byId('k', undefined, { user_id: 123 }, 't', 0, 'v');
  assert.equal(seen[seen.length - 1].isOwner, false);
  assert.equal(seen[seen.length - 1].sameSenderRecent, 0, '没有 recentMessages 时同人计数 0');
  assert.equal(seen[seen.length - 1].proactiveUnanswered, 0);
  ok('decide-wake-v2：主人判定、同人计数认 at/time、影子落盘、结论变了才主日志');
}

// 2) reply-check-skip-reason-v2
{
  const f = createReplyCheckSkipReasonV2({
    EXPLICIT_END_RE: /^(晚安|拜拜|睡了|先这样)$/,
    REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS: 60000,
    REPLY_CHECK_SKIP_AFTER_OBSERVE_MS: 300000,
  });
  const now = Date.now();
  assert.equal(f(null, now), null, '没状态不拦');
  assert.equal(f({ recentMessages: [] }, now), null);
  assert.equal(f({ recentMessages: [{ isSelf: false, text: '在吗' }] }, now), null, '普通消息不拦');
  const inEnd = f({ recentMessages: [{ isSelf: false, text: '睡了' }] }, now);
  assert.match(inEnd, /^对方最后一句是收尾（「睡了」），这轮已经结束$/);
  assert.equal(f({ recentMessages: [{ isSelf: false, text: `${'很长的收尾台词'.repeat(3)}` }] }, now), null, '正则不放行的长句不拦');
  const longEnd = createReplyCheckSkipReasonV2({
    EXPLICIT_END_RE: /收尾/,
    REPLY_CHECK_SKIP_AFTER_WAKE_CONFIRM_MS: 60000,
    REPLY_CHECK_SKIP_AFTER_OBSERVE_MS: 300000,
  });
  assert.match(longEnd({ recentMessages: [{ isSelf: false, text: '很长的收尾台词很长的收尾台词' }] }, now), /收尾（「很长的收尾台词很长的收尾」）/, '只截 12 个字');
  const inEndLong = f({ recentMessages: [{ isSelf: false, tail: '晚安' }] }, now);
  assert.match(inEndLong, /「晚安」/);
  const selfEnd = f({ recentMessages: [{ isSelf: true, plain: '拜拜' }] }, now);
  assert.match(selfEnd, /^自己最后一句是收尾（「拜拜」），别再叫起来重新打招呼$/);
  const conf = f({ wakeConfig: { confirmedAt: now - 30000 } }, now);
  assert.equal(conf, '30s 前刚确认过下一次唤醒配置（已安排沉睡）');
  assert.equal(f({ wakeConfig: { confirmedAt: now - 70000 } }, now), null, '超过 60s 不拦');
  const observed = f({ preSleepWaitSatisfiedAt: now - 45000, recentMessages: [{ isSelf: true, text: '好的' }] }, now);
  assert.equal(observed, '本回合已确认静默（45s 前等满观察窗口，最后一句不问人）');
  assert.equal(f({ preSleepWaitSatisfiedAt: now - 45000, recentMessages: [{ isSelf: true, text: '你在吗' }] }, now), null, '最后一句问人就得再醒一次');
  assert.match(f({ preSleepWaitSatisfiedAt: now - 45000 }, now), /最后一句不问人/, '没有自己最后一句也按「不问人」处理');
  assert.equal(f({ preSleepWaitSatisfiedAt: now - 400000, recentMessages: [{ isSelf: true, text: '好的' }] }, now), null, '超 5 分钟不拦');
  // 只有对方消息也算
  ok('reply-check-skip-reason-v2：双方收尾、刚确认唤醒、已静默观察三档拦截');
}

// 3) rollback-read-state-if-no-reply-v2
{
  const logs = [];
  let saved = 0;
  let state = null;
  const f = createRollbackReadStateIfNoReplyV2({
    log: (m) => logs.push(m),
    getSocialV2State: () => state,
    saveSocialV2State: () => { saved += 1; },
  });
  assert.equal(f('group:1'), false, '没状态不滚');
  state = { unread: [], lastReadThroughSeq: 10 };
  assert.equal(f('group:1'), false, '没快照不滚');
  state = { readSnapshot: { at: 1 }, wakeTurn: { at: 2 }, unread: [] };
  assert.equal(f('group:1'), false, '快照不是本轮的直接作废');
  assert.equal('readSnapshot' in state, false, '作废就删掉快照');
  state = {
    readSnapshot: { at: 5, lastReadThroughSeq: 10, lastUnreadSeq: 20, unread: [{ seq: 11 }, { seq: 12 }, { seq: 'bad' }, { seq: 13 }] },
    wakeTurn: { at: 5, sent: 1 },
    lastReadThroughSeq: 13,
    unread: [{ seq: 12 }],
    lastUnreadSeq: 12,
  };
  assert.equal(f('group:1'), false, '本轮发过话就不回滚');
  state.wakeTurn.sent = 0;
  state.lastReadThroughSeq = 10;
  assert.equal(f('group:1'), false, '读水位没推进就不回滚');
  state.lastReadThroughSeq = 13;
  state.modelSeenSeqs = new Set([12, 13]);
  const r = f('group:1', '回合异常');
  assert.equal(r, true);
  assert.deepEqual(state.unread.map((m) => Number(m.seq)), [11, 12, 13], '补回并按键值排序');
  assert.equal(state.lastReadThroughSeq, 10, '水位退回快照值');
  assert.equal(state.lastUnreadSeq, 20, 'lastUnreadSeq 取较大者');
  assert.equal(state.modelSeenSeqs.has(11), false, '补回的要重新喂给模型');
  assert.equal(state.modelSeenSeqs.has(12), true);
  assert.equal(saved, 1);
  assert.match(logs[0], /\[unread-rollback\] group:1 回合异常：本轮零发送却推进了读水位（10→13）→ 已回滚，退回 2 条未读/);
  // 数组形态的 modelSeenSeqs
  state = {
    readSnapshot: { at: 1, lastReadThroughSeq: 1, unread: [{ seq: 2 }] },
    wakeTurn: { at: 1, sent: 0 },
    lastReadThroughSeq: 2,
    unread: [],
    modelSeenSeqs: [2, 3],
  };
  assert.equal(f('k'), true);
  assert.deepEqual(state.modelSeenSeqs, [3]);
  assert.match(logs[1], /k 回合异常/, '默认原因为「回合异常」');
  // 没有可补的就不滚
  state = {
    readSnapshot: { at: 1, lastReadThroughSeq: 1, unread: [{ seq: 5 }] },
    wakeTurn: { at: 1, sent: 0 },
    lastReadThroughSeq: 2,
    unread: [{ seq: 5 }],
  };
  assert.equal(f('k'), false, '已存在的未读不重复补，也就无需回滚');
  ok('rollback-read-state-if-no-reply-v2：快照必须本轮、零发送才滚、去重排序、清模型收据');
}

// 4) relationship-dynamics
{
  assert.equal(relationshipDynamicsBlock(), '', '没数据不给这段');
  assert.equal(relationshipDynamicsBlock({}), '');
  assert.equal(relationshipDynamicsBlock({ tier: { name: '熟人' } }), '【关系动态】\n身份：熟人');
  assert.equal(
    relationshipDynamicsBlock({ tier: { name: '熟人', blocked: true, reason: '在冷静期' } }),
    '【关系动态】\n身份：熟人（暂定：在冷静期）',
  );
  const full = relationshipDynamicsBlock({
    tier: { name: '熟人' },
    axesRead: { stage: { name: '磨合' }, affinity: 6, axes: { trust: 5, affection: 6, respect: 4, excitement: 7, devotion: 8 }, familiarity: { msgs: 900, days: 30 } },
    score: 12, grudgeScore: 3, idleDays: 4.7,
  });
  const lines = full.split('\n');
  assert.equal(lines[0], '【关系动态】');
  assert.equal(lines[1], '身份：熟人');
  assert.equal(lines[2], '阶段：磨合｜综合亲近度 6/10');
  assert.equal(lines[3], '五轴：信任 5｜好感 6｜尊重 4｜兴奋 7｜投入 8');
  assert.equal(lines[4], '相处：聊过 900 条、30 天');
  assert.equal(lines[5], '态度分：12');
  assert.equal(lines[6], '记仇分：3');
  assert.equal(lines[7], '近况：4 天没聊，关系有点淡', 'idleDays 向下取整');
  assert.equal(relationshipDynamicsBlock({ tier: {}, idleDays: 1 }), '【关系动态】\n身份：陌生', 'idleDays<2 不给近况，tier 没名字就陌生');
  assert.equal(relationshipDynamicsBlock({ axesRead: { axes: {} } }).split('\n')[1], '身份：陌生', '只有 axesRead 也照给');
  assert.equal(relationshipDynamicsBlock({ tier: {}, axesRead: { axes: {}, familiarity: {} } }).includes('相处'), false, 'familiarity 空就不给相处行');
  assert.equal(relationshipDynamicsBlock({ tier: {}, score: 'abc' }), '【关系动态】\n身份：陌生', '非数字分数忽略');
  ok('relationship-dynamics：缺数据不给、blocked 标暂定、五轴/相处/态度/记仇/近况按需出现');
}

// 5) flush-permission-notifications
{
  const logs = [];
  const sent = [];
  const cleared = [];
  const written = [];
  const mk = (o = {}) => createFlushPermissionNotifications({
    readPermissionNotify: () => { if (o.readThrows) throw new Error('读不了'); return o.list ?? []; },
    log: (m) => logs.push(m),
    fs: { writeFileSync: (p, body, enc) => { assert.equal(enc, 'utf8'); written.push({ p, body }); } },
    permissionNotifyPath: (dir) => nodePath.join(dir, 'permission-notify.json'),
    clearPermissionNotify: (dir) => cleared.push(dir),
    onebotHttpAction: async (action, params) => {
      sent.push({ action, params });
      if (o.sendThrows) throw new Error('网关挂了');
    },
    cfg: o.cfg ?? { ownerQQ: ' 10086 ' },
    STATE_DIR: '/srv/\state',
  });
  await mk()();
  assert.equal(sent.length, 0, '没有待办就不发');
  await mk({ cfg: { ownerQQ: '' } })();
  assert.equal(sent.length, 0, '没主人 QQ 就不发');
  const list = [
    { action: 'open_app', app: '记事本' },
    { action: 'read_file', target: '/srv/\a.txt' },
    { action: 'write_file', target: '/srv/\b' },
  ];
  await mk({ list })();
  assert.equal(sent.length, 3);
  assert.equal(sent[0].action, 'send_private_msg');
  assert.equal(sent[0].params.user_id, 10086, '主人 QQ 转数字并去空格');
  assert.match(sent[0].params.message, /刚想开个程序（记事本），结果被权限挡住了/);
  assert.match(sent[1].params.message, /翻个文件（/srv/\a\.txt）/);
  assert.match(sent[2].params.message, /写张便签存到 /srv/\b/);
  assert.match(sent[0].params.message, /你方便的话去控制台给我点个通过呗/);
  assert.deepEqual(cleared, ['/srv/\state'], '全发完就清列表');
  assert.equal(written.length, 0);
  assert.match(logs[0], /\[权限\] 已私聊老大 3 条申请/);
  // 发送失败留档重试
  await mk({ list, sendThrows: true })();
  assert.equal(written.length, 1);
  assert.equal(JSON.parse(written[0].body).length, 3, '全失败就都留着');
  assert.match(written[0].p, /permission-notify\.json$/);
  assert.match(logs[1], /\[权限\] 私聊发送失败：网关挂了/);
  assert.equal(logs.length, 5, '失败逐条留痕（1 次汇总 + 3 条明细 + 1 条汇总前日志）');
  // 读取异常只留痕
  await mk({ readThrows: true })();
  assert.ok(logs.some((m) => /\[权限\] 提醒发送失败：读不了/.test(m)), '读取异常只留痕不抛');
  // 没有 app/target 时也有兜底文案
  await mk({ list: [{ action: 'open_app' }, { action: 'read_file' }, { action: 'write_file' }] })();
  assert.match(sent[sent.length - 3].params.message, /开个程序（一个应用）/);
  assert.match(sent[sent.length - 2].params.message, /翻个文件（某个路径）/);
  assert.match(sent[sent.length - 1].params.message, /写张便签存到 某个目录/);
  ok('flush-permission-notifications：三类动作口语化、失败留档、全成才清');
}

// 6) evaluate-outreach-gate
{
  const recovered = [];
  const outreach = { lastInboundAt: 0, lastOutboundAt: 0, coldStreak: 2 };
  const now = Date.now();
  const mk = (o = {}) => createEvaluateOutreachGate({
    cfg: {},
    outreachBackoffMs: (streak) => (o.backoff ?? streak * 1000),
    intimacyCurrentOfV2: (stTone, sc) => sc,
    backoffRatioFor: (score, ctx, conf) => { if (o.ratioThrows) throw new Error('算不出来'); return o.ratio ?? 1; },
    resolveIntimacyEmotionConfig: () => ({}),
    getSocialV2State: () => (o.throwState ? { throw: true } : {}),
    intimacyDetailOfV2: () => { if (o.throwState) throw new Error('状态坏了'); return { score: 60 }; },
    isOwnerPrivateKey: (k) => k === 'private:999',
    emotionStore: {
      tryRecoverOutreach: (k, oc, n) => recovered.push({ k, oc, n }),
      getOutreach: () => o.outreach ?? outreach,
    },
  });
  const oc = { enabled: true, initGapMs: 600000, maxBackoffMs: 100000 };
  assert.deepEqual(mk()('private:1', [], null, null), { hold: false, reason: 'disabled' }, '没配置等于关');
  assert.deepEqual(mk()('private:1', [], null, { enabled: false }), { hold: false, reason: 'disabled' });
  assert.deepEqual(mk()('group:1', [{ a: 1 }], null, oc), { hold: false, reason: 'not-private' }, '只对私聊生效');
  assert.deepEqual(mk()('weird:9', [{ a: 1 }], null, oc), { hold: false, reason: 'not-private' }, '未知场所键不走私聊外联');
  assert.deepEqual(mk()('private:1', [], null, oc), { hold: false, reason: 'no-messages' });
  assert.deepEqual(mk()('private:1', null, null, oc), { hold: false, reason: 'no-messages' });
  // 刚收到过消息：是回复，不算主动
  assert.deepEqual(mk()('private:1', [{}], 'reply-1', oc), { hold: false, reason: 'reply-or-recent-inbound' }, '带 replyTo 是回复');
  assert.equal(recovered.length, 1, '有消息进来才尝试恢复外联状态（空列表早退）');
  const recent = { lastInboundAt: now - 1000, lastOutboundAt: 0, coldStreak: 1 };
  assert.deepEqual(mk({ outreach: recent })('private:1', [{}], null, oc), { hold: false, reason: 'reply-or-recent-inbound' }, '最近有来消息，不算新主动');
  // 真主动 + 退避未过
  const stale = { lastInboundAt: now - 3600000, lastOutboundAt: now - 500, coldStreak: 3 };
  assert.deepEqual(mk({ outreach: stale })('private:1', [{}], null, oc), { hold: true, reason: 'backoff', wait: 3000, streak: 3 }, '退避没到就按住');
  // 退避过了就放行
  const stale2 = { lastInboundAt: now - 3600000, lastOutboundAt: now - 5000, coldStreak: 3 };
  assert.deepEqual(mk({ outreach: stale2 })('private:1', [{}], null, oc), { hold: false, reason: 'initiative', streak: 3 });
  // 亲近度倍率：0.5 倍把等待缩短，缩短后就不按住了
  assert.deepEqual(mk({ outreach: stale, ratio: 0.5 })('private:1', [{}], null, oc), { hold: true, reason: 'backoff', wait: 1500, streak: 3 }, '倍率 <1 把退避压到 1500');
  // 生人 2 倍 → 等待变 6000，仍按住
  assert.deepEqual(mk({ outreach: stale, ratio: 2 })('private:1', [{}], null, oc), { hold: true, reason: 'backoff', wait: 6000, streak: 3 });
  // 倍率算不出来就沿用原退避
  assert.deepEqual(mk({ outreach: stale, ratioThrows: true })('private:1', [{}], null, oc), { hold: true, reason: 'backoff', wait: 3000, streak: 3 }, '注入失败不改变结论');
  // maxBackoffMs 夹住
  const stale3 = { lastInboundAt: now - 3600000, lastOutboundAt: now - 500, coldStreak: 3 };
  assert.equal(mk({ outreach: stale3, ratio: 100, backoff: 3000 })('private:1', [{}], null, oc).wait, 100000, '不超过 maxBackoffMs');
  // 主人私聊也走同一条路
  assert.equal(mk({ outreach: stale })('private:999', [{}], null, oc).hold, true);
  ok('evaluate-outreach-gate：只对私聊、必须真主动、退避与亲近度倍率、异常不改变结论');
}

// 7) drop-sticky-session
{
  const logs = [];
  const mk = (o = {}) => {
    const writes = [];
    const renames = [];
    const unlinks = [];
    const cfg = o.cfg ?? { socialV2: { stickySessions: { 'group:1': { sessionId: 's1' }, 'group:2': 's2' } } };
    const fn = createDropStickySession({
      path: nodePath,
      fs: {
        writeFileSync: (p, body, enc) => { if (o.writeThrows) throw new Error('盘满'); assert.equal(enc, 'utf8'); writes.push({ p, body }); },
        renameSync: (a, b) => {
          renames.push({ a, b });
          if (o.renameFails && o.renameFails > renames.length - 1) { const e = new Error('被占用'); e.code = 'EPERM'; throw e; }
          if (o.renameHard) { const e = new Error('路径不对'); e.code = 'EXDEV'; throw e; }
        },
        unlinkSync: (p) => unlinks.push(p),
      },
      log: (m) => logs.push(m),
      cfg,
      ROOT: '/srv/\qq-bridge',
      readJsonSafe: () => o.raw === undefined ? { socialV2: { stickySessions: { 'group:1': { sessionId: 's1' }, 'group:2': 's2' } } } : o.raw,
    });
    fn.detail = { writes, renames, unlinks, cfg };
    return fn;
  };
  mk({ raw: null })();
  assert.equal(logs.length, 0, '配置读不出来就什么都不做');
  mk({ raw: { socialV2: {} } })();
  mk({ raw: { socialV2: { stickySessions: [] } } })();
  mk({ raw: { socialV2: { stickySessions: null } } })();
  assert.equal(logs.length, 0, '没有 stickySessions / 是数组 都不动');
  const fn2 = mk({});
  fn2('group:9');
  assert.equal(fn2.detail.writes.length, 0, '这个 key 不在表里不动');
  fn2('group:1');
  assert.equal(fn2.detail.writes.length, 1, '先写临时文件');
  assert.match(fn2.detail.writes[0].p, /config\.json\.\d+\.\d+\.tmp$/, '临时文件名带 pid 与时间戳');
  assert.equal(fn2.detail.renames[0].b, nodePath.join('/srv/\qq-bridge', 'config.json'));
  assert.equal('group:1' in fn2.detail.cfg.socialV2.stickySessions, false, '内存里的 cfg 也摘掉');
  assert.match(logs[logs.length - 1], /已从 config\.stickySessions 摘除 group:1（原 s1）/);
  const strFn = mk({});
  strFn('group:2');
  assert.match(logs[logs.length - 1], /（原 s2）/);
  const retry = mk({ renameFails: 3 });
  retry('group:1');
  assert.equal(retry.detail.renames.length, 4, 'EPERM 会重试 4 次');
  assert.equal(retry.detail.unlinks.length, 0, '最后一次成功就不删临时文件');
  const failAll = mk({ renameFails: 9 });
  failAll('group:1');
  assert.equal(failAll.detail.renames.length, 4, '最多试 4 次');
  assert.equal(failAll.detail.unlinks.length, 1, '彻底失败要清掉临时文件');
  assert.match(logs[logs.length - 1], /摘除 stickySessions 失败 group:1：被占用/);
  const hard = mk({ renameHard: true });
  hard('group:1');
  assert.equal(hard.detail.renames.length, 1, '非 EPERM/EBUSY/EACCES 直接失败不重试');
  assert.match(logs[logs.length - 1], /摘除 stickySessions 失败 group:1：路径不对/);
  const writeBoom = mk({ writeThrows: true });
  writeBoom('group:1');
  assert.match(logs[logs.length - 1], /摘除 stickySessions 失败 group:1：盘满/);
  ok('drop-sticky-session：原子写+rename 重试 4 次、内存配置同步摘、失败留痕');
}

// 8) promotion-tier-of
{
  const wins = { 'a/1': 128000, 'a/2': 256000, 'a/3': 0, 'b/1': 1000 };
  const mk = (o = {}) => createPromotionTierOf({ modelWindowOf: (p, m) => wins[`${p}/${m}`], cfg: o.cfg });
  assert.equal(mk({ cfg: {} })('a'), '', '没配置返回空串');
  const cfg = { dsh: { privateChain: [{ provider: 'a', model: '3' }, null, { provider: 'a', model: '2' }] } };
  assert.equal(mk({ cfg })('a'), 'a/2', '跳过没窗口的档，取第一个可用的');
  assert.equal(mk({ cfg })('b'), '', '链上没有这家、也没 modelWindows 就空');
  const withWin = { dsh: { modelWindows: { 'a/1': {}, 'a/2': {}, 'c/1': {} } } };
  assert.equal(mk({ cfg: withWin })('a'), 'a/2', '兜底从 modelWindows 挑窗口最大的');
  assert.equal(mk({ cfg: withWin })('c'), '', 'modelWindowOf 没数就不选');
  const visionCfg = { dsh: { modelWindows: { 'a-vision/x': {} } } };
  assert.equal(mk({ cfg: visionCfg })('a-vision'), '', '视觉孪生不进聊天链');
  const multi = { dsh: { modelChainByKey: { 'group:1': [{ provider: 'b', model: '1' }], bad: 'x' } } };
  assert.equal(mk({ cfg: multi })('b'), 'b/1', 'byKey 里的链也算');
  const preferChain = { dsh: { housekeepingChain: [{ provider: 'a', model: '1' }], modelWindows: { 'a/2': {} } } };
  assert.equal(mk({ cfg: preferChain })('a'), 'a/1', '链上能找到就用链上的，别去兜底挑大的');
  ok('promotion-tier-of：链上优先、跳无窗口档、兜底挑最大窗口、排除视觉孪生');
}

// 9) auto-sleep-from-emotion-v2
{
  const RealDate = Date;
  const realClear = globalThis.clearTimeout;
  const cleared = [];
  globalThis.clearTimeout = (h) => cleared.push(h);
  const setHour = (h) => {
    const fixed = new RealDate(2025, 0, 2, h, 30, 0).getTime();
    class FakeDate extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fixed])); }
      static now() { return fixed; }
    }
    globalThis.Date = FakeDate;
  };
  try {
    const logs = [];
    let saved = 0;
    const setups = [];
    const mk = (o = {}) => createAutoSleepFromEmotionV2({
      log: (m) => logs.push(m),
      saveSocialV2State: () => { saved += 1; },
      setupSleepTimerV2: (k) => setups.push(k),
      cfg: o.cfg ?? { socialV2: { wake: {} } },
    });
    setHour(12);
    assert.equal(mk()('group:1', { wakeConfig: {} }), false, '白天不睡');
    setHour(23);
    assert.equal(mk()('private:1', { wakeConfig: {} }), false, '私聊不走这条');
    assert.equal(mk()('weird:9', { wakeConfig: {} }), false, '未知场所键不睡');
    assert.equal(mk()('group:1', null), false);
    const sleeping = { wakeConfig: { sleepUntil: new Date(2025, 0, 3, 7).toISOString() }, emotionFatigue: 99 };
    assert.equal(mk()('group:1', sleeping), false, '已经在真睡就不重设');
    const inf = { wakeConfig: { infinite: true, sleepUntil: new Date(2025, 0, 3, 7).toISOString() }, emotionFatigue: 99 };
    assert.equal(mk()('group:1', inf), true, 'infinite 的不算真睡，会重设');
    const mild = { wakeConfig: {}, emotionFatigue: 77, emotionLoad: 10 };
    assert.equal(mk()('group:1', mild), false, '疲惫没到阈值（默认 78）');
    const st = { wakeConfig: { mode: 'awake' }, emotionFatigue: 88.6, emotionLoad: 42, sleepTimer: { id: 7 } };
    assert.equal(mk()('group:1', st), true);
    assert.equal(st.wakeConfig.mode, 'diving');
    assert.equal(st.wakeConfig.infinite, false);
    assert.equal(st.wakeConfig.sleepUntil, new Date(2025, 0, 3, 7).toISOString(), '睡到第二天 7 点');
    assert.deepEqual(st.wakeConfig.triggers, {
      anyMessage: false, atMention: false, nameMention: false, poke: false,
      question: false, voice: false, keywords: [], speakerIds: [], probability: 0,
    }, '真睡时所有触发条件关掉');
    assert.equal(st.sleepTimer, null);
    assert.deepEqual(cleared, [{ id: 7 }]);
    assert.equal(saved, 2, 'infinite 重设一次 + 本次一次');
    assert.deepEqual(setups, ['group:1', 'group:1']);
    assert.match(logs[1], /\[reserved2\] 情绪联动真睡 group:1（真疲惫 89\/100 ≥ 78｜客观负荷 42｜夜间 23 点）/);
    assert.match(logs[0], /真疲惫 99\/100 ≥ 78｜客观负荷 0/, 'infinite 重设那条也照实打日志');
    // 自定义时段与阈值；凌晨 5 点时 toH=7 还没到 → 当天 7 点
    setHour(5);
    const cfg = { socialV2: { wake: { autoSleepHourFrom: 22, autoSleepHourTo: 6, autoSleepFatigue: 50 } } };
    const st2 = { wakeConfig: {}, emotionFatigue: 90 };
    assert.equal(mk({ cfg })('group:2', st2), true, '自定义时段也生效');
    assert.equal(st2.wakeConfig.sleepUntil, new Date(2025, 0, 2, 6).toISOString(), '凌晨 5 点睡到当天 6 点');
    ok('auto-sleep-from-emotion-v2：仅群聊夜间、已在真睡不重设、疲惫到阈值才睡');
  } finally {
    globalThis.Date = RealDate;
    globalThis.clearTimeout = realClear;
  }
}

// 10) resolve-reply-target-v2
{
  const asks = [];
  const st = {
    recentMessages: [
      { seq: 11, messageId: 'real-11', sender: '老魏', text: '你好呀' },
      { seq: 12, messageId: '12', sender: '小李', plain: '按 id 找' },
      { seq: 13, sender: '没有 id 的人', text: 'x'.repeat(300) },
    ],
  };
  const mk = (o = {}) => createResolveReplyTargetV2({
    resolveReplyInfo: async (kind, convId, ref) => { asks.push({ kind, convId, ref }); return (o.map ?? {})[ref] ?? null; },
  });
  assert.equal(await mk()(st, 'group', 'g1', ''), null, '空 ref 返回 null');
  assert.equal(await mk()(st, 'group', 'g1', null), null);
  const bySeq = await mk()(st, 'group', 'g1', '11');
  assert.deepEqual(asks[0], { kind: 'group', convId: 'g1', ref: 'real-11' }, 'seq 命中且本地有真 messageId 时按真 id 查');
  assert.equal(bySeq.messageId, 'real-11');
  assert.equal(bySeq.info.sender, '老魏', '查不到就用本地兜底');
  assert.equal(bySeq.info.text, '你好呀');
  assert.equal(bySeq.info.seq, 11);
  assert.equal(bySeq.info.userId, null);
  const withReal = await mk({ map: { 'real-11': { sender: '网关给的' } } })(st, 'group', 'g1', '11');
  assert.equal(withReal.info.sender, '网关给的', '网关查到了就用网关的');
  const direct = await mk({ map: { '12': { sender: '直接命中' } } })(st, 'group', 'g1', '12');
  assert.equal(direct.info.sender, '直接命中');
  assert.equal(direct.messageId, '12');
  assert.equal(asks[asks.length - 1].ref, '12', 'messageId 与 seq 相同就不多做一次映射');
  const seqOnly = await mk({ map: { '13': { sender: '按 13 查到的' } } })(st, 'group', 'g1', '13');
  assert.equal(seqOnly.info.sender, '按 13 查到的', '只查到 id 就直接用');
  const fallback = await mk()(st, 'group', 'g1', '13');
  assert.equal(fallback, null, '查不到又没有 messageId 就 null（本地那条没存 id）');
  const onlySeq = { recentMessages: [{ seq: 5, messageId: 'm5', text: '本地' }] };
  assert.equal(await mk()(onlySeq, 'group', 'g1', '5').then((r) => r.info.text), '本地');
  const plainSt = { recentMessages: [{ seq: 6, messageId: 'm6', plain: 'p'.repeat(300) }] };
  const cut = await mk()(plainSt, 'private', 'p1', '6');
  assert.equal(cut.info.text.length, 200, '兜底正文截 200');
  const sameId = { recentMessages: [{ seq: 7, messageId: '7', sender: '本地七', plain: 'p7' }] };
  const r7 = await mk()(sameId, 'group', 'g1', '7');
  assert.equal(r7.messageId, '7', 'messageId 与 seq 相同时走第二条兜底');
  assert.equal(r7.info.sender, '本地七', '两次都查不到就回本地兜底');
  assert.equal(r7.info.seq, 7);
  assert.equal(await mk()({}, 'group', 'g1', 'x'), null, '没有 recentMessages 且查不到就是 null');
  ok('resolve-reply-target-v2：seq→真 messageId 映射、网关优先、本地兜底截 200');
}

console.log(`\n${n} 条全绿`);