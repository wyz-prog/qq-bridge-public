// 微型搬运工厂批量直测（第 24 批）：10 个模块。
import assert from 'node:assert/strict';

import { createRotateForWindowShrink } from '../src/bridge-rotate-for-window-shrink.js';
import { createSaveMemeV2 } from '../src/bridge-save-meme-v2.js';
import { createGroupBudgetSendError } from '../src/bridge-group-budget-send-error.js';
import { createExtractImageUrlsFromHtml } from '../src/bridge-extract-image-urls-from-html.js';
import { createRecordTierOutcome } from '../src/bridge-record-tier-outcome.js';
import { createResolveGroupMemberName } from '../src/bridge-resolve-group-member-name.js';
import { createTakeVideoJobNotices } from '../src/bridge-take-video-job-notices.js';
import { createMaybeScheduleMorningRitual } from '../src/bridge-maybe-schedule-morning-ritual.js';
import { createDescribeVideoViaAgnes } from '../src/bridge-describe-video-via-agnes.js';
import { createCountOtherUsableTiers } from '../src/bridge-count-other-usable-tiers.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) rotate-for-window-shrink
{
  const realSet = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (cb, ms) => { timers.push({ cb, ms }); return 0; };
  try {
    const rotated = new Map();
    const throttled = [];
    const logs = [];
    const calls = [];
    const state = { sessions: { 'group:1': 'old1' } };
    const mk = (o = {}) => createRotateForWindowShrink({
      windowShrinkRotatedAt: rotated,
      logThrottled: (k, ms, m) => throttled.push({ k, ms, m }),
      log: (m) => logs.push(m),
      dropStickySession: (k) => { calls.push('drop'); if (o.dropThrows) throw new Error('摘不动'); },
      retireSession: (k) => calls.push('retire'),
      state: o.state ?? state,
      bumpModelSelectionEpoch: () => calls.push('bump'),
    });
    rotated.set('group:1', Date.now() - 1000);
    assert.equal(mk()('group:1', 130000, 128000, 'b'), false, '半小时内只换一次');
    assert.equal(throttled[0].k, 'shrunk:group:1');
    assert.equal(throttled[0].ms, 600000);
    assert.match(throttled[0].m, /\[modelChain\] group:1 上下文 130K 装不进 b（128K），但半小时内已换过会话：这次交给 DSH 压缩/);
    rotated.delete('group:1');
    assert.equal(mk()('group:1', 130000, 128000, 'b'), true);
    assert.equal(rotated.get('group:1') > 0, true, '换过就记时间点');
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 0, '延后到当前事件处理完之后');
    timers[0].cb();
    assert.deepEqual(calls, ['drop', 'retire', 'bump']);
    assert.match(logs[0], /♻️ \[modelChain\] group:1 上下文 130K 装不进 b（128K）：已静默换新会话/);
    // 会话没了就什么都不做
    calls.length = 0;
    rotated.clear();
    const noSession = mk({ state: { sessions: {} } });
    noSession('group:9', 1000, 1000, 'b');
    timers[timers.length - 1].cb();
    assert.deepEqual(calls, [], '没有旧会话就不换');
    // 异常只留痕
    rotated.clear();
    mk({ dropThrows: true })('group:1', 1000, 1000, 'b');
    timers[timers.length - 1].cb();
    assert.match(logs[1], /\[modelChain\] 降级保护换会话失败（忽略，退回 DSH 压缩）：摘不动/);
    assert.equal(rotated.get('group:1') > 0, true, '失败了也算换过，半小时内不再试');
  } finally {
    globalThis.setTimeout = realSet;
  }
  ok('rotate-for-window-shrink：半小时只换一次、延后执行、没会话不动、异常只留痕');
}

// 2) save-meme-v2
{
  const st = {
    recentMessages: [
      { seq: 7, media: [{ kind: 'image', url: 'i1' }] },
      { messageId: 'm2', sender: '老魏', media: [{ kind: 'image', url: 'i2' }, { kind: 'sticker', url: 's2' }] },
      { messageId: 'm3', media: [] },
      { messageId: 'm4', media: [{ kind: 'video' }] },
    ],
  };
  const persisted = [];
  const mk = (o = {}) => createSaveMemeV2({
    memeEnabled: () => o.enabled !== false,
    memeCollectCfg: () => ({ enabled: o.collect !== false }),
    getSocialV2State: () => o.st ?? st,
    fetchOneBotImage: async (media) => (o.noBuffer ? {} : { buffer: Buffer.from(media.url), mimeType: 'image/png' }),
    persistMemeBuffer: async (key, arg) => { persisted.push({ key, arg }); return { id: 'mem1' }; },
  });
  await assert.rejects(() => mk({ enabled: false })('group:1', { messageRef: '7' }), /本地表情库已关闭（socialV2\.memes\.enabled = false）/);
  await assert.rejects(() => mk({ collect: false })('group:1', { messageRef: '7' }), /AI 收藏表情已关闭/);
  await assert.rejects(() => mk()('group:1', {}), /messageId 不能为空/);
  await assert.rejects(() => mk()('group:1', { messageRef: '   ' }), /messageId 不能为空/);
  await assert.rejects(() => mk()('group:1', { messageRef: 'nope' }), /找不到这条消息/);
  await assert.rejects(() => mk()('group:1', { messageRef: 'm3' }), /这条消息里没有图片或表情/);
  await assert.rejects(() => mk()('group:1', { messageRef: 'm4' }), /这条消息里没有图片或表情/);
  await assert.rejects(() => mk({ noBuffer: true })('group:1', { messageRef: '7' }), /无法安全获取这张图的字节，已拒绝收藏/);
  const r = await mk()('group:1', { messageRef: 'm2', category: '表情', label: '猫', note: '好用' });
  assert.deepEqual(r, { id: 'mem1' });
  assert.equal(persisted[0].arg.buffer.toString(), 's2', '同一条里优先收藏表情');
  assert.equal(persisted[0].arg.source, '老魏', '来源记发送者');
  assert.equal(persisted[0].arg.mimeType, 'image/png');
  assert.equal(persisted[0].arg.category, '表情');
  assert.equal(persisted[0].arg.label, '猫');
  assert.equal(persisted[0].arg.note, '好用');
  await mk()('group:1', { messageRef: '7' });
  assert.equal(persisted[1].arg.buffer.toString(), 'i1', '按 seq 也能找到，且没有 sender 时来源是「会话」');
  assert.equal(persisted[1].arg.source, '会话');
  assert.equal(persisted[1].arg.category, undefined);
  ok('save-meme-v2：四道前置校验、按 seq/messageId 找、优先表情、来源记发送者');
}

// 3) group-budget-send-error
{
  const logs = [];
  let saved = 0;
  const convs = new Map();
  const mk = (o = {}) => createGroupBudgetSendError({
    begLicenseActive: ({ license }) => Boolean(license && license.active),
    log: (m) => logs.push(m),
    groupBudgetOf: () => o.budget ?? null,
    saveSocialV2State: () => { saved += 1; },
    socialV2: { conversations: convs },
  });
  assert.equal(mk()('group:1'), null, '拿不到预算不管');
  assert.equal(mk({ budget: { tier: 'warm' } })('group:1'), null, '没到 stop 档不管');
  const bal = mk({ budget: { tier: 'stop', stopReason: 'balance', balanceYuan: 1.5, balanceThresholdYuan: 5 } })('group:1');
  assert.match(bal, /DSH 账本余额已不足（剩 ¥1\.50，低于熔断线 ¥5\.00）/);
  assert.match(bal, /等老大充值后自动恢复/);
  const daily = mk({ budget: { tier: 'stop', stopReason: 'daily', spentYuan: 3, dailyYuan: 3 } })('group:1');
  assert.match(daily, /今日群聊额度已用完（已花 ¥3\.00 \/ ¥3\.00）/);
  assert.match(daily, /想吃上饭就按提示词里的【讨饭】来/);
  convs.set('group:2', { begLicense: { active: true, used: 1 } });
  assert.equal(mk({ budget: { tier: 'stop', stopReason: 'daily' } })('group:2'), null, '有讨饭许可就放行一条');
  assert.equal(convs.get('group:2').begLicense.used, 2);
  assert.equal(convs.get('group:2').begLicense.consumedAt > 0, true);
  assert.equal(saved, 1);
  assert.match(logs[0], /\[food\] group:2 额度已尽，用讨饭许可放行一条群发言/);
  convs.set('group:3', { feedLicense: { active: true, used: 0 } });
  assert.equal(mk({ budget: { tier: 'stop', stopReason: 'daily' } })('group:3'), null, '道谢许可也放行一条');
  assert.equal(convs.get('group:3').feedLicense.used, 1);
  assert.match(logs[1], /用道谢许可放行一条群发言（红包道谢）/);
  convs.set('group:4', { begLicense: { active: false, used: 9 } });
  assert.match(mk({ budget: { tier: 'stop', stopReason: 'daily', spentYuan: 1, dailyYuan: 3 } })('group:4'), /今日群聊额度已用完/, '许可失效就走拒绝文案');
  assert.equal(convs.get('group:4').begLicense.used, 9, '失效的许可不消耗');
  ok('group-budget-send-error：余额/日额度两套文案、讨饭与道谢许可各放一条');
}

// 4) extract-image-urls-from-html
{
  const f = createExtractImageUrlsFromHtml({
    MEME_IMG_NOISE_RE: /logo|avatar/i,
    MEME_IMG_EXT_RE: /\.(jpe?g|png|gif|webp)(\?|#|$)/i,
  });
  assert.deepEqual(f('', 'https://a.com/p'), [], '空 html 返回空');
  assert.deepEqual(f(null, 'https://a.com/p'), []);
  const html = [
    '<meta property="og:image" content="https://cdn.a.com/logo-og.png">',
    '<meta name="twitter:image" content="/rel/cat.jpg?a=1&amp;b=2">',
    '<img data-original="https://cdn.a.com/real.gif">',
    '<img data-src="/noext/abc123">',
    '<img src="data:image/png;base64,AAA">',
    '<img src="javascript:void(0)">',
    '<img src="blob:https://a.com/x">',
    '<img src="https://cdn.a.com/real.gif">',
    '<img src="https://cdn.a.com/avatar/1.jpg">',
    '<img src="ftp://a.com/x.jpg">',
    '<img src="#anchor">',
    '<img src="  ">',
  ].join('\n');
  const out = f(html, 'https://a.com/post/1');
  assert.deepEqual(out, [
    'https://cdn.a.com/logo-og.png',
    'https://a.com/rel/cat.jpg?a=1&b=2',
    'https://cdn.a.com/real.gif',
    'https://a.com/noext/abc123',
  ], '强候选在前：og:image（不吃噪声过滤）+ 带扩展名；弱候选按出现顺序、相对路径转绝对、去重');
  assert.deepEqual(f('<img src="https://cdn.a.com/x.png">', undefined).length, 1, 'baseUrl 缺失也能用绝对地址');
  ok('extract-image-urls-from-html：og:image 强候选不过噪声、扩展名分档、相对路径转绝对、去重');
}

// 5) record-tier-outcome
{
  const health = new Map();
  let saves = 0;
  const seenSolid = [];
  const mk = (o = {}) => createRecordTierOutcome({
    tierHealth: health,
    streaksFromEvents: (evts) => { seenSolid.push(evts.length); return { streakOk: 2, streakBad: 0 }; },
    smartRegulateCfg: () => ({ windowMs: 60000 }),
    scheduleTierHealthSave: o.noSave ? undefined : () => { saves += 1; },
  });
  assert.equal(mk()(null, 'ok'), null, '没有档位直接返回 null');
  assert.equal(mk()('  ', 'ok')?.events.length, 1, '空字符串档位也照记（只挡 falsy）');
  health.clear();
  const s = mk()('p/m', 'ok', 100);
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].kind, 'ok');
  assert.equal(s.events[0].ms, 100);
  assert.equal(s.ewmaMs, 100, '第一次延迟直接当 ewma');
  assert.equal(s.lastOkAt > 0, true);
  assert.equal(s.streakOk, 2);
  assert.equal(saves, 2, '每次记录都调落盘（含前面那条空档位）');
  const s2 = mk()('p/m', 'fail', 200);
  assert.equal(s2.ewmaMs, 100 * 0.8 + 200 * 0.2, 'ewma 0.8/0.2');
  assert.equal(s2.events.length, 2);
  assert.equal(s2.lastOkAt, s.lastOkAt, '失败不更新 lastOkAt');
  assert.equal(s2.streakBad, 0, '这里用桩的返回值');
  // 弱信号打折且不计入连击
  seenSolid.length = 0;
  const s3 = mk()('p/m', 'probe', 0, 0.5);
  assert.equal(s3.events[s3.events.length - 1].w, 0.5, '弱信号带 w');
  assert.equal(seenSolid[seenSolid.length - 1], 2, '三条事件里强信号只有 2 条（ok/fail），弱信号被剔掉');
  const s4 = mk()('p/m', 'ok', 0, 1);
  assert.equal('w' in s4.events[s4.events.length - 1], false, 'w=1 不写进事件');
  // 负数延迟夹到 0；非数字也夹到 0
  const s5 = mk()('p/n', 'ok', -50);
  assert.equal(s5.events[0].ms, 0);
  assert.equal(s5.ewmaMs, 0, 'ms 不大于 0 就不更新 ewma');
  // 窗口过期事件先被剔掉
  health.set('p/old', { events: [{ t: Date.now() - 120000, kind: 'ok', ms: 1 }], streakOk: 0, streakBad: 0, lastAt: 0, lastOkAt: 0, ewmaMs: 0 });
  const s6 = mk()('p/old', 'ok', 10);
  assert.equal(s6.events.length, 1, '窗口外的老事件被清掉');
  // 事件上限 40
  health.set('p/many', { events: [], streakOk: 0, streakBad: 0, lastAt: 0, lastOkAt: 0, ewmaMs: 0 });
  for (let i = 0; i < 45; i += 1) mk()('p/many', 'ok', 1);
  assert.equal(health.get('p/many').events.length, 40, '事件只留最近 40 条');
  assert.equal(health.get('p/many').events[39].t >= health.get('p/many').events[0].t, true);
  // 没有落盘函数也不炸
  const noSave = mk({ noSave: true });
  assert.equal(noSave('p/ns', 'ok', 1).events.length, 1);
  ok('record-tier-outcome：窗口过滤、40 条上限、ewma 0.8/0.2、弱信号不计连击');
}

// 6) resolve-group-member-name
{
  const cache = new Map();
  let pruned = 0;
  const mk = (o = {}) => createResolveGroupMemberName({
    groupMemberNameCache: cache,
    pruneGroupMemberNameCache: () => { pruned += 1; },
    GROUP_MEMBER_NAME_TTL_MS: 60000,
    bot: {
      getGroupMemberInfo: async (gid, uid) => {
        assert.equal(typeof gid, 'number');
        assert.equal(typeof uid, 'number');
        if (o.infoThrows) throw new Error('网关没实现');
        return o.info ?? null;
      },
      getGroupMemberList: async (gid) => {
        assert.equal(typeof gid, 'number');
        if (o.listThrows) throw new Error('列表也挂了');
        return o.list ?? [];
      },
    },
  });
  assert.equal(await mk({ info: { card: '老魏' } })('111', '1'), '老魏', '优先精确查询，card 优先');
  assert.deepEqual(cache.get('111:1'), { name: '老魏', ts: cache.get('111:1').ts });
  assert.equal(await mk({ info: { nickname: '昵称' } })('111', '2'), '昵称', '没卡用昵称');
  assert.equal(await mk({ info: {} })('111', '3'), null, '查不到人也不回退列表？会回退');
  assert.equal(await mk({ info: { card: 'A' } })('111', '1'), '老魏', '缓存命中直接用（TTL 内），不再问网关');
  cache.get('111:1').ts = Date.now() - 120000;
  assert.equal(await mk({ infoThrows: true, list: { data: [{ user_id: 1, card: '缓存后的老魏' }] } })('111', '1'), '缓存后的老魏', '精确查询挂了退回整群列表');
  assert.equal(pruned > 0, true, '写缓存后要清理');
  assert.equal(await mk({ infoThrows: true, list: [{ user_id: 5, nickname: '小李' }] })('112', '6'), null, '列表里没有这个人返回 null');
  assert.equal(cache.get('112:5').name, '小李', '整群列表顺手把别人也缓存了');
  assert.equal(await mk({ infoThrows: true, listThrows: true })('113', '9'), null, '两条路都挂返回 null');
  ok('resolve-group-member-name：精确查询优先、失败退整群列表、TTL 缓存、异常返回 null');
}

// 7) take-video-job-notices
{
  const jobs = new Map();
  let saved = 0;
  const f = createTakeVideoJobNotices({
    saveVideoJobs: () => { saved += 1; },
    videoJobs: jobs,
    VIDEO_NOTICE_REPEAT_MS: 600000,
    VIDEO_NOTICE_EXPIRE_MS: 3600000,
  });
  assert.equal(f('group:1'), '', '没有回执返回空串');
  const now = Date.now();
  jobs.set('v1', { key: 'group:1', noticePending: true, prompt: '一只猫跳舞', status: 'done' });
  jobs.set('v2', { key: 'group:1', noticePending: true, prompt: '海边的狗', status: 'fallback' });
  jobs.set('v3', { key: 'group:1', noticePending: true, prompt: '赛博城市', status: 'failed', error: '渠道全挂' });
  jobs.set('v4', { key: 'group:2', noticePending: true, prompt: '别人的' });
  jobs.set('v5', { key: 'group:1', noticePending: false, prompt: '已消的' });
  const out = f('group:1');
  assert.match(out, /^【视频任务回执】/);
  assert.match(out, /已经画好、桥接也自动发到本会话了；不要再调 qq_send_image/);
  assert.match(out, /桥接已经自动改成连拍（几张静图合成）/);
  assert.match(out, /没做成：渠道全挂/);
  assert.doesNotMatch(out, /别人的/);
  assert.doesNotMatch(out, /已消的/);
  assert.equal(saved, 1, '有变化落一次盘');
  assert.equal(jobs.get('v4').noticeShownAt, undefined, '别的会话不动');
  assert.equal(f('group:1'), '', '10 分钟内不重复刷');
  jobs.set('v6', { key: 'group:1', noticePending: true, prompt: '太老的回执', noticeShownAt: now - 2 * 3600000 });
  assert.equal(f('group:1'), '', '超 1 小时兜底作废');
  assert.equal(jobs.get('v6').noticePending, false);
  jobs.set('v7', { key: 'group:1', noticePending: true, prompt: '过了冷却再提', status: 'failed', noticeShownAt: now - 700000 });
  assert.match(f('group:1'), /「过了冷却再提」那条动态图没做成：未知原因/);
  ok('take-video-job-notices：done/fallback/failed 三种回执、只记展示不消 pending、10 分钟冷却 1 小时兜底');
}

// 8) maybe-schedule-morning-ritual
{
  const RealDate = Date;
  const realSet = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (cb, ms) => { const t = { cb, ms, unrefed: false, unref() { this.unrefed = true; } }; timers.push(t); return t; };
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
    const writes = [];
    const wakes = [];
    const mk = (o = {}) => createMaybeScheduleMorningRitual({
      log: (m) => logs.push(m),
      fs: {
        readFileSync: () => { if (o.readThrows) throw new Error('ENOENT'); return o.fileContent ?? '{"lastDate":"2025-01-01"}'; },
        mkdirSync: () => { if (o.mkdirThrows) throw new Error('没权限'); },
        writeFileSync: (f2, body, enc) => { assert.equal(enc, 'utf8'); writes.push({ f2, body }); },
      },
      scheduleWakeV2: (k, why) => { wakes.push({ k, why }); if (o.wakeThrows) throw new Error('排不上'); },
      cfg: o.cfg ?? { ownerQQ: '12345', socialV2: {} },
      RITUAL_FILE: '/srv/\state\\ritual.json',
      STATE_DIR: '/srv/\state',
    });
    setHour(10);
    mk({ cfg: { ownerQQ: '12345', socialV2: { enabled: false } } })();
    assert.equal(logs.length, 0, '社交关了直接返回');
    mk({ cfg: { socialV2: {} } })();
    assert.equal(logs.length, 0, '没主人 QQ 直接返回');
    setHour(3);
    mk()();
    assert.match(logs[0], /\[早安\] 当前不在 8:00~23:00，今天不问安/);
    setHour(10);
    mk({ fileContent: '{"lastDate":"2025-01-02"}' })();
    assert.equal(writes.length, 0, '今天已经问过就不重复');
    mk({ readThrows: true })();
    assert.equal(writes.length, 1, '首次没有文件也照登记');
    assert.equal(JSON.parse(writes[0].body).lastDate, '2025-01-02');
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 180000, '3 分钟后触发');
    assert.equal(timers[0].unrefed, true);
    assert.match(logs[1], /\[早安\] 今日心跳已登记（private:12345，3 分钟后触发）/);
    timers[0].cb();
    assert.deepEqual(wakes[0], { k: 'private:12345', why: 'morningRitual' });
    timers.length = 0;
    mk({ readThrows: true, wakeThrows: true })();
    timers[0].cb();
    assert.match(logs[logs.length - 1], /\[早安\] 排心跳失败：排不上/);
    mk({ readThrows: true, mkdirThrows: true })();
    assert.match(logs[logs.length - 1], /\[早安\] 心跳检查异常：没权限/);
  } finally {
    globalThis.Date = RealDate;
    globalThis.setTimeout = realSet;
  }
  ok('maybe-schedule-morning-ritual：8~23 点才问安、一天一次、3 分钟后排心跳、异常只留痕');
}

// 9) describe-video-via-agnes
{
  const realFetch = globalThis.fetch;
  const logs = [];
  const calls = [];
  const mk = (o = {}) => createDescribeVideoViaAgnes({
    loadAgnesAccounts: () => o.accounts ?? [{ endpoint: 'http://agnes.local/', key: 'K' }],
    log: (m) => logs.push(m),
    VIDEO_DESCRIBE: { model: o.model },
    IMAGE_DESCRIBE: { agnesModel: 'vision-1' },
    DESCRIBE_VIDEO_PROMPT: '描述这段视频',
  });
  try {
    globalThis.fetch = async (url, opt) => {
      calls.push({ url, opt });
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: ' 猫在跳 ' } }], usage: { prompt_tokens_details: { video_tokens: 512 } } }),
      };
    };
    assert.equal(await mk()({ dataBase64: 'VVZ', mimeType: 'video/mp4', label: '群里的动图' }), '猫在跳');
    const body = JSON.parse(calls[0].opt.body);
    assert.equal(body.model, 'vision-1', '没配视频模型就用图片模型');
    assert.equal(body.messages[0].content[0].type, 'video_url', 'video 在前');
    assert.equal(body.messages[0].content[0].video_url.url, 'data:video/mp4;base64,VVZ', 'mimeType 原样拼');
    assert.equal(body.messages[0].content[1].type, 'text');
    assert.equal(calls[0].url, 'http://agnes.local/chat/completions');
    assert.match(logs[0], /\[video\] 群里的动图 动图直读 → Agnes\/vision-1，\d+\.\ds \/ 3 字 \/ video_tokens 512/);
    await mk({ model: 'video-9' })({ dataBase64: 'x', mimeType: 'video/webm', label: 'l' });
    assert.equal(JSON.parse(calls[1].opt.body).model, 'video-9', '配了视频模型就用它');
    assert.match(logs[1], /动图直读 → video-9/);
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) });
    await mk()({ dataBase64: 'x', mimeType: 'video/mp4', label: 'l' });
    assert.equal(/video_tokens/.test(logs[2]), false, '没有 video_tokens 就不打这段');
    globalThis.fetch = async () => ({ ok: false, status: 429, json: async () => ({ message: '限流' }) });
    await assert.rejects(() => mk()({ dataBase64: 'x', mimeType: 'video/mp4', label: 'l' }), /视频描述 API 返回 HTTP 429：限流/);
    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => { throw new Error('不是 json'); } });
    await assert.rejects(() => mk()({ dataBase64: 'x', mimeType: 'video/mp4', label: 'l' }), /视频描述 API 返回 HTTP 500：未知错误/);
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) });
    await assert.rejects(() => mk()({ dataBase64: 'x', mimeType: 'video/mp4', label: 'l' }), /视频描述 API 返回空内容/);
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('describe-video-via-agnes：video_url 在前、模型回退、video_tokens 日志、三种失败都抛');
}

// 10) count-other-usable-tiers
{
  const wins = { 'a/1': 128000, 'b/2': 256000, 'c/3': 32000, 'd/4': 0 };
  const noTool = new Set(['d/4']);
  const uncallable = new Set(['e']);
  const blocked = new Set(['b/2']);
  const mk = (o = {}) => createCountOtherUsableTiers({
    modelWindowOf: (p, m) => wins[`${p}/${m}`],
    isChatNoToolTier: (p, m) => noTool.has(`${p}/${m}`),
    providerFullyUncallable: (p) => uncallable.has(p) || Boolean(o.uncallableAll),
    isTierBlocked: (t) => blocked.has(t) || (o.blocked ?? new Set()).has(t),
    cfg: o.cfg,
  });
  assert.equal(mk({ cfg: {} })('a/1'), 1, '枚举不到任何链返回哨兵 1');
  assert.equal(mk({ cfg: { dsh: {} } })('a/1'), 1);
  const cfg = {
    dsh: {
      privateChain: [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }, null, { provider: '', model: 'x' }],
      internalChain: [{ provider: 'c', model: '3' }],
      housekeepingChain: [{ provider: 'd', model: '4' }],
      modelChain: [{ provider: 'a', model: '1' }],
      modelChainByKey: { 'group:1': [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }], bad: 'not-array' },
    },
  };
  // a/1 被排除；b/2 被封锁；c/3 窗口 32000 有效；d/4 无窗口 + 不支持工具
  assert.equal(mk({ cfg })('a/1'), 1, '只剩 c/3 一个可用');
  assert.equal(mk({ cfg, blocked: new Set(['c/3']) })('a/1'), 0, 'c 也封了就彻底没有');
  assert.equal(mk({ cfg, uncallableAll: true })('a/1'), 0, 'provider 全不可呼就不用数');
  blocked.clear();
  assert.equal(mk({ cfg })('zz/9'), 6, '按「链上条目」计数不去重（a/1 出现 3 次、b/2 2 次、c/3 1 次）');
  assert.equal(mk({ cfg: { dsh: { modelChainByKey: { k: [{ provider: 'b', model: '2' }] } } } })('a/1'), 1, '只有 byKey 也能数');
  ok('count-other-usable-tiers：无链返回哨兵 1、跳过自身/无窗口/不支持工具/不可呼/封锁');
}

console.log(`\n${n} 条全绿`);