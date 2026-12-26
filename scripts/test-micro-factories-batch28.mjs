// batch28：再掏 12 个工厂（含 raw-config 这种走真 fs 的），桩依赖 + 真跑。
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import nodeOs from 'node:os';
import nodePath from 'node:path';

import { createOfficeAceLiveCredits } from '../src/bridge-office-ace-live-credits.js';
import { createAppendToolLog } from '../src/bridge-append-tool-log.js';
import { createStartSessionSweepLoop } from '../src/bridge-start-session-sweep-loop.js';
import { createIsTierQuarantined } from '../src/bridge-is-tier-quarantined.js';
import { createRestoreMemeJobsOnBoot } from '../src/bridge-restore-meme-jobs-on-boot.js';
import { createRestoreVideoJobsOnBoot } from '../src/bridge-restore-video-jobs-on-boot.js';
import { createEvaluateUpgradeAll } from '../src/bridge-evaluate-upgrade-all.js';
import { readRawConfig, clearRawConfigCache, CONFIG_PATH, ROOT } from '../src/raw-config.js';
import { createKindCeilingOf } from '../src/bridge-kind-ceiling-of.js';
import { createLoadQuotaMonitorState } from '../src/bridge-load-quota-monitor-state.js';
import { createVisionWrapperFor } from '../src/bridge-vision-wrapper-for.js';
import { createBuildWakeReminderPromptV2 } from '../src/bridge-build-wake-reminder-prompt-v2.js';

let n = 0;
const ok = (label) => { n += 1; console.log(`  ✓ ${label}`); };

// 1) office-ace-live-credits
{
  const mk = (o = {}) => createOfficeAceLiveCredits({
    officeAceSessionValue: async () => o.sid ?? 'SID-1',
    officeAceLocalGet: async (port) => {
      if (o.portThrows === port) throw new Error(`${port} 不通`);
      if (o.portEmpty === port) return {};
      return o.body ?? { totalCredits: 1000, usedCredits: 250, planName: 'Pro', expiresAt: '2026-01-31T00:00:00Z' };
    },
    huaweiCachedCredits: () => o.cached ?? null,
  });
  assert.equal(await mk({ sid: '' })(), null, '没会话 id 就不读');
  const r = await mk()();
  assert.equal(r.balance, 750);
  assert.equal(r.balanceTotal, 1000);
  assert.equal(r.balanceLive, true);
  assert.equal(r.kind, 'skip');
  assert.match(r.detail, /积分 750 \/ 1000（实时 · Pro，01-31 到期）/);
  assert.equal(r.balanceExpireAt, '2026-01-31T00:00:00Z');
  assert.equal(r.balanceBatches, undefined, '没有新鲜批次就不带');
  // 2 小时内的缓存批次带上
  const cachedFresh = await mk({ cached: { balanceCacheAt: Date.now() - 60000, balanceBatches: [{ amount: 100 }, { amount: 50 }] } })();
  assert.deepEqual(cachedFresh.balanceBatches, [{ amount: 100 }, { amount: 50 }]);
  assert.match(cachedFresh.detail, /签到批次 50/);
  // 过期缓存不认
  const stale = await mk({ cached: { balanceCacheAt: Date.now() - 3 * 3600000, balanceBatches: [{ amount: 9 }] } })();
  assert.equal(stale.balanceBatches, undefined);
  // 3004 不通就换 3003
  const failover = await mk({ portThrows: 3004 })();
  assert.equal(failover.balance, 750);
  // 两个端口都拿不到数 → null
  assert.equal(await mk({ portEmpty: 3004, portThrows: 3003 })(), null);
  // usedCredits 不是数 → 当 0
  const noUsed = await mk({ body: { totalCredits: 100, usedCredits: 'x' }, portEmpty: 3003 })();
  assert.equal(noUsed.balance, 100);
  // 没 plan/到期 → 文案不拼空段
  const bare = await mk({ body: { totalCredits: 10 }, portEmpty: 3003 })();
  assert.equal(bare.detail, '积分 10 / 10（实时）');
  ok('office-ace-live-credits：3004→3003 换端口、只认 2 小时内批次、缺字段不拼空段');
}

// 2) append-tool-log
{
  const logs = [];
  const written = [];
  const qzone = [];
  const cacheReset = [];
  const mk = (o = {}) => createAppendToolLog({
    log: (...a) => logs.push(a.map(String).join(' ')),
    redactSensitive: (v) => ({ ...v, redacted: true }),
    appendToolLogFile: (line) => { if (o.appendThrows) throw new Error('盘满'); written.push(line); },
    setQzoneLastPostCache: (v) => cacheReset.push(v),
    redactSensitiveText: (t) => `[REDACT]${t}`,
    atomicWriteJson: (p, body) => { if (o.qzoneThrows) throw new Error('写不了'); qzone.push({ p, body }); },
    QZONE_FILE: 'D:/qzone.json',
  });
  mk()({ tool: 'qq_get_recent_messages', error: 'token=abc', args: '{"a":1}' });
  const first = JSON.parse(written[0]);
  assert.equal(first.error, '[REDACT]token=abc', 'error 走文本脱敏');
  assert.deepEqual(JSON.parse(first.args), { a: 1, redacted: true }, 'args 能解析就按对象脱敏再序列化');
  // 双层字符串要剥到最里
  mk()({ tool: 'x', args: JSON.stringify(JSON.stringify({ b: 2 })) });
  assert.deepEqual(JSON.parse(JSON.parse(written[1]).args), { b: 2, redacted: true }, '多层 JSON 字符串剥到对象');
  // 解析不了就走文本脱敏
  mk()({ tool: 'x', args: '不是 json' });
  assert.equal(JSON.parse(written[2]).args, '[REDACT]不是 json');
  // 非字符串 args 原样
  mk()({ tool: 'x', args: { raw: 1 } });
  assert.deepEqual(JSON.parse(written[3]).args, { raw: 1 });
  // 发说说要就地记时间戳并清缓存
  mk()({ tool: 'mcp__snowluma__qq_post_qzone' });
  assert.equal(qzone.length, 1);
  assert.equal(qzone[0].p, 'D:/qzone.json');
  assert.equal(typeof qzone[0].body.lastAt, 'number');
  assert.deepEqual(cacheReset, [{ checkedAt: 0, ts: 0 }]);
  // 记时间戳失败不影响主日志
  const qz = mk({ qzoneThrows: true });
  qz({ tool: 'qq_post_qzone' });
  assert.equal(written.length, 6, '记时间戳失败也照样写主日志');
  // 追加失败只打日志
  mk({ appendThrows: true })({ tool: 'x' });
  assert.match(logs.at(-1), /写入工具调用日志失败: 盘满/);
  // 原始 entry 不被改
  const entry = { tool: 'x', error: 'token=abc' };
  mk()(entry);
  assert.equal(entry.error, 'token=abc', '只改副本，不动调用方对象');
  ok('append-tool-log：error/args 两层脱敏、多层 JSON 剥到对象、发说说就地留时间戳');
}

// 3) start-session-sweep-loop
{
  const realSetInterval = globalThis.setInterval;
  const realSetTimeout = globalThis.setTimeout;
  const realClearInterval = globalThis.clearInterval;
  const realClearTimeout = globalThis.clearTimeout;
  const intervals = [];
  const timeouts = [];
  globalThis.setInterval = (fn, ms) => { const h = { fn, ms, unref() {}, refed: false }; intervals.push(h); return h; };
  globalThis.setTimeout = (fn, ms) => { const h = { fn, ms, unref() {} }; timeouts.push(h); return h; };
  globalThis.clearInterval = () => {};
  globalThis.clearTimeout = () => {};
  try {
    const logs = [];
    const ticks = [];
    const base = {
      log: (m) => logs.push(m),
      sessionSweepTick: async () => { ticks.push(1); },
      cfg: {},
      intelligentIntegration: null,
    };
    const mk = (o = {}) => createStartSessionSweepLoop({
      ...base,
      ...o,
      sessionSweepCfg: () => o.c ?? { enabled: true, intervalMs: 600000, firstDelayMs: 300000, limit: 5, minAgeMs: 7200000 },
    });
    // 关掉就只打一行
    mk({ c: { enabled: false } })();
    assert.match(logs.at(-1), /机器会话自动清扫：已在 config\.json（sessionSweep\.enabled=false）中关闭/);
    assert.equal(timeouts.length, 0);
    // 正常挂载
    mk()();
    assert.equal(intervals.length, 1);
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].ms, 300000, '首轮延迟 5 分钟');
    assert.match(logs.at(-1), /机器会话自动清扫已挂载：5 分钟后首轮，之后每 10 分钟一轮（单次上限 5 个，只碰 2 小时未动过的机器会话）/);
    timeouts[0].fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(ticks.length, 1, '首轮延迟到点会真跑一次 tick');
    intervals[0].fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(ticks.length, 2, '周期定时器到点也跑 tick');
    // 智能监控报告：高优先级要喊、生成失败要吞
    intervals.length = 0;
    timeouts.length = 0;
    const reports = [];
    mk({
      cfg: { socialV2: { intelligentSession: { enabled: true, monitoring: { intervalMs: 1000 } } } },
      intelligentIntegration: {
        getOptimizationReport: () => ({
          totalEvents: 3,
          windowManagerReport: { averageUtilization: 0.4567 },
          recommendations: { 'group:1': { urgency: 'high', reason: '窗口快满' }, 'group:2': { urgency: 'low' } },
        }),
      },
      log: (m) => reports.push(m),
      sessionSweepTick: async () => {},
    })();
    assert.equal(intervals.length, 2, '清扫 + 监控两条定时器');
    intervals[1].fn();
    assert.match(reports.at(-2), /📊 智能会话管理报告: 3个事件, 平均窗口使用率46%/);
    assert.match(reports.at(-1), /🚨 高优先级会话需要关注: group:1 - 窗口快满/);
    assert.equal(reports.filter((m) => m.includes('group:2')).length, 0, '低优先级不吵');
    // 报告生成抛错
    intervals.length = 0;
    timeouts.length = 0;
    const errLogs = [];
    mk({
      cfg: { socialV2: { intelligentSession: { enabled: true } } },
      intelligentIntegration: { getOptimizationReport: () => { throw new Error('炸了'); } },
      log: (m) => errLogs.push(m),
    })();
    assert.equal(intervals[1].ms, 300000, '没配间隔默认 5 分钟');
    intervals[1].fn();
    assert.match(errLogs.at(-1), /⚠️ 智能监控报告生成失败: 炸了/);
    // 默认不开智能监控
    intervals.length = 0;
    timeouts.length = 0;
    mk({ cfg: { socialV2: {} }, intelligentIntegration: { getOptimizationReport: () => ({}) } })();
    assert.equal(intervals.length, 1);
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearInterval = realClearInterval;
    globalThis.clearTimeout = realClearTimeout;
  }
  ok('start-session-sweep-loop：关闭只打一行、首轮/周期都挂上、智能报告只喊高优先级');
}

// 4) is-tier-quarantined
{
  const mk = (o = {}) => {
    const quarantine = new Map(o.quarantine ?? []);
    const strikes = new Map(o.strikes ?? []);
    const failAt = new Map(o.failAt ?? []);
    const pQuarantine = new Map(o.pQuarantine ?? []);
    const logs = [];
    const bumps = [];
    const fn = createIsTierQuarantined({
      modelTierQuarantine: quarantine,
      tierQuotaStrikes: strikes,
      modelTierFailAt: failAt,
      log: (m) => logs.push(m),
      providerOf: (t) => String(t).split('/')[0],
      modelProviderQuarantine: pQuarantine,
      bumpModelSelectionEpoch: () => bumps.push(1),
    });
    return { fn, quarantine, strikes, failAt, pQuarantine, logs, bumps };
  };
  assert.equal(mk().fn('a/1'), false, '没进隔离就是可用');
  const future = Date.now() + 60000;
  const past = Date.now() - 1000;
  // 档级隔离中
  assert.equal(mk({ quarantine: [['a/1', future]] }).fn('a/1'), true);
  // 档级隔离到期：删隔离 + 清累犯与安静期 + 催一次重选
  const expired = mk({ quarantine: [['a/1', past]], strikes: [['a/1', 2]], failAt: [['a/1', 1]] });
  assert.equal(expired.fn('a/1'), false);
  assert.equal(expired.quarantine.has('a/1'), false);
  assert.equal(expired.strikes.has('a/1'), false);
  assert.equal(expired.failAt.has('a/1'), false);
  assert.equal(expired.bumps.length, 1);
  assert.match(expired.logs[0], /\[modelChain\] 档位 a\/1 隔离到期，自动重新纳入候选/);
  // provider 级隔离中
  assert.equal(mk({ pQuarantine: [['a', future]] }).fn('a/9'), true, '同厂被隔离，链上其它档也躲开');
  // provider 级到期：清同厂所有档的累犯与安静期
  const pExpired = mk({ pQuarantine: [['a', past]], strikes: [['a/1', 2], ['b/1', 3]], failAt: [['a/1', 1], ['b/1', 1]] });
  assert.equal(pExpired.fn('a/2'), false);
  assert.equal(pExpired.pQuarantine.has('a'), false);
  assert.equal(pExpired.strikes.has('a/1'), false, '同厂的清掉');
  assert.equal(pExpired.failAt.has('a/1'), false);
  assert.equal(pExpired.strikes.get('b/1'), 3, '别的厂不动');
  assert.equal(pExpired.bumps.length, 1);
  assert.match(pExpired.logs[0], /\[modelChain\] provider a 隔离到期/);
  // 档级到期但厂级还在隔离 → 仍返回 true
  assert.equal(mk({ quarantine: [['a/1', past]], pQuarantine: [['a', future]] }).fn('a/1'), true);
  // quarantine 里存 0 视为没进隔离
  assert.equal(mk({ quarantine: [['a/1', 0]] }).fn('a/1'), false);
  ok('is-tier-quarantined：档/厂两级隔离都认、到期清累犯与安静期并催重选');
}

// 5) restore-meme-jobs-on-boot
{
  const mk = (o = {}) => {
    const jobs = o.jobs ?? new Map();
    const logs = [];
    let saved = 0;
    const fn = createRestoreMemeJobsOnBoot({
      fs: { readFileSync: () => { if (o.noFile) throw new Error('没文件'); return o.raw ?? JSON.stringify({}); } },
      log: (m) => logs.push(m),
      pruneMemeJobs: () => o.pruned === true,
      saveMemeJobs: () => { saved += 1; },
      MEME_JOB_FILE: 'D:/meme-jobs.json',
      memeJobs: jobs,
    });
    return { fn, jobs, logs, savedRef: () => saved };
  };
  const empty = mk({ noFile: true });
  empty.fn();
  assert.equal(empty.jobs.size, 0, '首次没文件就返回，不崩');
  assert.equal(empty.savedRef(), 0);
  const raw = JSON.stringify({
    'm1': { key: 'group:1', prompt: '画猫', status: 'running', memeId: null, label: '猫' },
    'm2': { key: 'group:2', status: 'sent', sent: true, memeId: 'x', label: 'y', createdAt: 5, finishedAt: 9, noticeShownAt: 7, error: null, sendError: '超时' },
    '': { key: 'x' },
    'm3': null,
    'm4': { key: 'group:4' },
  });
  const r = mk({ raw });
  r.fn();
  assert.equal(r.jobs.size, 3, '空 id / 空 job 都跳过');
  const m1 = r.jobs.get('m1');
  assert.equal(m1.status, 'failed', '上次在跑的标失败');
  assert.equal(m1.error, '桥接重启导致造表情中断（画图未完成）');
  assert.equal(m1.noticePending, true);
  assert.equal(m1.noticeShownAt, 0);
  assert.equal(typeof m1.finishedAt, 'number');
  assert.equal(m1.prompt, '画猫');
  assert.equal(m1.label, '猫');
  assert.equal(m1.sent, false);
  const m2 = r.jobs.get('m2');
  assert.equal(m2.status, 'sent', '已完成的保留原状态');
  assert.equal(m2.sent, true);
  assert.equal(m2.error, null);
  assert.equal(m2.sendError, '超时');
  assert.equal(m2.createdAt, 5);
  assert.equal(m2.finishedAt, 9);
  assert.equal(m2.noticeShownAt, 7);
  assert.equal(m2.noticePending, false);
  const m4 = r.jobs.get('m4');
  assert.equal(m4.status, 'failed', '没状态的兜底成 failed');
  assert.equal(m4.prompt, '');
  assert.equal(m4.label, '');
  assert.equal(m4.memeId, null);
  assert.equal(m4.createdAt, 0);
  assert.equal(r.savedRef(), 1);
  assert.match(r.logs[0], /\[meme\] 启动恢复：1 条上次没造完的表情任务已标记为失败/);
  // 只有 prune 变了也要落盘
  const prunedOnly = mk({ raw: JSON.stringify({ 'm9': { key: 'group:9', status: 'sent' } }), pruned: true });
  prunedOnly.fn();
  assert.equal(prunedOnly.savedRef(), 1);
  assert.equal(prunedOnly.logs.length, 0, '没有中断就不打日志');
  // 都没有变化就不落盘
  const quiet = mk({ raw: JSON.stringify({ 'm9': { key: 'group:9', status: 'sent' } }) });
  quiet.fn();
  assert.equal(quiet.savedRef(), 0);
  ok('restore-meme-jobs-on-boot：在跑的标失败并留通知、已完成的保留、空 id 跳过');
}

// 6) restore-video-jobs-on-boot
{
  const mk = (o = {}) => {
    const jobs = o.jobs ?? new Map();
    const logs = [];
    const acts = [];
    let saved = 0;
    const fn = createRestoreVideoJobsOnBoot({
      fs: { readFileSync: () => { if (o.noFile) throw new Error('没文件'); return o.raw ?? '{}'; } },
      log: (m) => logs.push(m),
      pruneVideoJobs: () => o.pruned === true,
      saveVideoJobs: () => { saved += 1; },
      VIDEO_JOB_FILE: 'D:/video-jobs.json',
      videoJobs: jobs,
      appendActivity: (m) => acts.push(m),
    });
    return { fn, jobs, logs, acts, savedRef: () => saved };
  };
  const none = mk({ noFile: true });
  none.fn();
  assert.equal(none.jobs.size, 0);
  const r = mk({ raw: JSON.stringify({
    'v1': { key: 'private:1', prompt: '转', status: 'running', seconds: 5 },
    'v2': { key: 'private:2', status: 'done', imageId: 'img', seconds: 3, createdAt: 1, finishedAt: 2, noticeShownAt: 4 },
  }) });
  r.fn();
  const v1 = r.jobs.get('v1');
  assert.equal(v1.status, 'failed');
  assert.equal(v1.error, '桥接重启导致任务中断（排队或生成未完成）');
  assert.equal(v1.noticePending, true);
  assert.equal(v1.seconds, 5);
  const v2 = r.jobs.get('v2');
  assert.equal(v2.status, 'done');
  assert.equal(v2.imageId, 'img');
  assert.equal(v2.noticeShownAt, 4);
  assert.equal(r.savedRef(), 1);
  assert.match(r.logs[0], /\[video-gen\] 启动恢复：1 条上次未完成的视频任务已标记为失败/);
  assert.match(r.acts[0], /\[video\] 启动恢复：1 条视频任务因重启中断，已标记失败/);
  // 只 prune 有变化：落盘但两条日志都不打
  const prunedOnly = mk({ raw: JSON.stringify({ 'v3': { key: 'k', status: 'done' } }), pruned: true });
  prunedOnly.fn();
  assert.equal(prunedOnly.savedRef(), 1);
  assert.deepEqual(prunedOnly.logs, []);
  assert.deepEqual(prunedOnly.acts, []);
  ok('restore-video-jobs-on-boot：在跑的标失败+活动留痕、只 prune 有变化也落盘');
}

// 7) evaluate-upgrade-all
{
  const mk = (o = {}) => {
    const cursor = new Map(o.cursor ?? [['group:1', 2], ['group:2', 1]]);
    const demoted = new Map();
    const logs = [];
    const saved = [];
    const fn = createEvaluateUpgradeAll({
      modelChainCursor: cursor,
      modelChainDemotedAt: demoted,
      log: (m) => logs.push(m),
      adaptiveRegulateCfg: o.adaptiveCfg,
      resolveModelChain: () => [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }, { provider: 'c', model: '3' }],
      modelChainIndexOf: (k) => cursor.get(k),
      pickUpgradeTarget: (k) => (k === 'group:2' ? -1 : 0),
      smartRegulate: (k) => { if (o.smartThrowsOn === k) throw new Error('评估炸了'); return o.smartSkips === k; },
      saveModelChainState: () => saved.push(1),
      bumpModelSelectionEpoch: () => saved.push('bump'),
    });
    return { fn, cursor, demoted, logs, saved, savedRef: () => saved };
  };
  const r = mk();
  assert.equal(r.fn(), 1, '只剩 group:1 可升');
  assert.equal(r.cursor.get('group:1'), 0);
  assert.equal(typeof r.demoted.get('group:1'), 'number');
  assert.equal(r.savedRef().length, 2, '落状态 + 催重选');
  assert.match(r.logs[0], /\[modelChain\] 主动升档 1 个会话：group:1 \[2\]→\[0\] a\/1/);
  // 已经在链头 / 没有更好的目标 → 0
  assert.equal(mk({ cursor: [['g', 0]] }).fn(), 0, '链头不升');
  assert.equal(mk({ cursor: [['group:2', 2]] }).fn(), 0, '没目标不升（返回 -1）');
  // smartRegulate 说它在管 → 跳过
  assert.equal(mk({ smartSkips: 'group:1' }).fn(), 0);
  // 单个 key 抛错不影响其他
  assert.equal(mk({ cursor: [['bad', 2], ['good', 2]], smartThrowsOn: 'bad' }).fn(), 1);
  // 一轮只升 maxPerRound 个
  const capped = mk({ cursor: [['k1', 2], ['k2', 2], ['k3', 2]], adaptiveCfg: () => ({ upgradeMaxPerRound: 2 }) });
  assert.equal(capped.fn(), 2, '一轮最多升 2 个，避免自己造 503');
  assert.equal(capped.cursor.get('k3'), 2, '没轮到的下一轮再说');
  // adaptiveCfg 不是函数 → 不设上限
  const noCap = mk({ cursor: [['k1', 2], ['k2', 2], ['k3', 2]], adaptiveCfg: { upgradeMaxPerRound: 1 } });
  assert.equal(noCap.fn(), 3, '配置不是函数时不按上限截断');
  ok('evaluate-upgrade-all：链头不升、目标 -1 不升、单轮上限、单 key 抛错不连累');
}

// 8) raw-config（走真 fs，用临时文件）
{
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'rawcfg-'));
  const good = nodePath.join(dir, 'good.json');
  const bom = nodePath.join(dir, 'bom.json');
  const bad = nodePath.join(dir, 'bad.json');
  nodeFs.writeFileSync(good, JSON.stringify({ a: 1 }), 'utf8');
  nodeFs.writeFileSync(bom, '\uFEFF' + JSON.stringify({ b: 2 }), 'utf8');
  nodeFs.writeFileSync(bad, '{不是 json', 'utf8');
  try {
    assert.equal(nodePath.dirname(CONFIG_PATH), ROOT, 'CONFIG_PATH 就在 src 根下');
    clearRawConfigCache();
    assert.deepEqual(readRawConfig(good), { a: 1 });
    assert.deepEqual(readRawConfig(bom), { b: 2 }, 'BOM 要剥掉，否则 JSON.parse 必挂');
    assert.equal(readRawConfig(bad), null, '坏文件降级 null，不抛');
    assert.equal(readRawConfig(nodePath.join(dir, 'nope.json')), null, '文件不存在也降级 null');
    // 缓存命中：同 mtime 复用同一对象
    const first = readRawConfig(good, { cache: true });
    const second = readRawConfig(good, { cache: true });
    assert.equal(second, first, '同 mtime 直接复用缓存对象');
    // 改文件（换 mtime + 内容）→ 缓存击穿
    nodeFs.writeFileSync(good, JSON.stringify({ a: 2 }), 'utf8');
    const later = new Date(Date.now() + 5000);
    nodeFs.utimesSync(good, later, later);
    assert.deepEqual(readRawConfig(good, { cache: true }), { a: 2 }, 'mtime 变了要重读');
    // 坏文件 + 有缓存 → 保留上次好值
    nodeFs.writeFileSync(good, '{坏', 'utf8');
    const later2 = new Date(Date.now() + 10000);
    nodeFs.utimesSync(good, later2, later2);
    assert.deepEqual(readRawConfig(good, { cache: true }), { a: 2 }, '解析失败时缓存调用点保留上次好值');
    assert.equal(readRawConfig(good), null, '没开缓存的调用点降级 null');
    clearRawConfigCache();
    assert.equal(readRawConfig(good, { cache: true }), null, '清缓存后坏文件就是 null');
  } finally {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  }
  ok('raw-config：BOM/坏文件/缺文件都降级 null、按 mtime 缓存、坏文件保留上次好值');
}

// 9) kind-ceiling-of
{
  const warns = [];
  const chain = [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }, { provider: 'c', model: '3' }];
  const mk = (o = {}) => createKindCeilingOf({
    kindOfKey: (k) => String(k ?? '').split(':')[0],
    ceilingWarn: (m) => warns.push(m),
    beforePaidChain: () => o.before ?? null,
    chainPolicy: () => o.policy ?? {},
    rawChain: () => o.chain ?? chain,
  });
  assert.equal(mk({ before: chain })(), 2, '有付费链前段就用它的最后一档');
  assert.equal(mk()('group:1'), Infinity, '没配就是无限');
  assert.equal(mk({ policy: { kindCeiling: { group: 'before-paid' } } })('group:1'), Infinity, 'before-paid 不当有界');
  assert.equal(mk({ policy: { kindCeiling: { group: 1 } } })('group:1'), 1, '数字直接当天花板');
  assert.equal(mk({ policy: { kindCeiling: { group: 'b/2' } } })('group:1'), 1, 'provider/model 定位到该档');
  const miss = mk({ policy: { kindCeiling: { group: 'zz/9' } } });
  assert.equal(miss('group:1'), Infinity, '定位不到就无限并告警');
  assert.match(warns[0], /kindCeiling\[group\]="zz\/9" 未能定位免费段边界/);
  assert.equal(mk({ policy: { kindCeiling: { group: 99 } }, chain })('group:1'), 2, '超出链长夹到最后一档');
  assert.equal(mk({ policy: { kindCeiling: { group: -3 } } })('group:1'), 0, '负数夹到 0');
  assert.equal(mk({ policy: { kindCeiling: { group: '' } } })('group:1'), Infinity, '空串走定位分支且找不到 → 无限');
  ok('kind-ceiling-of：before-paid 不伪装有界、数字/m-m 两种写法、越界夹住并告警');
}

// 10) load-quota-monitor-state
{
  const mk = (o = {}) => {
    const st = {};
    const fn = createLoadQuotaMonitorState({
      fs: {
        existsSync: () => o.exists !== false,
        readFileSync: () => { if (o.readThrows) throw new Error('坏了'); return o.raw; },
      },
      QUOTA_MONITOR_PATH: 'D:/qms.json',
      quotaMonitorState: st,
    });
    return { fn, st };
  };
  const missing = mk({ exists: false });
  missing.fn();
  assert.deepEqual(missing.st, {}, '文件不在就什么都不改');
  const full = mk({ raw: JSON.stringify({
    lastRunAt: '12345',
    results: { a: 1 },
    tiers: { b: 2 },
    probeUsage: { day: '2026-01-02', total: '7', byTarget: { t: 1 }, history: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  }) });
  full.fn();
  assert.equal(full.st.lastRunAt, 12345);
  assert.deepEqual(full.st.results, { a: 1 });
  assert.deepEqual(full.st.tiers, { b: 2 });
  assert.deepEqual(full.st.probeUsage, { day: '2026-01-02', total: 7, byTarget: { t: 1 }, history: [3, 4, 5, 6, 7, 8, 9] }, '历史只留最近 7 天');
  // 坏文件 → 吞掉
  const broken = mk({ readThrows: true });
  broken.fn();
  assert.deepEqual(broken.st, {}, '状态文件坏了不影响主流程');
  // 类型不对的字段归一
  const messy = mk({ raw: JSON.stringify({ lastRunAt: 'x', results: 'no', tiers: [], probeUsage: { day: 1, total: 'y', byTarget: [], history: 'no' } }) });
  messy.fn();
  assert.equal(messy.st.lastRunAt, 0);
  assert.deepEqual(messy.st.results, {}, 'results 不是对象就清空');
  assert.deepEqual(messy.st.tiers, [], '数组也算对象（typeof [] === "object"，现状契约）');
  assert.deepEqual(messy.st.probeUsage, { day: '1', total: 0, byTarget: [], history: [] }, 'byTarget 同样只判 typeof');
  // 没有 probeUsage 就不写这个键
  const noProbe = mk({ raw: JSON.stringify({ lastRunAt: 1 }) });
  noProbe.fn();
  assert.equal('probeUsage' in noProbe.st, false);
  ok('load-quota-monitor-state：缺文件不动、字段归一、探针历史只留 7 天');
}

// 11) vision-wrapper-for
{
  const mk = (o = {}) => createVisionWrapperFor({
    modelSeesImages: () => o.sees === true,
    VISION_WRAPPER: { enabled: o.enabled !== false, suffix: '-vision' },
    VISION_BLIND_TIERS: new Set(o.blind ?? ['blind/x']),
    VISION_TWIN_MISSING: new Set(o.missing ?? ['missing/x']),
  });
  const f = mk();
  assert.equal(f(null), null, '没选中档');
  assert.equal(mk({ enabled: false })({ provider: 'a', model: '1' }), null, '总开关关掉');
  assert.equal(f({ provider: 'a', model: '1', inherit: true }), null, '继承档不包孪生');
  assert.equal(f({ model: '1' }), null, '没 provider');
  assert.equal(f({ provider: 'a-vision', model: '1' }), null, '已经是孪生就不重复包');
  assert.equal(mk({ sees: true })({ provider: 'a', model: '1' }), null, '实测能直读图就不多此一举');
  assert.equal(f({ provider: 'blind', model: 'x' }), null, '实测失明不给勾识图');
  assert.equal(f({ provider: 'missing', model: 'x' }), null, '已确认没孪生别白试');
  assert.equal(f({ provider: 'good', model: 'm' }), 'good-vision');
  ok('vision-wrapper-for：总开关/继承/已是孪生/实测直读/失明/无孪生全挡，剩下才包');
}

// 12) build-wake-reminder-prompt-v2
{
  const mk = (o = {}) => createBuildWakeReminderPromptV2({
    TOOL_REAL_NAME_LINE: '【真名】qq_x → mcp__x\n',
    selfIdentityTextV2: () => '【身份】我是小吉\n',
    sessionKeyTokenLinesV2: (k) => `【会话】${k} token=abc\n`,
    preSleepWaitMsV2: () => o.preSleep ?? 7000,
    v2ToolEnabled: (t) => (o.enabled === undefined ? t === 'setWakeConfig' : o.enabled),
    readRoleState: () => o.role ?? { role: '' },
  });
  const noRole = mk()('group:1');
  assert.equal(noRole.startsWith('【角色】'), false);
  assert.match(noRole, /【身份】我是小吉/);
  assert.match(noRole, /【会话】group:1 token=abc/);
  assert.match(noRole, /【真名】qq_x → mcp__x/);
  assert.match(noRole, /【提醒】你还没有完成回合收尾。/);
  assert.match(noRole, /收尾/, '提醒后面必须跟一句怎么收尾');
  assert.match(noRole, /潜水前先完成沉睡前观察（观察窗口 7000ms，由桥接安排）/);
  // 有人格时先给角色行，并叮嘱只读一次
  const withRole = mk({ role: { role: '小吉' } })('private:1');
  assert.match(withRole, /^【当前角色】小吉（完整角色卡在系统提示词里/);
  assert.match(withRole, /不用反复去读/);
  // 工具没启用 → 只让 mark_read，并说明不会永眠
  const disabled = mk({ enabled: false })('group:1');
  assert.match(disabled, /不用调已读\/收尾\/唤醒工具/);
  assert.match(disabled, /不会让你一直睡着/);
  assert.equal(disabled.includes('qq_set_wake_config'), false, '换掉之后 prompt 里不该再出现这个已下线的工具名');
  ok('build-wake-reminder-prompt-v2：角色行按需出现、setWakeConfig 关掉时改口 mark_read');
}

console.log(`\n${n} 条全绿`);