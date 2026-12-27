// 微型搬运工厂批量直测（第 11 批）：20 个单函数模块。
import assert from 'node:assert/strict';
import nodePath from 'node:path';

import { createIssueToolToken } from '../src/bridge-issue-tool-token.js';
import { createSyncTokenToFile } from '../src/bridge-sync-token-to-file.js';
import { createApplyStickerNoteV2 } from '../src/bridge-apply-sticker-note-v2.js';
import { createHideArchivedProjection } from '../src/bridge-hide-archived-projection.js';
import { createIsDirectAddress } from '../src/bridge-is-direct-address.js';
import { createPruneGeneratedImages } from '../src/bridge-prune-generated-images.js';
import { createPluginProxyWorkspace } from '../src/bridge-plugin-proxy-workspace.js';
import { createGetStickerImageData } from '../src/bridge-get-sticker-image-data.js';
import { createSaveVideoJobs } from '../src/bridge-save-video-jobs.js';
import { createNoteSlangResearchFailure } from '../src/bridge-note-slang-research-failure.js';
import { createNotifyOwnerOutboundBlocked } from '../src/bridge-notify-owner-outbound-blocked.js';
import { createAutoViewedDesc } from '../src/bridge-auto-viewed-desc.js';
import { createWaitLearnerTurn } from '../src/bridge-wait-learner-turn.js';
import { createBuildProactivePrompt } from '../src/bridge-build-proactive-prompt.js';
import { createIsModelPaused } from '../src/bridge-is-model-paused.js';
import { createRunPendingRetire } from '../src/bridge-run-pending-retire.js';
import { createFeedSlangWindow } from '../src/bridge-feed-slang-window.js';
import { createTodayFeed } from '../src/bridge-today-feed.js';
import { createClearAllSocialV2Timers } from '../src/bridge-clear-all-social-v2-timers.js';
import { createIsBalanceStopped } from '../src/bridge-is-balance-stopped.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) issueToolToken
{
  const writes = [];
  const now = Date.now();
  const f = createIssueToolToken({
    fs: {
      readFileSync: () => JSON.stringify([{ tool: 'old', expiresAt: now - 1 }, { tool: 'live', expiresAt: now + 10000 }, null]),
      mkdirSync: () => {},
      writeFileSync: (p, s) => writes.push([p, s]),
      renameSync: (a, b) => writes.push(['rename', a, b]),
    },
    TOOL_TOKEN_PATH: 'C:\\s\\tokens.json',
    STATE_DIR: 'C:\\s',
  });
  f('qq_send', 60000, 'g1');
  const rows = JSON.parse(writes[0][1]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.tool), ['live', 'qq_send']);
  assert.equal(rows[1].remaining, 1);
  assert.equal(rows[1].by, 'g1');
  assert.deepEqual(writes[1], ['rename', 'C:\\s\\tokens.json.tmp', 'C:\\s\\tokens.json']);
  const empty = createIssueToolToken({ fs: { readFileSync: () => { throw new Error('x'); }, mkdirSync: () => {}, writeFileSync: () => {}, renameSync: () => {} }, TOOL_TOKEN_PATH: 'p', STATE_DIR: 's' });
  assert.doesNotThrow(() => empty('t', 1, 'b'));
  const notArray = [];
  createIssueToolToken({ fs: { readFileSync: () => '{"a":1}', mkdirSync: () => {}, writeFileSync: (p, s) => notArray.push(s), renameSync: () => {} }, TOOL_TOKEN_PATH: 'p', STATE_DIR: 's' })('t', 1, 'b');
  assert.equal(JSON.parse(notArray[0]).length, 1);
  ok('issueToolToken：先清过期再追加，tmp 写入后 rename 原子替换');
}

// 2) syncTokenToFile
{
  const logs = [];
  const mk = (provider, updated, throws) => createSyncTokenToFile({
    resolveProvider: () => provider,
    persistToken: () => { if (throws) throw new Error('EACCES'); return { updated }; },
    path: nodePath,
    log: (m) => logs.push(m),
    cfg: { snowluma: { accessToken: 'tk' } },
    ROOT: 'C:\\r',
  });
  await mk('generic', true)();
  assert.equal(logs.length, 0);
  await mk('snowluma', true)();
  assert.match(logs[0], /已把当前 token 写回 config\.json|🔄/);
  assert.equal(logs[0].includes('tk'), false, '日志不能带 token 片段');
  await mk('snowluma', false)();
  assert.equal(logs.length, 1);
  await assert.doesNotReject(() => mk('snowluma', true, true)());
  ok('syncTokenToFile：只有 snowluma 才写回，日志不带 token，异常吞掉');
}

// 3) applyStickerNoteV2
{
  let entries = [{ id: 's1' }];
  let saved = 0;
  const f = createApplyStickerNoteV2({
    applyStickerNote: (list, id, patch) => (id === 's1' ? { entry: { id, ...patch }, entries: [{ id, ...patch }] } : { entry: null }),
    saveStickerStoreSafe: () => { saved += 1; },
    getStickerEntries: () => entries,
    setStickerEntries: (v) => { entries = v; },
  });
  const e = f('s1', '备注', 'a, b，c', '常用');
  assert.deepEqual(e.tags, ['a', 'b', 'c']);
  assert.equal(e.note, '备注');
  assert.equal(e.usage, '常用');
  assert.equal(saved, 1);
  assert.equal(entries[0].note, '备注');
  assert.equal(f('nope', 'x'), null);
  assert.equal(saved, 1);
  const arrTags = f('s1', undefined, ['x', 1], null);
  assert.deepEqual(arrTags.tags, ['x', '1']);
  assert.equal(arrTags.note, undefined);
  ok('applyStickerNoteV2：标签支持数组或逗号串，找不到条目返回 null');
}

// 4) hideArchivedProjection
{
  const logs = [];
  const mk = (should, moved, throws) => createHideArchivedProjection({
    HOME_SESSION_SID: 'home',
    shouldHideSessionProjection: () => should,
    hideSessionProjection: () => { if (throws) throw new Error('EIO'); return { moved, to: '/srv/\arch' }; },
    log: (m) => logs.push(m),
    state: { sessions: { a: 's1' } },
  });
  mk(false, true)('s2', '归档');
  assert.equal(logs.length, 0);
  mk(true, true)('s2', '归档');
  assert.match(logs[0], /已隐藏归档会话投影 s2（归档）-> /srv/\arch/);
  mk(true, false)('s3', 'x');
  assert.equal(logs.length, 1);
  mk(true, true, true)('s4', 'x');
  assert.match(logs[1], /隐藏归档投影失败 s4（x）：EIO/);
  ok('hideArchivedProjection：受保护会话不动，成功/失败各留一条日志');
}

// 5) isDirectAddress
{
  const cfg = { social: { mustReplyKeywords: ['在吗'] } };
  const f = createIsDirectAddress({ isDirectedAtAi: (t) => /机器人/.test(t), selfNickname: '小吉', cfg });
  assert.equal(f('随便', {}, 'private'), true);
  assert.equal(f('@123456 看这个', { self_id: 123456 }, 'group'), true);
  assert.equal(f('@小吉 在', {}, 'group'), true);
  assert.equal(f('小吉呢', {}, 'group'), true);
  assert.equal(f('你在吗', {}, 'group'), true);
  assert.equal(f('机器人出来', {}, 'group'), true);
  assert.equal(f('今天天气好', {}, 'group'), false);
  assert.equal(f(null, {}, 'group'), false);
  ok('isDirectAddress：群里 @id / 昵称 / 关键词 / 定向 四条路任一命中');
}

// 6) pruneGeneratedImages
{
  let saved = 0;
  const unlinked = [];
  const store = new Map([['a', { file: 'a.png' }], ['b', { file: 'b.png' }], ['c', { file: 'c.png' }]]);
  createPruneGeneratedImages({ fs: { unlinkSync: (f) => unlinked.push(f) }, saveGeneratedIndex: () => { saved += 1; }, generatedImageStore: store, GENERATED_IMAGE_KEEP: 1 })();
  assert.equal(store.size, 1);
  assert.deepEqual(unlinked, ['a.png', 'b.png']);
  assert.equal(saved, 1);
  saved = 0;
  createPruneGeneratedImages({ fs: { unlinkSync: () => { throw new Error('ENOENT'); } }, saveGeneratedIndex: () => { saved += 1; }, generatedImageStore: store, GENERATED_IMAGE_KEEP: 5 })();
  assert.equal(saved, 0);
  const st2 = new Map([['x', { file: 'x.png' }], ['y', { file: 'y.png' }]]);
  createPruneGeneratedImages({ fs: { unlinkSync: () => { throw new Error('ENOENT'); } }, saveGeneratedIndex: () => { saved += 1; }, generatedImageStore: st2, GENERATED_IMAGE_KEEP: 0 })();
  assert.equal(st2.size, 0);
  assert.equal(saved, 1);
  ok('pruneGeneratedImages：按插入顺序删最旧，文件没了也继续，剪过才重写索引');
}

// 7) pluginProxyWorkspace
{
  let id = '';
  const f = createPluginProxyWorkspace({
    path: nodePath,
    fs: { mkdirSync: () => {} },
    unwrap: (v) => v,
    getPluginProxyWorkspaceId: () => id,
    setPluginProxyWorkspaceId: (v) => { id = v; },
    api: { workspace: { create: async () => ({ workspace: { workspaceId: 'ws-1' } }) } },
    STATE_DIR: 'C:\\s',
  });
  assert.equal(await f(), 'ws-1');
  assert.equal(await f(), 'ws-1');
  const bad = createPluginProxyWorkspace({
    path: nodePath, fs: { mkdirSync: () => { throw new Error('EPERM'); } }, unwrap: () => { throw new Error('unwrap 炸了'); },
    getPluginProxyWorkspaceId: () => '', setPluginProxyWorkspaceId: () => {}, api: { workspace: { create: async () => ({}) } }, STATE_DIR: 'C:\\s',
  });
  await assert.rejects(() => bad(), /unwrap 炸了/);
  ok('pluginProxyWorkspace：建一次就缓存 id，目录已存在不算错');
}

// 8) getStickerImageData
{
  const f = createGetStickerImageData({
    findSticker: (list, id) => (list || []).find((e) => e.id === id) || null,
    syncStickerLibrary: async (force) => (force ? { entries: [{ id: 'late' }] } : { entries: [{ id: 'early' }] }),
    stickerEntries: [],
  });
  assert.deepEqual(await f('early'), { id: 'early' });
  assert.deepEqual(await f('late'), { id: 'late' });
  await assert.rejects(() => f('nope'), /找不到表情 nope/);
  const noSync = createGetStickerImageData({ findSticker: (l, id) => (l || []).find((e) => e.id === id) || null, syncStickerLibrary: async () => null, stickerEntries: [{ id: 'fallback' }] });
  assert.deepEqual(await noSync('fallback'), { id: 'fallback' });
  ok('getStickerImageData：先普通同步，找不到再强制刷新一次');
}

// 9) saveVideoJobs
{
  const writes = [];
  const jobs = new Map([['j1', { key: 'g', prompt: 'x'.repeat(300) }]]);
  createSaveVideoJobs({ log: () => {}, videoJobs: jobs, VIDEO_JOB_FILE: 'C:\\v.json', atomicWriteText: (p, s) => writes.push([p, JSON.parse(s)]) })();
  assert.equal(writes[0][0], 'C:\\v.json');
  assert.equal(writes[0][1].j1.prompt.length, 200);
  const logs = [];
  createSaveVideoJobs({ log: (m) => logs.push(m), videoJobs: jobs, VIDEO_JOB_FILE: 'x', atomicWriteText: () => { throw new Error('ENOSPC'); } })();
  assert.match(logs[0], /任务索引写入失败：ENOSPC/);
  ok('saveVideoJobs：prompt 截 200 字落盘，写失败只留日志');
}

// 10) noteSlangResearchFailure
{
  const map = new Map();
  const logs = [];
  const f = createNoteSlangResearchFailure({ log: (m) => logs.push(m), slangResearchBackoffMs: (n) => n * 1000, slangResearchMaxFails: () => 2, slangResearchBackoff: map });
  f(['a', 'b'], 'boom');
  assert.equal(map.get('a').fails, 1);
  assert.equal(map.get('a').lastError, 'boom');
  assert.ok(map.get('a').nextAt > Date.now());
  assert.equal(logs.length, 0);
  f(['a'], 'boom2');
  assert.equal(map.get('a').fails, 2);
  assert.match(logs[0], /候选 a 已连续失败 2 次/);
  ok('noteSlangResearchFailure：失败计数 + 指数退避，到上限只留一条日志');
}

// 11) notifyOwnerOutboundBlocked
{
  const sent = [];
  const logs = [];
  const mk = (cfg) => createNotifyOwnerOutboundBlocked({ describeHits: () => '手机号', log: (m) => logs.push(m), sendToQQ: async (...a) => { if (cfg.__boom) throw new Error('send 失败'); sent.push(a); }, cfg });
  await mk({ ownerQQ: '' })('group:1', []);
  assert.equal(sent.length, 0);
  await mk({ ownerQQ: '999' })('private:999', []);
  assert.equal(sent.length, 0);
  await mk({ ownerQQ: '999', security: { interceptNotify: false } })('group:1', []);
  assert.equal(sent.length, 0);
  await mk({ ownerQQ: '999' })('group:1', [{}]);
  assert.equal(sent[0][0], 'private:999');
  assert.match(sent[0][1], /手机号/);
  await mk({ ownerQQ: '999', __boom: true })('group:1', []);
  assert.match(logs[0], /通知老大「出站拦截」失败：send 失败/);
  ok('notifyOwnerOutboundBlocked：不重复通知老大自己，可关拦截通知，失败只留日志');
}

// 12) autoViewedDesc
{
  const logs = [];
  const mk = (workerFail, agnesFail) => createAutoViewedDesc({
    log: (m) => logs.push(m),
    describeImageViaWorker: async () => { if (workerFail) throw new Error('worker 502'); return 'w'; },
    describeImageViaAgnes: async () => { if (agnesFail) throw new Error('agnes 401'); return 'a'; },
  });
  assert.equal(await mk(false, false)({ label: 'L1' }), 'w');
  assert.equal(await mk(true, false)({ label: 'L2' }), 'a');
  assert.match(logs[0], /识图 L2 辅助模型worker失败 → 回落 Agnes/);
  await assert.rejects(() => mk(true, true)({ label: 'L3' }), /worker 502/);
  assert.match(logs.at(-1), /Agnes 也失败 → 放弃落盘/);
  ok('autoViewedDesc：worker 挂了落 Agnes，两路都挂抛原始错误');
}

// 13) waitLearnerTurn
{
  const waiters = new Map();
  const f = createWaitLearnerTurn({ learnerWaiters: waiters });
  const p = f('s1', 5000);
  assert.equal(waiters.get('s1').length, 1);
  const waiter = waiters.get('s1')[0];
  // 模拟超时回调：从队列里摘掉自己再 reject
  const timers = [];
  const realST = globalThis.setTimeout;
  globalThis.setTimeout = (cb) => { timers.push(cb); return 1; };
  const p2 = f('s2', 1000);
  globalThis.setTimeout = realST;
  const t2 = waiters.get('s2')[0];
  t2.timer = 1;
  timers[0]();
  await assert.rejects(() => p2, /等待学习会话 turn 超时\(1000ms\)/);
  assert.equal(waiters.has('s2'), false);
  // 正常结束由外部 resolve
  waiter.resolve('done');
  assert.equal(await p, 'done');
  ok('waitLearnerTurn：排队等 turn，超时从队列摘掉自己再 reject');
}

// 14) buildProactivePrompt
{
  const f = createBuildProactivePrompt({
    pronounHintFor: () => '【代词】他\n',
    buildContextBlock: (k) => `ctx:${k}`,
    SILENT_MARKER: '[SILENT]',
    MULTI_MSG_HINT: '【多条】',
  });
  const p = f('g1', '【角色】', '上次说他要去面试');
  assert.match(p, /^【角色】/);
  assert.match(p, /【群聊上下文】\nctx:g1/);
  assert.match(p, /\[SILENT\]/);
  assert.match(p, /【可以顺着聊】/);
  assert.match(p, /上次说他要去面试/);
  assert.match(p, /【代词】/);
  const bare = f('g1', '', '');
  assert.doesNotMatch(bare, /【可以顺着聊】/);
  const priv = f('private:<qq-id>', '【角色】', '上次说他要去面试');
  assert.equal(priv, '', '一对一私聊不产出群聊开话题提示');
  ok('buildProactivePrompt：角色提示 + 上下文 + 防串门话题提示，可只输出静默标记；私聊硬空');
}

// 15) isModelPaused
{
  let until = Date.now() + 60000;
  let reason = '额度';
  let saved = 0;
  const logs = [];
  const f = createIsModelPaused({
    log: (m) => logs.push(m),
    saveModelPause: () => { saved += 1; },
    getModelPausedUntil: () => until,
    setModelPausedUntil: (v) => { until = v; },
    getModelPauseReason: () => reason,
    setModelPauseReason: (v) => { reason = v; },
  });
  assert.equal(f(), true);
  until = Date.now() - 1000;
  assert.equal(f(), false);
  assert.equal(until, 0);
  assert.equal(reason, '');
  assert.equal(saved, 1);
  assert.match(logs[0], /熔断到期（原因为「额度」）/);
  assert.equal(f(), false);
  assert.equal(saved, 1);
  ok('isModelPaused：隔离期内暂停，到期自动清标记并留一条日志');
}

// 16) runPendingRetire
{
  const logs = [];
  const retired = [];
  const reverse = new Map([['sid1', 'group:1'], ['sid2', 'private:9']]);
  const pending = new Set(['group:1']);
  const f = createRunPendingRetire({ log: (m) => logs.push(m), retireSession: (k) => retired.push(k), reverse, pendingRetireKeys: pending });
  f('unknown');
  f('sid2');
  assert.equal(retired.length, 0);
  assert.equal(pending.size, 1);
  f('sid1');
  assert.deepEqual(retired, ['group:1']);
  assert.equal(pending.has('group:1'), false);
  assert.match(logs[0], /回合结束 → 执行待轮换 group:1/);
  const boom = createRunPendingRetire({ log: (...a) => logs.push(a.join('')), retireSession: () => { throw new Error('锁住了'); }, reverse, pendingRetireKeys: new Set(['group:1']) });
  boom('sid1');
  assert.match(logs.at(-1), /待轮换执行失败：锁住了/);
  ok('runPendingRetire：只在大厅群且有待轮换标记时才重建会话');
}

// 17) feedSlangWindow
{
  const windows = new Map();
  let queued = 0;
  const mk = (cfg) => createFeedSlangWindow({ truncateText: (s, m) => s.slice(0, m), maybeQueueSlangExtraction: () => { queued += 1; }, cfg, slangWindows: windows });
  mk({ slang: { enabled: false } })('g1', '甲', '你好');
  assert.equal(windows.size, 0);
  const f = mk({ slang: {} });
  f('', '甲', '你好');
  f('g1', '甲', '');
  f('g1', '甲', '   ');
  f('g1', '甲', '/help');
  f('g1', '甲', '进入角色扮演');
  assert.equal(windows.size, 0);
  f('g1', '甲', '  这词啥意思  ');
  assert.equal(windows.get('g1')[0].text, '这词啥意思');
  assert.equal(queued, 1);
  for (let i = 0; i < 100; i += 1) f('g1', '甲', `话${i}`);
  assert.equal(windows.get('g1').length, 80);
  assert.equal(windows.get('g1').at(-1).text, '话99');
  f('g2', null, 'x');
  assert.equal(windows.get('g2')[0].sender, '未知');
  ok('feedSlangWindow：跳过命令/角色扮演台词，窗口滚到 80 条就排抽取');
}

// 18) todayFeed
{
  let cache = null;
  let cacheAt = 0;
  const mk = (enabled) => createTodayFeed({
    readTodayFeed: () => [{ yuan: 5 }],
    sumFeedYuan: ({ entries, capYuan }) => ({ yuan: Math.min(capYuan, entries.length * 5), rawYuan: entries.length * 5, count: entries.length, capped: entries.length * 5 > capYuan }),
    FOOD_CFG: { enabled, dailyCapYuan: 3 },
    getFeedCache: () => cache,
    setFeedCache: (v) => { cache = v; },
    getFeedCacheAt: () => cacheAt,
    setFeedCacheAt: (v) => { cacheAt = v; },
    FOOD_LEDGER_FILE: 'C:\\f.json',
  });
  assert.deepEqual(mk(false)(), { yuan: 0, rawYuan: 0, count: 0, capped: false, entries: [] });
  const f = mk(true);
  const first = f();
  assert.equal(first.count, 1);
  assert.equal(first.yuan, 3);
  assert.equal(first.capped, true);
  const second = f();
  assert.equal(second, first, '30 秒内直接吃缓存');
  cacheAt = 0;
  const third = f();
  assert.equal(third.count, 1);
  ok('todayFeed：关掉直接返回空账，30 秒缓存，超日上限标 capped');
}

// 19) clearAllSocialV2Timers
{
  const cleared = [];
  const maps = { pendingWakeKeys: new Map([['a', 1]]), pendingWakeSince: new Map([['a', 1]]), wakeConfigUpdatedKeys: new Map([['a', 1]]), markReadCalledKeys: new Map([['a', 1]]), wakeConfigMissCount: new Map([['a', 1]]), messageMediaStore: new Map([['a', 1]]) };
  createClearAllSocialV2Timers({
    messageMediaStore: maps.messageMediaStore,
    clearSocialV2Timers: (k) => cleared.push(k),
    socialV2: { conversations: new Map([['g1', {}], ['p1', {}]]) },
    ...maps,
  })();
  assert.deepEqual(cleared.sort(), ['g1', 'p1']);
  for (const v of Object.values(maps)) assert.equal(v.size, 0);
  ok('clearAllSocialV2Timers：每个会话清定时器，内存表全清空');
}

// 20) isBalanceStopped
{
  const mk = (cfg, acc, throws) => createIsBalanceStopped({
    resolveStopThreshold: (stop, daily) => (Number.isFinite(Number(stop)) ? Number(stop) : daily * 0.5),
    shouldStopForBalance: (b, t) => Number(b) <= t,
    cfg,
    balanceGuardReader: () => { if (throws) throw new Error('读不到余额'); return acc; },
  });
  assert.equal(mk({}, { balanceYuan: 0 })(), false);
  assert.equal(mk({ socialV2: { balanceGuard: { enabled: false } } }, { balanceYuan: 0 })(), false);
  assert.equal(mk({ socialV2: { balanceGuard: {}, groupBudget: { dailyYuan: 10 } } }, { balanceYuan: 4 })(), true);
  assert.equal(mk({ socialV2: { balanceGuard: {} } }, { balanceYuan: 1 })(), true);
  assert.equal(mk({ socialV2: { balanceGuard: { stopBelowYuan: 1 } } }, { balanceYuan: 2 })(), false);
  assert.equal(mk({ socialV2: { balanceGuard: {} } }, {}, true)(), false);
  ok('isBalanceStopped：阈值可显式配，日预算一半兜底，读不到余额不误停');
}

console.log(`\n${n} 条全绿`);
assert.ok(n >= 20);