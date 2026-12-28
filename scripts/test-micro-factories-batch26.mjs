// batch26：再掏 11 个 ≤53 行、原本 10% 上下的小工厂，桩依赖 + 真跑。
// 这些文件全是 `createXxx(deps)` 形态：把依赖桩掉，就能把每条分支都走一遍。
import assert from 'node:assert/strict';

import { createSpeakGateBlockV2 } from '../src/bridge-speak-gate-block-v2.js';
import { createToModelMedia } from '../src/bridge-to-model-media.js';
import { createAppendRecentMessage } from '../src/bridge-append-recent-message.js';
import { createEnqueuePendingWakeReasonV2 } from '../src/bridge-enqueue-pending-wake-reason-v2.js';
import { createRoleRawContent } from '../src/bridge-role-raw-content.js';
import { createSummarizeAndDeleteSlangSession } from '../src/bridge-summarize-and-delete-slang-session.js';
import { createGatewayLimits } from '../src/bridge-gateway-limits.js';
import { createBeginVideoGifJob } from '../src/bridge-begin-video-gif-job.js';
import { createBuildChatDirectoryLine } from '../src/bridge-build-chat-directory-line.js';
import { createSearchMemes } from '../src/bridge-search-memes.js';
import { createFormatParticipationV2 } from '../src/bridge-format-participation-v2.js';
import { venueOf } from '../src/bridge-pure-utils-misc.js';

let n = 0;
const ok = (label) => { n += 1; console.log(`  ✓ ${label}`); };

// 1) speak-gate-block-v2
{
  const logs = [];
  let saved = 0;
  const seen = [];
  const mk = (o = {}) => createSpeakGateBlockV2({
    resolveSpeakConfig: () => o.sc ?? { enabled: true, ttlMs: 60000 },
    shouldRequireSpeech: (args) => { seen.push(args); return o.blocked !== false; },
    log: (m) => logs.push(m),
    speakBlockMessage: ({ reason, unreadCount }) => `【先说一句】${reason}/${unreadCount}`,
    saveSocialV2State: () => { saved += 1; },
    cfg: o.cfg ?? { socialV2: { wake: {} } },
  });
  assert.equal(mk()(null, false), '', '没 st 直接放行');
  assert.equal(mk()({ wakeTurn: 'x' }, false), '', 'wakeTurn 不是对象也放行');
  assert.equal(mk()({ wakeTurn: {} }, false), '', '没有未读就没有这笔账');
  assert.equal(mk()({ wakeTurn: {}, unread: [] }, false), '');
  assert.equal(mk()({ wakeTurn: { gateWarned: true }, unread: [1] }, false), '', '只提醒一次');
  assert.equal(mk({ blocked: false })({ wakeTurn: { reason: 'message', hadUnread: true, sent: 0, at: 1 }, unread: [1, 2] }, false), '', '闸门判不拦就放行');
  const st = { wakeTurn: { reason: 'message', hadUnread: true, sent: 0, at: 1 }, unread: [1, 2], preSleepWaitObservedAt: 999 };
  const msg = mk()(st, true);
  assert.equal(msg, '【先说一句】message/2');
  assert.equal(st.wakeTurn.gateWarned, true, '拦一次就记账，下次不再拦');
  assert.equal(saved, 1);
  assert.match(logs[0], /醒来说话闸门拦下 message：还有 2 条未读但本轮一句没说/);
  // 参数口径：allowedSilent / sent / ttl / 观察过期时间默认 30 分钟
  const last = seen[seen.length - 1];
  assert.equal(last.allowedSilent, true);
  assert.equal(last.sentCount, 0);
  assert.equal(last.ttlMs, 60000);
  assert.equal(last.observedAt, 999);
  assert.equal(last.observationTtlMs, 30 * 60 * 1000, '没配就默认 30 分钟');
  assert.equal(mk({ cfg: { socialV2: { wake: { observationTtlMs: '90' } } } })({ wakeTurn: { reason: 'r' }, unread: [1] }, false), '【先说一句】r/1');
  assert.equal(seen[seen.length - 1].observationTtlMs, 90, '字符串数字也认');
  assert.equal(mk()({ wakeTurn: {}, unread: [1] }, false), '【先说一句】undefined/1');
  assert.match(logs.at(-1), /醒来说话闸门拦下 未知原因：还有 1 条未读/, '没有 reason 时日志写「未知原因」');
  ok('speak-gate-block-v2：空轮/无未读/已提醒/不拦都放行，拦一次就记账');
}

// 2) to-model-media
{
  const logs = [];
  const mk = (o = {}) => createToModelMedia({
    sniffImage: (buf) => { if (o.sniffThrows) throw new Error('认不出来'); return o.info ?? null; },
    normalizeImageForModel: async (buf, mime, opts) => { if (o.normImpl) return o.normImpl(opts); return { ok: true, buffer: Buffer.from('n'), mimeType: 'image/png', note: o.note }; },
    log: (m) => logs.push(m),
    describeAnimatedForModel: async () => o.described ?? null,
    cacheModelMedia: () => (o.cachePath === undefined ? 'D:/cache/a.png' : o.cachePath),
    VIDEO_DESCRIBE: { enabled: o.videoEnabled !== false },
    modelMediaLimits: { maxSide: 1024 },
  });
  const animated = { animated: true };
  const r1 = await mk({ info: animated, described: { text: '它在转', note: '3 帧' } })(Buffer.from('x'), 'image/gif', '动图');
  assert.deepEqual(r1, { ok: true, described: true, description: '它在转', note: '3 帧，已按时间轴转述', mimeType: 'text/plain' }, '动图直读成功就不再拼图');
  const r2 = await mk({ info: animated, described: null, note: '已缩到 1024' })(Buffer.from('x'), 'image/gif', '动图');
  assert.equal(r2.localPath, 'D:/cache/a.png', '直读失败退化拼图并落盘');
  assert.match(logs[0], /\[media\] 动图: 已缩到 1024/);
  assert.equal(await mk({ info: animated, described: { text: 'a', note: 'b' }, videoEnabled: false })(Buffer.from('x'), 'image/gif').then((r) => r.described), undefined, 'video=false 不走直读');
  // options.enabled=false 与 video=false 等效
  const r3 = await mk({ info: animated, described: { text: 'a', note: 'b' } })(Buffer.from('x'), 'image/gif', '图片', { enabled: false });
  assert.equal(r3.described, undefined);
  const r4 = await mk({ sniffThrows: true })(Buffer.from('x'), 'image/png');
  assert.equal(r4.ok, true, 'sniffImage 抛错不影响后续');
  const r5 = await mk({ normImpl: () => ({ ok: false, error: '太大' }) })(Buffer.from('x'), 'image/png', '图片');
  assert.deepEqual(r5, { ok: false, error: '太大' });
  assert.match(logs[logs.length - 1], /\[media\] 图片 不提供：太大/);
  const r6 = await mk({ cachePath: null })(Buffer.from('x'), 'image/png');
  assert.equal(r6.localPath, undefined, '落盘失败就不带 localPath');
  assert.equal(await mk({ info: { animated: true }, described: null })(Buffer.from('x'), 'image/gif').then((r) => r.ok), true);
  ok('to-model-media：动图先走时间轴直读、退化拼图、失败只打日志、落盘在归一化之后');
}

// 3) append-recent-message
{
  const calls = [];
  const social = { recentMessages: new Map() };
  const mk = (o = {}) => createAppendRecentMessage({
    truncateText: (s, max) => (s.length > max ? `${s.slice(0, max)}…` : s),
    updateAffinityForMessage: (...a) => calls.push(['affinity', ...a]),
    recordRelationshipSignals: (...a) => calls.push(['rel', ...a]),
    updateEmotionForMessage: (...a) => calls.push(['emo', ...a]),
    social,
    cfg: o.cfg ?? { social: { contextWindow: 15 } },
  });
  mk()('group:1', '老魏', '[引用 她：原文]正文', '正文', true, true, [{ url: 'u' }], 'm1', 10086);
  const arr = social.recentMessages.get('group:1');
  assert.equal(arr.length, 1);
  const m = arr[0];
  assert.equal(m.sender, '老魏');
  assert.equal(m.qq, '10086');
  assert.equal(m.text, '[引用 她：原文]正文');
  assert.equal(m.plain, '正文');
  assert.equal(m.quoteTargetIsSelf, true);
  assert.equal(m.isOwner, true);
  assert.equal(m.hasMedia, true);
  assert.equal(m.messageId, 'm1');
  assert.deepEqual(m.media, [{ url: 'u' }]);
  assert.equal(typeof m.time, 'number');
  assert.deepEqual(calls.map((c) => c[0]), ['affinity', 'rel', 'emo']);
  assert.deepEqual(calls[0], ['affinity', 'group:1', '老魏', '正文', true], '记账只吃正文，引用里的旧话不算账');
  // 缺省参数：plain 回落 textContent、media 非数组归一空、messageId 空串
  mk()('group:2', '小李', '只有正文');
  const m2 = social.recentMessages.get('group:2')[0];
  assert.equal(m2.plain, '只有正文');
  assert.equal(m2.qq, '', '没有 senderQq 就空串');
  assert.deepEqual(m2.media, []);
  assert.equal(m2.hasMedia, false);
  assert.equal(m2.messageId, '');
  assert.equal(m2.quoteTargetIsSelf, false);
  assert.equal(m2.isOwner, false);
  // 截断（>200 走 truncateText）
  mk()('group:3', '人', 'x'.repeat(300), 'y'.repeat(300));
  const m3 = social.recentMessages.get('group:3')[0];
  assert.equal(m3.text.length, 201);
  assert.match(m3.text, /…$/);
  // 上限：max(50, contextWindow*2)，默认 15 → 50
  for (let i = 0; i < 60; i += 1) mk()('group:4', '人', `第${i}条`);
  assert.equal(social.recentMessages.get('group:4').length, 50, '默认窗口 15 → 上限 50 条');
  assert.equal(social.recentMessages.get('group:4').at(-1).text, '第59条', '超上限从最老的丢');
  for (let i = 0; i < 10; i += 1) mk({ cfg: { social: { contextWindow: 40 } } })('group:5', '人', `第${i}条`);
  assert.equal(social.recentMessages.get('group:5').length, 10);
  ok('append-recent-message：三笔记账只吃正文、qq 留给唤醒用、上限 max(50, 窗口×2)');
}

// 4) enqueue-pending-wake-reason-v2
{
  const stats = { expired: 0, enqueued: 0, merged: 0 };
  const now = Date.now();
  const mk = (o = {}) => createEnqueuePendingWakeReasonV2({
    pendingWakeTtlMsV2: () => o.ttl ?? 60000,
    isTimerWakeReason: (r) => String(r).endsWith('-timer'),
    mergeMessageWakeReasonV2: (st, reason, seq, t) => {
      if (o.noMerge) return false;
      const hit = st.pendingWakeReasons.find((r) => r && r.merged === true);
      if (hit) { hit.seq = Math.max(hit.seq, seq); hit.at = t; return false; }
      st.pendingWakeReasons.push({ reason, seq, at: t, firstAt: t, merged: true });
      return true;
    },
    pendingWakeStats: stats,
  });
  const st = {};
  mk()(st, 'message', 3);
  assert.equal(Array.isArray(st.pendingWakeReasons), true, '没数组就建一个');
  assert.equal(st.pendingWakeReasons.length, 1);
  assert.equal(stats.enqueued, 1);
  assert.equal(stats.merged, 1);
  assert.equal(st.pendingWakeReasons[0].merged, true);
  mk()(st, 'message', 5);
  assert.equal(st.pendingWakeReasons.length, 1, '消息类折叠进同一条');
  assert.equal(st.pendingWakeReasons[0].seq, 5);
  assert.equal(stats.merged, 1, '第二次合并返回 false 不计');
  // 定时器类：同 reason 去重，firstAt 不被刷新
  const st2 = { pendingWakeReasons: [{ reason: 'diary-timer', seq: 1, at: now - 1000, firstAt: now - 5000 }] };
  mk()(st2, 'diary-timer', 9);
  assert.equal(st2.pendingWakeReasons.length, 1);
  assert.equal(st2.pendingWakeReasons[0].seq, 9);
  assert.equal(st2.pendingWakeReasons[0].firstAt, now - 5000, 'firstAt 是首次入队时间，绝不被刷新');
  assert.equal(st2.pendingWakeReasons[0].at > now - 1000, true);
  // 新定时器原因 → 新增；过期消息类清掉
  const st3 = { pendingWakeReasons: [{ reason: 'x', at: now - 999999 }, { reason: 'diary-timer', at: 0, firstAt: 0 }, { nope: 1 }, null] };
  const expBefore = stats.expired;
  mk()(st3, 'wake-timer', 2);
  assert.equal(stats.expired - expBefore, 3, '过期/无时间戳/非法项都算清掉');
  assert.equal(st3.pendingWakeReasons.length, 2, '定时器类不过期（at=0 也留）+ 新增一条');
  // 有界：超过 20 条裁掉最老
  const st4 = { pendingWakeReasons: [] };
  for (let i = 0; i < 25; i += 1) mk()(st4, `t${i}-timer`, i);
  assert.equal(st4.pendingWakeReasons.length, 20, '队列最多 20 条');
  assert.equal(st4.pendingWakeReasons.at(-1).reason, 't24-timer');
  // 消息类只靠 mergeMessageWakeReasonV2 入队；它不接就一条都不加（现状契约）
  const st5 = { pendingWakeReasons: [] };
  for (let i = 0; i < 25; i += 1) mk({ noMerge: true })(st5, 'message', i);
  assert.equal(st5.pendingWakeReasons.length, 0, '消息类不走 merge 就不入队');
  assert.equal(stats.merged, 1, '也不计合并次数');
  // 而 merge 一直判 true 时靠 20 条上限兜住
  const st6 = { pendingWakeReasons: [] };
  const alwaysNew = createEnqueuePendingWakeReasonV2({
    pendingWakeTtlMsV2: () => 60000,
    isTimerWakeReason: () => false,
    mergeMessageWakeReasonV2: (s2, reason, seq, t) => { s2.pendingWakeReasons.push({ reason, seq, at: t, firstAt: t, merged: true }); return true; },
    pendingWakeStats: { expired: 0, enqueued: 0, merged: 0 },
  });
  for (let i = 0; i < 25; i += 1) alwaysNew(st6, 'message', i);
  assert.equal(st6.pendingWakeReasons.length, 20, '消息类洪峰也被 20 条上限裁掉最老的');
  assert.equal(st6.pendingWakeReasons.at(-1).seq, 24);
  ok('enqueue-pending-wake-reason-v2：消息折叠、定时器去重且 firstAt 不刷新、队列封顶 20');
}

// 5) role-raw-content
{
  const ROLES_DIR = 'C:\\roles';
  const mk = (o = {}) => {
    let cache = { key: '', raw: '' };
    const reads = [];
    let joinOverride = null;
    const path = {
      sep: '\\',
      join: (...a) => (joinOverride ?? a.join('\\')),
      resolve: (p) => p,
    };
    const fn = createRoleRawContent({
      sanitizeRoleName: (n2) => (o.sanitize ? o.sanitize(n2) : String(n2)),
      path,
      fs: {
        existsSync: () => o.exists !== false,
        statSync: (p) => { if (o.statThrows) throw new Error('stat 挂了'); return { mtimeMs: p === ROLES_DIR + '\\a.md' ? 111 : 222, size: p === ROLES_DIR + '\\a.md' ? 10 : 20 }; },
        readFileSync: (p, enc) => { assert.equal(enc, 'utf8'); reads.push(p); return o.raw ?? '# 人格卡'; },
      },
      setRoleHintCache: (v) => { cache = v; },
      getRoleHintCache: () => cache,
      readRoleState: () => (o.roleState ?? { role: 'a' }),
      ROLES_DIR,
      ROLE_STATE_FILE: 'C:\\state\\current-role.json',
    });
    return { fn, reads, cacheRef: () => cache, setJoin: (v) => { joinOverride = v; } };
  };
  assert.equal(mk({ roleState: {} }).fn(), '', '没选人格就是空');
  assert.equal(mk({ roleState: { role: 'a/../b' } }).fn(), '', '带 .. 的名字直接拒');
  const esc = mk({});
  esc.setJoin('/srv/\evil\\a.md');
  assert.equal(esc.fn(), '', '解析后跑出 roles 目录也拒（防线在校验，不靠信任）');
  assert.equal(mk({ exists: false }).fn(), '', '文件不存在就是空');
  assert.equal(mk({ statThrows: true }).fn(), '', 'stat 抛错吞掉');
  const hit = mk({});
  assert.equal(hit.fn(), '# 人格卡');
  assert.equal(hit.reads.length, 1);
  assert.deepEqual(hit.cacheRef(), { key: 'a:222:20:111:10', raw: '# 人格卡' }, '缓存 key 带文件名+mtime+size');
  assert.equal(hit.fn(), '# 人格卡');
  assert.equal(hit.reads.length, 1, '同一 key 直接吃缓存，不重复读盘');
  ok('role-raw-content：读侧也校验人格名、缓存 key 带名字与体积、异常一律空');
}

// 6) summarize-and-delete-slang-session
{
  const lines = [];
  const logs = [];
  const archived = [];
  const deleted = [];
  const mk = (o = {}) => createSummarizeAndDeleteSlangSession({
    locateSlangSessionFile: () => (o.noFile ? null : 'D:/sessions/s1.json'),
    fs: { readFileSync: () => { if (o.readThrows) throw new Error('读不了'); return JSON.stringify({ record: { a: 1 } }); } },
    summarizeSessionRecord: ({ record, sessionId }) => { assert.equal(sessionId, 's1'); assert.deepEqual(record, { a: 1 }); return { candidates: o.cands ?? [], researched: [], summary: '摘要' }; },
    appendJsonLine: (p, body) => lines.push({ p, body }),
    lastJsonLineMatches: () => o.readbackOk !== false,
    log: (m) => logs.push(m),
    deleteSlangSessionFiles: (id, file) => deleted.push({ id, file }),
    archiveMachineSession: (...a) => archived.push(a),
    buildSlangMeaningMap: () => (o.meaning ? new Map([['梗A', '意思是A']]) : new Map()),
    SLANG_SUMMARY_FILE: 'D:/out/summary.jsonl',
    SLANG_PURGE_MANIFEST: 'D:/out/purge.jsonl',
    api: { workspace: { archiveSession: async ({ sessionId }) => { archived.push(['api', sessionId]); if (o.archiveThrows) throw new Error('控制台挂了'); return {}; } } },
    withTimeout: async (p) => p,
    DSH_CONTROL_TIMEOUT_MS: 5000,
  });
  assert.equal(await mk({ noFile: true })('s1'), false, '定位不到文件就只归档');
  assert.deepEqual(archived[0], ['s1', 'slang-agent']);
  lines.length = 0;
  assert.equal(await mk({ cands: ['梗A', '梗B'], meaning: true })('s1'), true);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].p, 'D:/out/summary.jsonl');
  assert.deepEqual(lines[0].body.candidates, ['梗A（意思是A）', '梗B'], '有释义就拼在后面');
  assert.equal(lines[1].p, 'D:/out/purge.jsonl');
  assert.deepEqual(Object.keys(lines[1].body).sort(), ['purgedAt', 'sessionId', 'summaryShown', 'why']);
  assert.equal(lines[1].body.why, 'session-invalidated');
  assert.deepEqual(deleted.at(-1), { id: 's1', file: 'D:/sessions/s1.json' });
  assert.match(logs.at(-1), /黑话会话作废 → 已摘要入库并删除 s1（候选 2 \/ 考究 0）/);
  // 回读校验不过 → 抛进 catch，不删
  lines.length = 0;
  assert.equal(await mk({ readbackOk: false })('s1'), false);
  assert.match(logs.at(-1), /黑话会话摘要删除失败 s1: 摘要回读校验未通过/);
  // 控制台归档失败只留痕，仍继续删
  assert.equal(await mk({ archiveThrows: true })('s1'), true);
  assert.match(logs.at(-2), /归档黑话会话失败（仍继续删除）s1: 控制台挂了/);
  assert.equal(await mk({ readThrows: true })('s1'), false);
  ok('summarize-and-delete-slang-session：释义拼注、回读校验不过不删、归档失败仍删');
}

// 7) gateway-limits
{
  const GW_DEFAULT_CONCURRENCY = { a: 1 };
  const GW_DEFAULT_RPM = { a: 60 };
  const mk = (cfg) => createGatewayLimits({ cfg, GW_DEFAULT_CONCURRENCY, GW_DEFAULT_RPM })();
  const d = mk({});
  assert.equal(d.deadlineMs, 90000);
  assert.equal(d.maxAttempts, 3);
  assert.equal(d.defaultConcurrency, 4);
  assert.equal(d.tierTimeoutMs, 35000);
  assert.equal(d.bigRequestTierTimeoutMs, 20000);
  assert.equal(d.reserveMs, 35000);
  assert.equal(d.bufferStreams, true);
  assert.deepEqual(d.concurrency, GW_DEFAULT_CONCURRENCY, '没配就原样给默认表');
  assert.deepEqual(d.rpm, GW_DEFAULT_RPM);
  const c = mk({ dsh: { gateway: { deadlineMs: 5000, maxAttempts: '2', defaultConcurrency: 8, tierTimeoutMs: 1000, bigRequestTierTimeoutMs: 500, reserveMs: 10, bufferStreams: false, providerConcurrency: { b: 2 }, providerRpm: { b: 30 } } } });
  assert.equal(c.deadlineMs, 5000);
  assert.equal(c.maxAttempts, 2, '字符串数字也认');
  assert.equal(c.defaultConcurrency, 8);
  assert.equal(c.tierTimeoutMs, 1000);
  assert.equal(c.bigRequestTierTimeoutMs, 500);
  assert.equal(c.reserveMs, 10);
  assert.equal(c.bufferStreams, false, '显式 false 才关缓冲');
  assert.deepEqual(c.concurrency, { a: 1, b: 2 }, '按档覆盖，不是整表替换');
  assert.deepEqual(c.rpm, { a: 60, b: 30 });
  // 非法/负数/非对象一律回落默认
  const bad = mk({ dsh: { gateway: { deadlineMs: -1, maxAttempts: 0, providerConcurrency: 'x', providerRpm: [] } } });
  assert.equal(bad.deadlineMs, 90000);
  assert.equal(bad.maxAttempts, 3);
  assert.deepEqual(bad.concurrency, GW_DEFAULT_CONCURRENCY);
  assert.deepEqual(bad.rpm, GW_DEFAULT_RPM);
  assert.equal(mk({ dsh: 'x' }).deadlineMs, 90000, 'gateway 不是对象也不炸');
  ok('gateway-limits：默认表 + 按档覆盖 + 非法值回落，缓冲默认开');
}

// 8) begin-video-gif-job
{
  const mk = (o = {}) => {
    const jobs = o.jobs ?? new Map();
    const times = o.times ?? new Map();
    const pending = o.pending ?? new Map();
    const ran = [];
    let saved = 0;
    const fn = createBeginVideoGifJob({
      crypto: { randomBytes: () => Buffer.from([0xab, 0xcd, 0xef]) },
      saveVideoJobs: () => { saved += 1; },
      runVideoGifJob: (job) => { ran.push(job.jobId); return Promise.resolve(); },
      VIDEO_GEN: { enabled: o.enabled !== false },
      videoJobs: jobs,
      videoGenTimes: times,
      videoGenPending: pending,
    });
    return { fn, jobs, times, ran, savedRef: () => saved };
  };
  assert.throws(() => mk({ enabled: false }).fn('group:1', '画个'), /视频模式动图已在配置里关闭/, '关了就不许开');
  assert.throws(() => mk().fn('group:1', '   '), /prompt 不能为空/);
  const running = new Map([['vg-1', { jobId: 'vg-1', key: 'group:1', status: 'running' }]]);
  const re = mk({ jobs: running }).fn('group:1', '画个');
  assert.equal(re.reused, true, '同会话已有在跑的就复用');
  assert.equal(re.job.jobId, 'vg-1');
  const now = Date.now();
  const quota = new Map([['group:2', [now - 1000, now - 2000]]]);
  assert.throws(() => mk({ times: quota }).fn('group:2', '画个'), /10 分钟最多 2 条/, '10 分钟 2 条上限');
  const pend = new Map([['group:3', 2]]);
  assert.throws(() => mk({ pending: pend }).fn('group:3', '画个'), /10 分钟最多 2 条/, '在途也算额度');
  const old = new Map([['group:4', [now - 700000, now - 800000]]]);
  const r = mk({ times: old }).fn('group:4', '  一只猫在跳舞  ');
  assert.equal(r.reused, false);
  assert.equal(r.job.key, 'group:4');
  assert.equal(r.job.prompt, '一只猫在跳舞', 'prompt 去空格');
  assert.equal(r.job.status, 'running');
  assert.equal(r.job.noticePending, false);
  assert.equal(r.job.noticeShownAt, 0);
  assert.equal(r.job.imageId, null);
  assert.match(r.job.jobId, /^vg-[0-9a-z]+-abcdef$/);
  assert.equal(r.job.seconds, null);
  ok('begin-video-gif-job：关闭/prompt 空/在同跑/额度三档拦截，额度只检查不记账');
}

// 9) build-chat-directory-line
{
  const owner = 10086;
  const mk = (o = {}) => createBuildChatDirectoryLine({
    ownPrivateKeySet: () => new Set([owner, 20001]),
    isOwnPrivateKey: (k) => o.own === undefined ? k === `private:${owner}` || k === 'private:20001' : o.own,
    cfg: o.cfg ?? { ownerQQ: owner, allow: { groups: ['111', 'x', 0, '222'], private: [10086, 20001, 30003] }, socialV2: {} },
  });
  assert.equal(mk({ cfg: { socialV2: { crossChat: { enabled: false } }, allow: {} } })('private:10086'), '', '跨窗口关掉就整段不注入');
  assert.equal(mk({ own: false })('private:30003'), '', '第三方私聊不注入、也不授权主动发');
  const priv = mk()('private:10086');
  assert.match(priv, /【你的窗口】你不只活在当前这个窗口里/);
  assert.match(priv, /- 群 111/);
  assert.match(priv, /- 群 222/, '群号过滤掉非法值');
  assert.match(priv, /- 私聊 …0001/, '隔壁窗口按尾号 4 位列出');
  assert.match(priv, /此刻这个窗口只有你和对方一个人/, '私聊要标明此刻一对一，列出的群不是在场听你说话的人');
  assert.equal(priv.includes('（老大本人）'), false, '当前窗口就是老大，不会把自己再标一遍');
  const fromOther = mk()('private:20001');
  assert.match(fromOther, /- 私聊 …0086（老大本人）/, '在别的窗口里就把老大本人标出来');
  assert.match(priv, /想看看别的窗口在聊什么：先 go_there 到那个窗口，再用 read_chat/);
  assert.match(priv, /别串台：在哪个窗口说话，就是那个窗口里的你。/);
  assert.equal(priv.endsWith('\n\n'), true, '末尾留两个换行给下一段');
  assert.equal(mk({ cfg: { ownerQQ: owner, allow: { groups: [], private: [owner] }, socialV2: {} } })('private:10086'), '', '只剩自己一个窗口就不必注入');
  const grp = mk()('group:111');
  assert.match(grp, /【你的窗口】你现在在群里，另外还有你自己的窗口：私聊 …0086（老大）、私聊 …0001/);
  assert.match(grp, /私聊里的话是私房话，不要搬到群里/, '群里强调私聊是私房话');
  assert.equal(grp.includes('30003'), false, '群里绝不暴露第三方真人私聊');
  assert.equal(mk({ cfg: { ownerQQ: owner, allow: { groups: [111], private: [] }, socialV2: {} } })('group:111'), '', '只有一个群又没别的窗口就不注入');
  assert.match(mk({ cfg: { ownerQQ: owner, allow: { groups: [111, 222], private: [] }, socialV2: {} } })('group:111'), /另外还有你自己的窗口。/, '多个群也值得说一句');
  ok('build-chat-directory-line：私聊只给自己人、群里不暴露真人私聊、只剩一个窗口就不注入');
}

// 10) search-memes
{
  const idx = {
    memes: [
      { rel: 'a/1.gif', label: '笑死', category: '笑', bytes: 100 },
      { rel: 'a/2.gif', label: '大笑', category: '笑', bytes: 9000000 },
      { rel: 'a/3.gif', label: '猫猫', category: '猫', bytes: 300, note: 'x' },
      { rel: 'gone.gif', label: '没了', category: '猫', bytes: 10 },
    ],
    categories: { 笑: '搞笑/乐子', 猫: '动物' },
  };
  const mk = (o = {}) => createSearchMemes({
    loadMemeIndex: () => idx,
    resolveMemeFile: (rel) => rel !== 'gone.gif',
    aliasCategoriesFor: (q) => (q === '乐子' ? ['笑'] : []),
    memePublicView: (m) => ({ rel: m.rel, label: m.label, category: m.category, bytes: m.bytes }),
    cfg: o.cfg ?? { socialV2: { memes: {} } },
  });
  const all = mk()({});
  assert.equal(all.total, 3, '取不到文件的先剔掉');
  assert.deepEqual(all.items.map((i) => i.rel), ['a/1.gif', 'a/3.gif', 'a/2.gif'], '可发的在前，同档按体积升序');
  assert.equal(all.truncated, false);
  assert.equal(all._all.length, 3);
  assert.equal(mk()({ category: '猫' }).total, 1);
  assert.deepEqual(mk()({ query: '笑死' }).items.map((i) => i.rel), ['a/1.gif'], '按 label 匹配');
  assert.deepEqual(mk()({ query: '动物' }).items.map((i) => i.rel), ['a/3.gif'], '按分类描述匹配');
  assert.deepEqual(mk()({ query: '乐子' }).items.map((i) => i.rel), ['a/1.gif', 'a/2.gif'], '别名分类也认');
  assert.equal(mk()({ query: '不存在的词' }).total, 0);
  const lim = mk()({ limit: 1 });
  assert.equal(lim.items.length, 1);
  assert.equal(lim.truncated, true);
  assert.equal(mk()({ limit: 0 }).items.length, 3, 'limit 非法回落 30');
  assert.equal(mk()({ limit: 999 }).items.length, 3, 'limit 封顶 100');
  // maxBytes 配小 → 超过的全排在后面
  assert.deepEqual(mk({ cfg: { socialV2: { memes: { maxBytes: 200 } } } })({}).items.map((i) => i.rel), ['a/1.gif', 'a/3.gif', 'a/2.gif']);
  ok('search-memes：剔取不到的文件、可发的优先、体积升序、分类/别名/描述三种匹配');
}

// 11) format-participation-v2
{
  const RealDate = Date;
  const fixed = new RealDate(2025, 0, 2, 20, 0, 0).getTime();
  class FakeDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
    static now() { return fixed; }
  }
  globalThis.Date = FakeDate;
  try {
    const min = 60 * 1000;
    const msg = (over) => ({ time: fixed - min, isSelf: false, sender: 'a', plain: 'hi', ...over });
    const mk = (o = {}) => createFormatParticipationV2({
      isDirectedAtAi: (t) => String(t).includes('小吉'),
      scopeCfg: () => ({ on: () => o.participation !== false }),
    });
    assert.equal(mk()(null, 'group:1'), '', '没状态就是空');
    assert.equal(mk({ participation: true })({ recentMessages: [msg({}), msg({})], unread: [] }, 'private:10086'), '', '一对一私聊不注群聊参与度，开关开着也硬不注入');
    assert.equal(mk({ participation: false })({ recentMessages: [] }, 'group:1'), '', '私聊/关掉的场景不注入');
    assert.equal(mk()({ recentMessages: [] }, 'group:1'), '', '一小时里谁都没说就不注入');
    const direct = mk()({ recentMessages: [msg({})], unread: [{ plain: '小吉你在吗' }] }, 'group:1');
    assert.match(direct, /【参与度参考】你最近 1 小时发言 0 次，群友发言 1 条；近5分钟群聊 1 条\/1人/);
    assert.match(direct, /有人直接找你，优先回应/);
    const spam = mk()({ recentMessages: [msg({ isSelf: true, time: fixed - 10000 }), msg({ isSelf: true, time: fixed - 20000 })], unread: [] }, 'group:1');
    assert.match(spam, /你刚刚已经连回过好几次了/, '2 分钟内连回两次就要收一点');
    // 「刚说过话」认的是 lastAiReplyAt（上次开口时间），不是消息时间
    const justSpoke = mk()({ recentMessages: [msg({ isSelf: true, time: fixed - 30000 })], lastAiReplyAt: fixed - 30000, unread: [] }, 'group:1');
    assert.match(justSpoke, /你刚说过话，先听一会儿/);
    const heavy = mk()({ recentMessages: [0, 1, 2, 3, 4].map((i) => msg({ isSelf: true, time: fixed - (10 + i) * min })), unread: [] }, 'group:1');
    assert.match(heavy, /你最近发言偏多/, '1 小时里 5 次以上发言');
    const active = mk()({
      recentMessages: [
        ...Array.from({ length: 6 }, (_, i) => msg({ sender: `u${i}`, time: fixed - 30000 - i * 1000 })),
        msg({ sender: 'u0', time: fixed - min }),
      ],
      unread: [],
    }, 'group:1');
    assert.match(active, /群聊正热（近5分钟7条\/6人在聊）/, '5 分钟 6 条以上且 3 人以上就报热闹');
    const busy = mk()({ recentMessages: Array.from({ length: 12 }, (_, i) => msg({ time: fixed - (10 + i) * min })), unread: [] }, 'group:1');
    assert.match(busy, /群聊很热闹但没叫你/, '一小时 12 条但近 5 分钟不热、也没叫自己');
    const cold = mk()({ recentMessages: [msg({ isSelf: true, time: fixed - 30 * min }), msg({ isSelf: true, time: fixed - 40 * min })], lastAiReplyAt: fixed - 30 * min, unread: [] }, 'group:1');
    assert.match(cold, /群聊有点冷，不要一个人撑场/, '只有自己在说、别人不足 3 条 → 别一个人撑场');
    const cold2 = mk()({ recentMessages: [msg({ isSelf: true, time: fixed - 20 * min }), msg({ isSelf: true, time: fixed - 30 * min })], unread: [] }, 'group:1');
    assert.match(cold2, /群聊有点冷，不要一个人撑场/);
    const needMe = mk()({ recentMessages: [
      msg({ isSelf: true, time: fixed - 20 * min }),
      ...Array.from({ length: 11 }, (_, i) => msg({ time: fixed - (10 + i) * min })),
    ], unread: [] }, 'group:1');
    assert.match(needMe, /这轮可以简短接一句，别潜水/, '自己刚说过一次、群里又攒了 10 条以上 → 该接一句');
    // 没有 sender 也没有 user_id 时归成同一个「?」，只算 1 人
    const noSender = mk()({ recentMessages: [msg({ sender: undefined, user_id: undefined, time: fixed - 60000 })], unread: [] }, 'group:1');
    assert.match(noSender, /近5分钟群聊 1 条\/1人/, '认不出人也不炸，归成 1 人');
    assert.equal(noSender.includes('undefined'), false);
    ok('format-participation-v2：三种硬提示优先、热闹/冷场分档、人头顶 ? 兜底');
  } finally {
    globalThis.Date = RealDate;
  }
}

// 12) venueOf：场所判据三类互斥
{
  const g = venueOf('group:<group-id>');
  assert.equal(g.kind, 'group');
  assert.equal(g.isGroup, true);
  assert.equal(g.isPrivate, false);
  assert.equal(g.audience, 'multi');
  const p = venueOf('private:<qq-id>');
  assert.equal(p.kind, 'private');
  assert.equal(p.isPrivate, true);
  assert.equal(p.isGroup, false);
  assert.equal(p.audience, 'one-on-one');
  const o = venueOf('');
  assert.equal(o.kind, 'other');
  assert.equal(o.isGroup, false);
  assert.equal(o.isPrivate, false);
  assert.equal(o.audience, 'unknown');
  ok('venueOf：群聊/私聊/认不出三类互斥，受众标注各自收敛');
}

console.log(`\n${n} 条全绿`);