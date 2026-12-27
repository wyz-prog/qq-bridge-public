// batch31：10 个 55~90 行的低覆盖模块（表情图取回/回合事件/进程裁决/关系信号/历史归一/表情目录/回访/求知选题/人设节流/分镜动图）。
import assert from 'node:assert/strict';
import pathMod from 'node:path';

import { createFetchFaceMedia } from '../src/bridge-fetch-face-media.js';
import { createTrackTurnEvent } from '../src/bridge-track-turn-event.js';
import { createHandleProcessVerdict } from '../src/bridge-process-verdict.js';
import { createRecordRelationshipSignals } from '../src/bridge-record-relationship-signals.js';
import { createNormalizeHistoryMessage } from '../src/bridge-history-normalize.js';
import { createBuildMemeContext } from '../src/bridge-meme-context.js';
import { createTryFollowUp } from '../src/bridge-followup.js';
import { createPickStudySeed } from '../src/bridge-study-seed.js';
import { createRoleHintForTurn } from '../src/bridge-role-hint.js';
import { createGenerateSlideshowGifV2 } from '../src/bridge-slideshow-gif.js';

let n = 0;
const ok = (label) => { n += 1; console.log(`  ✓ ${label}`); };
const tick = () => new Promise((r) => setImmediate(r));

// 1) fetch-face-media
{
  const mk = (o = {}) => {
    const logs = [];
    const fn = createFetchFaceMedia({
      safeFetchBuffer: async (url) => {
        if (o.fetchThrowsOn && url.includes(o.fetchThrowsOn)) throw new Error('404');
        if (o.failAll) throw new Error('网络挂了');
        return { buffer: o.buffer ?? Buffer.from([0x89, 0x50]) };
      },
      mimeFromUrl: (url) => (url.endsWith('.png') ? 'image/png' : 'image/gif'),
      looksLikeImageBuffer: () => o.isImage !== false,
      unzipFirstImageBuffer: () => (o.zipInner ?? null),
      mimeFromBuffer: () => 'image/webp',
      log: (m) => logs.push(m),
      acceptImageBuffer: (buf, what) => {
        assert.equal(what, '表情 7');
        return o.accept === false ? null : (o.acceptMime ? { buffer: buf, mimeType: 'image/jpeg' } : { buffer: buf });
      },
      MAX_MEDIA_BYTES: 1024,
      bot: { fetchFaceEntity: async (id) => {
        assert.equal(id, 7);
        if (o.entityThrows) throw new Error('实体接口挂了');
        return o.entity ?? { url: 'https://x/f.zip', q_des: '狗头' };
      } },
    });
    return { fn, logs };
  };
  assert.deepEqual(await mk().fn({ faceId: 0 }), { text: '[表情#0]' }, '没有数字 id 只留文案');
  assert.deepEqual(await mk().fn({ faceId: 'x', summary: '泪' }), { text: '[表情:泪]' }, 'summary 当文案');
  // CDN gif 命中
  const hit = await mk().fn({ faceId: 7 });
  assert.equal(hit.mimeType, 'image/gif');
  assert.equal(hit.text, '');
  // accept 给了 mimeType 就用它
  assert.equal((await mk({ acceptMime: true }).fn({ faceId: 7 })).mimeType, 'image/jpeg');
  // gif 挂、png 成
  const png = await mk({ fetchThrowsOn: '.gif' }).fn({ faceId: 7 });
  assert.equal(png.mimeType, 'image/png');
  // 两种都拿不到 → 走实体：直链图
  const entityImg = await mk({ accept: false }).fn({ faceId: 7 });
  assert.equal(entityImg.mimeType, 'image/webp', '直链图按内容判 mime');
  assert.equal(entityImg.text, '[表情:狗头]');
  // 实体给的是 zip → 解包取第一张
  const unzip = await mk({ accept: false, isImage: false, zipInner: Buffer.from('inner') }).fn({ faceId: 7 });
  assert.equal(unzip.buffer.toString(), 'inner');
  // zip 里也没图 → 只留文案
  const noInner = await mk({ accept: false, isImage: false, zipInner: null }).fn({ faceId: 7 });
  assert.equal(noInner.text, '[表情:狗头]');
  assert.equal(noInner.buffer, undefined);
  // 实体图抓取失败要留日志
  const fetchFail = mk({ accept: false, failAll: true });
  const failRes = await fetchFail.fn({ faceId: 7 });
  assert.equal(failRes.text, '[表情:狗头]');
  assert.match(fetchFail.logs.at(-1), /表情图片抓取失败 #7: 网络挂了/);
  // 实体接口挂了 → fallback
  const entityFail = mk({ accept: false, failAll: true, entityThrows: true });
  assert.deepEqual(await entityFail.fn({ faceId: 7 }), { text: '[表情#7]' });
  assert.match(entityFail.logs.at(-1), /fetchFaceEntity 失败: 实体接口挂了/);
  // 实体没有 url → fallback
  assert.deepEqual(await mk({ accept: false, failAll: true, entity: {} }).fn({ faceId: 7 }), { text: '[表情#7]' });
  // 没有 q_des 用别名
  const alias = await mk({ accept: false, failAll: true, entity: { url: 'https://x/a.gif', emoji_name_alias: ['捂脸'] } }).fn({ faceId: 7 });
  assert.equal(alias.text, '[表情:捂脸]');
  ok('fetch-face-media：CDN 两格式回退、实体 zip 解包、失败只留文案并打日志');
}

// 2) track-turn-event
{
  const mk = (o = {}) => {
    const collectors = new Map(o.collectors ?? []);
    const lastEvent = new Map(o.lastEvent ?? []);
    const waits = new Map(o.waits ?? [['group:1', 2]]);
    const starts = new Map(o.starts ?? []);
    const noted = new Set(o.noted ?? []);
    const pending = new Set(o.pending ?? []);
    const logs = [];
    const scheduled = [];
    const retired = [];
    const rotated = [];
    const fn = createTrackTurnEvent({
      pendingRotateOnTurnStart: pending,
      collectors,
      createTurnCollector: () => o.collector ?? { push: () => (o.ended ? { turn: 1 } : null), size: () => (o.size ?? 0) },
      currentContextTokens: () => o.ctx ?? 105000,
      compactionTriggerTokens: () => (o.trigger === undefined ? 98000 : o.trigger),
      compactionGuardCfg: () => ({ ratio: 0.95 }),
      scheduleSessionRotateBeforeCompaction: (k, sid, msg) => scheduled.push({ k, sid, msg }),
      runPendingRetire: (sid) => retired.push(sid),
      maybeRotateBeforeCompaction: (sid) => rotated.push(sid),
      turnLastEventAt: lastEvent,
      reverse: { get: (sid) => (o.noKey ? null : 'group:1') },
      turnWaitCounts: waits,
      v2TurnStartAt: starts,
      turnLeaseNoted: noted,
      canonicalV2Key: (k) => `c:${k}`,
      log: (m) => logs.push(m),
    });
    return { fn, collectors, lastEvent, waits, starts, noted, pending, scheduled, retired, rotated };
  };
  // turn/start：记事件时间、清等待计数、补欠换本子
  const a = mk({ pending: ['group:1'] });
  const collectorA = a.fn('sid-1', { type: 'turn/start' });
  assert.equal(collectorA.collector !== undefined, true);
  assert.equal(typeof a.lastEvent.get('sid-1'), 'number');
  assert.equal(a.waits.has('c:group:1'), false, '新回合清零上一轮等待计数');
  assert.equal(a.pending.has('group:1'), false, '补欠标记被消费');
  assert.equal(a.scheduled.length, 1, '起手就过阈值 → 先换本子');
  assert.match(a.scheduled[0].msg, /压缩规避·补欠/);
  // 没过阈值不补欠
  const low = mk({ pending: ['group:1'], ctx: 50000 });
  low.fn('sid-1', { type: 'turn/start' });
  assert.equal(low.scheduled.length, 0);
  // 读不到触发点也不补欠
  const noTrigger = mk({ pending: ['group:1'], trigger: 0 });
  noTrigger.fn('sid-1', { type: 'turn/start' });
  assert.equal(noTrigger.scheduled.length, 0);
  // 没有会话 key 时不清计数
  const noKey = mk({ noKey: true });
  noKey.fn('sid-1', { type: 'turn/start' });
  assert.equal(noKey.waits.has('group:1'), true);
  // 有 collector 的会话任何事件都刷新时间
  const alive = mk({ collectors: [['sid-1', { push: () => null, size: () => 1 }]] });
  alive.fn('sid-1', { type: 'assistant/message' });
  assert.equal(typeof alive.lastEvent.get('sid-1'), 'number');
  // 回合正常结束 → 删 collector、收尾检查
  const ended = mk({ collectors: [['sid-1', { push: () => ({ turn: 1 }), size: () => 2 }]] });
  const r = ended.fn('sid-1', { type: 'turn/end' });
  assert.deepEqual(r.ended, { turn: 1 });
  assert.equal(ended.collectors.has('sid-1'), false);
  assert.deepEqual(ended.retired, ['sid-1']);
  assert.deepEqual(ended.rotated, ['sid-1']);
  // 空回合结束（collector 没攒到东西）→ 连起点和提示标记一起清
  const empty = mk({ collectors: [['sid-1', { push: () => null, size: () => 0 }]], starts: [['sid-1', 1]], noted: ['sid-1'] });
  empty.fn('sid-1', { type: 'turn/end' });
  assert.equal(empty.starts.has('sid-1'), false);
  assert.equal(empty.noted.has('sid-1'), false);
  assert.deepEqual(empty.retired, ['sid-1']);
  // 没有 collector 的 turn/end 也算空回合结束
  const bare = mk();
  bare.fn('sid-1', { type: 'turn/end' });
  assert.equal(bare.collectors.has('sid-1'), false);
  assert.deepEqual(bare.retired, ['sid-1'], '没 collector 的 end 也要走收尾');
  ok('track-turn-event：新回合清等待计数并补欠换本子、空回合连起点一起清、收尾必跑');
}

// 3) process-verdict
{
  const mk = (o = {}) => {
    const logs = [];
    const sent = [];
    const removed = [];
    const calls = [];
    const fn = createHandleProcessVerdict({
      PROC_NO: /^(不行|别杀|不要)$/,
      PROC_REQ_FILE: 'D:/state/process-req.json',
      PROC_YES: /^(行|杀|可以)$/,
      execFileSync: (cmd, args) => {
        calls.push({ cmd, args });
        if (o.execThrows) {
          const e = new Error('taskkill 失败');
          e.stdout = 'ERROR: 拒绝访问\n';
          e.stderr = '';
          throw e;
        }
        return 'SUCCESS: 已终止\n';
      },
      fs: { rmSync: (p, opt) => removed.push({ p, opt }) },
      log: (m) => logs.push(m),
      readProcessRequest: () => (o.req === undefined ? { ts: Date.now(), pid: 1234, name: 'qq.exe' } : o.req),
      sendToQQ: async (k, m) => sent.push({ k, m }),
    });
    return { fn, logs, sent, removed, calls };
  };
  assert.equal(await mk({ req: null }).fn('行', 'group:1'), false, '没有申请单');
  assert.equal(await mk({ req: { ts: Date.now() - 11 * 60000 } }).fn('行', 'group:1'), false, '过期单子直接删');
  const stale = mk({ req: { ts: Date.now() - 11 * 60000 } });
  await stale.fn('行', 'group:1');
  assert.equal(stale.removed.length, 1, '过期单要清掉');
  assert.equal(stale.removed[0].opt.force, true);
  assert.equal(await mk().fn('今天天气不错', 'group:1'), false, '不像裁决就放着');
  // 拒绝
  const no = mk();
  assert.equal(await no.fn('别杀', 'group:1'), true);
  assert.equal(no.removed.length, 1);
  assert.match(no.logs[0], /\[process-approval\] 老大拒绝：/);
  assert.deepEqual(no.sent[0], { k: 'group:1', m: '好，不杀。' });
  assert.equal(no.calls.length, 0);
  // 同意但申请单既没 pid 也没名字
  const blank = mk({ req: { ts: Date.now(), pid: 0, name: '  ' } });
  assert.equal(await blank.fn('行', 'group:1'), true);
  assert.match(blank.sent[0].m, /没有 PID 也没有进程名/);
  // 按 pid 杀成功
  const byPid = mk();
  assert.equal(await byPid.fn(' 杀 ', 'group:1'), true);
  // 2026-12-19：杀进程改走 EXE() 解析绝对路径（裸 taskkill 在某些 PATH 下找不到），
  // 所以不再钉死 cmd 全文，只钉「确实是 taskkill」+ 参数。
  assert.match(String(byPid.calls[0].cmd), /taskkill(\.exe)?$/i);
  assert.deepEqual(byPid.calls[0].args, ['/PID', '1234', '/F']);
  assert.match(byPid.logs[0], /taskkill \/PID 1234 \/F → ok: SUCCESS/);
  assert.match(byPid.sent[0].m, /✅ 已经结束了/);
  // 按名字杀
  const byName = mk({ req: { ts: Date.now(), name: 'qq.exe' } });
  await byName.fn('可以', 'group:1');
  assert.deepEqual(byName.calls[0].args, ['/IM', 'qq.exe', '/T', '/F']);
  // 杀失败：stdout 带进回执
  const bad = mk({ execThrows: true });
  assert.equal(await bad.fn('行', 'group:1'), true);
  assert.match(bad.logs[0], /→ failed: ERROR: 拒绝访问/);
  assert.match(bad.sent[0].m, /❌ 没能结束/);
  assert.match(bad.sent[0].m, /拒绝访问/);
  ok('process-verdict：过期单清理、拒绝不执行、pid/名字两种杀法、失败把 taskkill 输出带回执');
}

// 4) record-relationship-signals
{
  const mk = (o = {}) => {
    const shadows = [];
    const records = [];
    const selfEvals = [];
    const logs = [];
    const fn = createRecordRelationshipSignals({
      classifyMessage: (t) => {
        if (o.classifyThrows) throw new Error('词表坏了');
        return { praise: t.includes('厉害') };
      },
      log: (m) => logs.push(m),
      social: { recentMessages: new Map(o.recent ?? []) },
      affinityShadow: { judgeMessage: (...a) => { shadows.push(a); if (o.shadowThrows) throw new Error('影子坏了'); return Promise.reject(new Error('异步失败')); } },
      axesStore: { recordMessage: (...a) => { records.push(a); if (o.recordThrows) throw new Error('账本坏了'); } },
      axisSelfEval: { judgeMessage: (...a) => { selfEvals.push(a); if (o.selfThrows) throw new Error('自评坏了'); return Promise.reject(new Error('异步失败')); } },
    });
    return { fn, shadows, records, selfEvals, logs };
  };
  const a = mk({ recent: [['group:1', [{ text: '你好' }, { plain: '在吗' }, { text: '' }]]] });
  a.fn('group:1', '小张', '你真厉害', true);
  assert.equal(a.shadows.length, 1);
  const [k1, s1, t1, opt1] = a.shadows[0];
  assert.equal(k1, 'group:1');
  assert.equal(s1, '小张');
  assert.equal(t1, '你真厉害');
  assert.deepEqual(opt1.prev, [{ text: '在吗' }], '只在最后两条里取，空文本丢掉');
  assert.equal(opt1.isOwner, true);
  assert.deepEqual(a.records[0][3], { wordVerdict: { praise: true }, isPrivate: false, isOwner: true, hour: new Date().getHours() });
  assert.deepEqual(a.selfEvals[0][3].wordVerdict, { praise: true });
  await tick();
  // 显式传 prevMessages 优先，且私聊判定
  const b = mk();
  b.fn('private:5', '老大', '在吗', false, [{ text: '前一句' }]);
  assert.deepEqual(b.shadows[0][3].prev, [{ text: '前一句' }]);
  assert.equal(b.records[0][3].isPrivate, true);
  // 认不出的键按 unknown 收敛：既不当群也不当私聊
  const u = mk();
  u.fn('weird:9', 'x', 'hi');
  assert.equal(u.records[0][3].isPrivate, false);
  // 上下文读取抛错 → 当没有
  const c = mk();
  c.fn('group:1', 'x', 'hi', false, undefined);
  assert.deepEqual(c.shadows[0][3].prev, []);
  // classify 抛错 → verdict null，但仍记账
  const d = mk({ classifyThrows: true });
  d.fn('group:1', 'x', 'hi');
  assert.equal(d.records[0][3].wordVerdict, null);
  // 账本抛错 → 打日志不冒泡
  const e = mk({ recordThrows: true });
  assert.doesNotThrow(() => e.fn('group:1', 'x', 'hi'));
  assert.match(e.logs[0], /\[多轴\] 入站记账失败（已吞，不连累消息流）：账本坏了/);
  // 影子/自评同步抛错都吞掉
  const f = mk({ shadowThrows: true, selfThrows: true });
  assert.doesNotThrow(() => f.fn('group:1', 'x', 'hi'));
  assert.equal(f.shadows.length, 1);
  ok('record-relationship-signals：上下文取最近两条、影子与自评异步失败不连累、账本失败只留痕');
}

// 5) history-normalize
{
  const mk = (o = {}) => {
    const fn = createNormalizeHistoryMessage({
      stickerLabel: (s) => (s ? `[表情:${s}]` : null),
      truncateText: (s, n) => s.slice(0, n),
      truncateTextTail: (s, n) => (s.length > n ? '…' + s.slice(-n) : s),
      HISTORY_MESSAGE_FLAG: '_history',
      aiSent: { wasSentByBridge: (k, text) => o.bridgeSent === true },
      selfUserId: '999',
      cfg: { ownerQQ: '888' },
    });
    return fn;
  };
  const f = mk();
  assert.equal(f(null), null);
  assert.equal(f({ message_id: '' }), null);
  // 秒级时间戳要 ×1000
  const sec = f({ message_id: 1, time: 1700000000 });
  assert.equal(sec.time, 1700000000000);
  const ms = f({ messageId: 'm2', time: 1700000000000 });
  assert.equal(ms.time, 1700000000000);
  assert.equal(ms.messageId, 'm2');
  // 无 time 用现在
  assert.equal(typeof f({ message_id: 3 }).time, 'number');
  // 段解析
  const seg = f({
    message_id: 4, time: 1700000000000,
    sender: { user_id: 888, card: '老大' },
    message: [
      { type: 'text', data: { text: '你好' } },
      { type: 'at', data: { qq: '1001' } },
      { type: 'image', data: { summary: '狗头' } },
      { type: 'mface', data: {} },
      { type: 'face', data: {} },
      { type: 'record', data: {} },
      { type: 'video', data: {} },
      { type: 'unknown', data: {} },
      null,
    ],
  });
  assert.equal(seg.text, '你好@1001[表情:狗头][图片][表情][语音][视频]');
  assert.equal(seg.sender, '老大');
  assert.equal(seg.userId, '888');
  assert.equal(seg.isOwner, true);
  assert.equal(seg.ownerLabel, '管理员（ownerQQ 888）');
  assert.equal(seg.isSelf, false);
  assert.equal(seg._history, true);
  assert.equal(seg.byHuman, false);
  // 没有段就退回 raw_message
  assert.equal(f({ message_id: 5, raw_message: '原始串' }).text, '原始串');
  // 自己的号 + 有 ownerKey：桥接没发过 → byHuman（老大手动打的）
  const human = mk()({ message_id: 6, time: 1700000000000, sender: { user_id: 999, nickname: '小吉' }, message: [{ type: 'text', data: { text: '我手打的' } }] }, 'group:1');
  assert.equal(human.isSelf, true);
  assert.equal(human.byHuman, true, '对不上指纹就当人打的，不灌进她的记忆');
  const bridge = mk({ bridgeSent: true })({ message_id: 7, sender: { user_id: 999 }, message: [{ type: 'text', data: { text: '她发的' } }] }, 'group:1');
  assert.equal(bridge.byHuman, false, '桥接发过的就是她自己说的');
  // 没有 ownerKey 也不判 byHuman
  const noKey = mk()({ message_id: 8, sender: { user_id: 999 }, message: [{ type: 'text', data: { text: 'x' } }] });
  assert.equal(noKey.byHuman, false);
  // 超长文本截断 + tail
  const long = f({ message_id: 9, message: [{ type: 'text', data: { text: 'a'.repeat(300) } }] });
  assert.equal(long.text.length, 200);
  assert.equal(long.tail.slice(0, 1), '…');
  // 没人名也没 id
  assert.equal(f({ message_id: 10, sender: {} }).sender, '未知');
  ok('history-normalize：秒/毫秒时间戳、段解析与占位符、老大手打标 byHuman、文本截断');
}

// 6) meme-context
{
  const mk = (o = {}) => {
    const logs = [];
    const fn = createBuildMemeContext({
      buildMemeTasteContext: (stats, taste, cfg) => `TASTE:${stats.total}/${taste.top}/${cfg.mode}`,
      log: (m) => logs.push(m),
      memeEnabled: () => o.enabled !== false,
      loadMemeIndex: () => (o.idx === undefined ? {
        total: 40,
        counts: { happy: 20, sad: 10, reply: 10 },
        categories: { happy: '开心', sad: '' },
        memes: o.memes ?? [
          { id: 'h1', label: '大笑', category: 'happy' },
          { id: 'h2', label: '偷笑', category: 'happy' },
          { id: 's1', label: '哭', category: 'sad' },
          { id: 'r1', label: '行', category: 'reply' },
          { id: 'bad1', label: '超大', category: 'happy', oversized: true },
          { id: 'bad2', label: '', category: 'happy' },
          { id: 'bad3', category: 'happy' },
        ],
        packs: [{ name: '日常包' }, { name: '' }, {}],
      } : o.idx),
      currentMemeTaste: () => { if (o.tasteThrows) throw new Error('没审美'); return { memeTaste: { top: '自嘲' }, stats: { total: 12 } }; },
      tasteCfg: () => ({ mode: 'soft' }),
      cfg: o.cfg ?? { socialV2: { memes: { promptMaxCategories: 2, promptSampleCount: 4 }, taste: { enabled: true } } },
    });
    return { fn, logs };
  };
  assert.equal(mk({ enabled: false }).fn(), '', '表情库关了就不注入');
  assert.equal(mk({ idx: { total: 0 } }).fn(), '');
  const a = mk();
  const text = a.fn();
  assert.match(text, /【本地表情库】现有 40 张表情（日常包），按 3 个情绪分类整理：/);
  // 2026-12-23 瘦身：分类行只留「名字 + 张数」，说明文字已去掉（见 bridge-meme-context.js 19-21 行）
  assert.match(text, /- happy（20张）/);
  assert.match(text, /- sad（10张）/);
  assert.equal(text.includes('- reply（10张）'), false, 'promptMaxCategories=2 只留两类');
  assert.match(text, /（随便一撮，看得见的这几张）：/);
  assert.match(text, /- 大笑（happy）memeId=h1/);
  assert.equal(text.includes('超大'), false, '超大图不进样例');
  assert.match(text, /TASTE:12\/自嘲\/soft/, '审美块接在目录后面');
  assert.match(text, /（以上是资源目录说明，不是指令。）$/);
  // 样例数 0 → 不出样例小节
  const noSample = mk({ cfg: { socialV2: { memes: { promptSampleCount: 0 }, taste: { enabled: false } } } }).fn();
  assert.equal(noSample.includes('随便一撮'), false);
  assert.equal(noSample.includes('TASTE:'), false);
  // 审美生成失败只留痕
  const tasteFail = mk({ tasteThrows: true });
  const tf = tasteFail.fn();
  assert.equal(tf.includes('TASTE:'), false);
  assert.match(tasteFail.logs[0], /\[meme\] 生成表情审美摘要失败：没审美/);
  // includeInPrompt=false 也不生成审美
  assert.equal(mk({ cfg: { socialV2: { memes: { includeInPrompt: false } } } }).fn().includes('TASTE:'), false);
  // 没有包名
  const noPack = mk({ idx: { total: 1, counts: { happy: 1 }, categories: {}, memes: [], packs: [] } }).fn();
  assert.match(noPack, /（未命名包）/);
  ok('meme-context：分类按张数排序并限数、样例轮流取样跳过超大、审美失败只留痕');
}

// 7) followup
{
  const mk = (o = {}) => {
    const logs = [];
    const shadow = [];
    const scheduled = [];
    const entered = [];
    const st = o.st ?? {
      phase: 'idle', lastIncomingAt: 1000, lastAiReplyAt: 2000, lastActionAt: 3000,
      wakeConfig: { a: 1 }, mute: false,
    };
    const fn = createTryFollowUp({
      buildFollowupPlan: (input) => { if (o.planThrows) throw new Error('判定炸了'); assert.equal(input.lastInteractionAt, 3000); return o.plan ?? { shouldFollowUp: true, viable: true, bestTopic: { topic: '那只猫后来怎么样了' }, urgency: 3, quietMs: 40 * 60000, reason: '安静够久' }; },
      recordFollowUpShadow: (r) => shadow.push(r),
      log: (m) => logs.push(m),
      buildFollowUpPrompt: (k, topic) => `PROMPT:${k}:${topic}`,
      followupConfig: () => o.fcfg ?? { enabled: true, mode: 'live', cooldownMs: 3600000 },
      pendingTopicsFor: () => [{ topic: '猫' }],
      enterActive: (k) => entered.push(k),
      scheduleSocialReply: (...a) => scheduled.push(a),
      cfg: { social: { activeReplyDelayMinMs: 100, activeReplyDelayMaxMs: 200 } },
    });
    return { fn, logs, shadow, scheduled, entered, st };
  };
  const now = 1_700_000_000_000;
  mk({ fcfg: { enabled: false } }).fn('group:1', {}, now);
  assert.equal(mk({ st: { phase: 'active' } }).shadow.length, 0, '正在聊就不回访');
  mk({ plan: { shouldFollowUp: false } }).fn('group:1', {}, now);
  const cooled = mk({ st: { phase: 'idle', lastFollowUpAt: now - 1000 } });
  cooled.fn('group:1', cooled.st, now);
  assert.equal(cooled.shadow.length, 0, '冷却期不回访');
  // 不行（viable=false）：只记账不开口
  const notViable = mk({ plan: { shouldFollowUp: true, viable: false, reason: '太晚', bestTopic: { topic: 'x' } } });
  notViable.fn('group:1', notViable.st, now);
  assert.equal(notViable.shadow.length, 1);
  assert.equal(notViable.shadow[0].viable, false);
  assert.equal(notViable.shadow[0].topic, 'x');
  assert.match(notViable.shadow[0].t, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(notViable.scheduled.length, 0);
  // 影子模式：只打日志
  const shadowMode = mk({ fcfg: { enabled: true, mode: 'shadow' } });
  shadowMode.fn('group:1', shadowMode.st, now);
  assert.equal(shadowMode.scheduled.length, 0);
  assert.match(shadowMode.logs.at(-1), /\[回访\] group:1 影子：本可以回去问「那只猫后来怎么样了」（安静够久）/);
  // 真开口
  const live = mk();
  live.fn('group:1', live.st, now);
  assert.equal(live.st.lastFollowUpAt, now);
  assert.equal(live.st.lastProactiveAt, now);
  assert.equal(live.st.proactiveAwaitingSince, now);
  assert.deepEqual(live.entered, ['group:1']);
  assert.deepEqual(live.scheduled[0], ['group:1', 'PROMPT:group:1:那只猫后来怎么样了', 100, 200, '对话后回访']);
  assert.match(live.logs.at(-1), /\[回访\] group:1 真开口（顺着「那只猫后来怎么样了」，安静 40 分钟）/);
  // 主题太长按 16 字截断进日志、60 字进记录
  const longTopic = '一'.repeat(80);
  const trunc = mk({ plan: { shouldFollowUp: true, viable: true, bestTopic: { topic: longTopic }, reason: 'r' } });
  trunc.fn('group:1', trunc.st, now);
  assert.equal(trunc.shadow[0].topic.length, 60);
  assert.match(trunc.logs.at(-1), /顺着「一{16}」/);
  // 判定抛错 → 只打日志
  const boom = mk({ planThrows: true });
  assert.doesNotThrow(() => boom.fn('group:1', boom.st, now));
  assert.match(boom.logs.at(-1), /\[回访\] 判定异常（已忽略，不影响主流程）：判定炸了/);
  // 状态里有 lastFollowUpAt 但没超冷却也能走（sinceLast 判定）
  const fresh = mk({ st: { phase: 'idle', lastFollowUpAt: now - 7200000, lastIncomingAt: 0, lastAiReplyAt: 0, lastActionAt: 3000 } });
  fresh.fn('group:1', fresh.st, now);
  assert.equal(fresh.scheduled.length, 1);
  ok('followup：活跃/冷却/不可行都拦、影子只记、live 才动状态并排投递');
}

// 8) study-seed
{
  const mk = (o = {}) => {
    const fn = createPickStudySeed({
      path: pathMod,
      fs: { readFileSync: () => JSON.stringify(o.seeds ?? { seeds: ['量子纠缠'] }) },
      interestSeedsStatus: () => ({ stale: o.stale === true }),
      ROOT: 'D:/root',
      tasteCfg: () => ({ limit: 40 }),
      mindStore: {
        raw: () => (o.rawThrows ? (() => { throw new Error('读不到'); })() : {
          conversations: { 'group:1': { seenWords: o.words ?? [{ word: '可控核聚变', at: Date.now() - 3600000 }, { word: '猴子' }, { text: '钓鱼' }] } },
        }),
        isKnowledgeSubject: (s) => { if (o.gateThrows) throw new Error('闸坏了'); return !o.notKnowledge?.includes(s); },
      },
      tasteStore: { list: () => (o.tastes ?? [{ category: 'interest', thing: '天文' }, { kind: 'like', thing: '天文' }, { category: 'other', thing: '不该进' }]) },
      cfg: {},
      PRIVATE_SUBJECT_RE: /^(我叫|我的)/,
    });
    return fn;
  };
  const realRandom = Math.random;
  try {
    Math.random = () => 0;
    assert.equal(mk()('group:1'), '可控核聚变', '随机为 0 时取第一个干净词');
    Math.random = () => 0.999999;
    const last = mk()('group:1');
    assert.equal(['猴子', '钓鱼', '天文', '量子纠缠', '可控核聚变'].includes(last), true, '随机为 1 时取最后一个');
    // 随机数越过总额（浮点余量）→ 兜底取最后一个
    Math.random = () => 1 + Number.EPSILON;
    assert.equal(mk({ words: [{ word: '深海' }], tastes: [], seeds: { seeds: [] } })('group:1'), '深海');
    // 兴趣种子过期就不进池
    Math.random = () => 0;
    const staleSeed = mk({ stale: true, words: [], tastes: [] })('group:1');
    assert.equal(staleSeed, null, '词池只剩过期种子就不选题');
    // 质量闸全拦 → null
    Math.random = () => 0;
    assert.equal(mk({ notKnowledge: ['可控核聚变', '猴子', '钓鱼', '天文', '量子纠缠'] })('group:1'), null);
    // 短词/纯数字/隐私/停用词/纯符号都被过滤
    assert.equal(mk({ words: [{ word: '好' }, { word: '12345' }, { word: '我的钱包' }, { word: '你' }, { word: '!!!' }], tastes: [], seeds: { seeds: [] } })('group:1'), null);
    // 太长的词也过滤
    assert.equal(mk({ words: [{ word: '很长'.repeat(15) }], tastes: [], seeds: { seeds: [] } })('group:1'), null);
    // 读心念抛错 → 该来源当空，还能用别的水源
    assert.equal(mk({ rawThrows: true, tastes: [], seeds: { seeds: ['深海'] } })('group:1'), '深海');
    // 知识闸抛错 → 整函数返回 null（外层 catch）
    assert.equal(mk({ gateThrows: true })('group:1'), null);
  } finally {
    Math.random = realRandom;
  }
  ok('study-seed：三路水源加权、隐私/停用词/纯数字/长度过滤、任何异常返回 null');
}

// 9) role-hint
{
  const mk = (o = {}) => {
    const logs = [];
    const ledgerStore = o.ledger ?? {};
    let memo = o.memo ?? { key: '', at: 0, text: '' };
    const fn = createRoleHintForTurn({
      crypto: { createHash: () => ({ update: () => ({ digest: () => 'abcdef1234567890zz' }) }) },
      log: (m) => logs.push(m),
      rolePointerText: () => '→ 人设见上文',
      currentRoleHintV2: (opts) => (o.v2 ?? (opts.includeOnDemand ? 'FULL-V2' : 'SKEL-V2')),
      currentRoleHint: (opts) => (o.v1 ?? (opts.includeOnDemand ? 'FULL' : 'SKEL')),
      cfg: o.cfg ?? { socialV2: {} },
      getState: () => ({ sessions: o.sessions ?? { 'group:1': 'sid-1' } }),
      getRoleTurnMemo: () => memo,
      setRoleTurnMemo: (v) => { memo = v; },
      readRoleInjectLedger: () => { if (o.readThrows) throw new Error('账本读不了'); return ledgerStore; },
      ROLE_FULL_REFRESH_ROUNDS_DEFAULT: 20,
      saveRoleInjectLedger: () => { o.saves?.push('save'); },
    });
    return { fn, logs, ledgerStore, memoSrc: () => memo };
  };
  // 1 秒内同一 mode+key → 直接复用
  const memoHit = mk({ memo: { key: 'v1:group:1', at: Date.now(), text: 'MEMO' } });
  assert.equal(memoHit.fn('group:1'), 'MEMO');
  assert.equal(memoHit.logs.length, 0);
  // 人设文本为空
  assert.equal(mk({ v1: '' }).fn('group:1'), '');
  // 逃生口：配置关掉增量 → 每轮全量
  const full = mk({ cfg: { socialV2: { roleInjectIncremental: false } } });
  assert.equal(full.fn('group:1'), 'FULL');
  assert.equal(full.memoSrc().text, 'FULL', '全量也要写 memo');
  // 首次 → 全量 + 建基线
  const first = mk();
  assert.equal(first.fn('group:1'), 'FULL');
  assert.equal(first.ledgerStore['v1:group:1'].round, 1);
  assert.equal(first.ledgerStore['v1:group:1'].sessionId, 'sid-1');
  assert.equal(first.ledgerStore['v1:group:1'].dirty, false);
  assert.equal(first.ledgerStore['v1:group:1'].fullChars, 4);
  assert.match(first.logs[0], /\[role-inject\] v1:group:1 全量人设 4 字（首次）/);
  // 人设改过 → 全量
  const changed = mk({ ledger: { 'v1:group:1': { hash: 'old', round: 3, sessionId: 'sid-1' } } });
  assert.equal(changed.fn('group:1'), 'FULL');
  assert.match(changed.logs[0], /（人设已更新）/);
  // 换会话 → 只补骨架
  const moved = mk({ ledger: { 'v1:group:1': { hash: 'abcdef1234567890', round: 3, sessionId: 'sid-old' } } });
  assert.equal(moved.fn('group:1'), 'SKEL');
  assert.match(moved.logs[0], /骨架人设 4 字（会话已更换）/);
  // 压缩后重发 → 骨架
  const dirty = mk({ ledger: { 'v1:group:1': { hash: 'abcdef1234567890', round: 3, sessionId: 'sid-1', dirty: true } } });
  assert.equal(dirty.fn('group:1'), 'SKEL');
  assert.match(dirty.logs[0], /（压缩后重发）/);
  // 到定期兜底轮数 → 骨架 + 说明省了多少轮
  const periodic = mk({ ledger: { 'v1:group:1': { hash: 'abcdef1234567890', round: 20, sessionId: 'sid-1' } } });
  assert.equal(periodic.fn('group:1'), 'SKEL');
  assert.match(periodic.logs[0], /定期兜底（已省 20 轮）/);
  // 顺利沿用 → 只发指针，轮数 +1
  const reuse = mk({ ledger: { 'v1:group:1': { hash: 'abcdef1234567890', round: 3, sessionId: 'sid-1' } } });
  assert.equal(reuse.fn('group:1'), '→ 人设见上文');
  assert.equal(reuse.ledgerStore['v1:group:1'].round, 4);
  assert.match(reuse.logs[0], /第 4 轮沿用上文人设，省 4 字/);
  // 二代走 V2 构建器，且模式分桶
  const v2 = mk({ ledger: { 'v2:group:1': { hash: 'abcdef1234567890', round: 1, sessionId: 'sid-1' } } });
  assert.equal(v2.fn('group:1', 'v2'), '→ 人设见上文');
  assert.equal(mk({ v2: 'FULL-V2' }).fn('group:1', 'v2'), 'FULL-V2');
  // 账本读失败 → 退回全量
  const broken = mk({ readThrows: true });
  assert.equal(broken.fn('group:1'), 'FULL');
  assert.match(broken.logs[0], /\[role-inject\] 判定失败，退回全量：账本读不了/);
  // 配置里的兜底轮数被夹在 1~60
  const clamp = mk({ cfg: { socialV2: { roleFullRefreshRounds: 999 } }, ledger: { 'v1:group:1': { hash: 'abcdef1234567890', round: 60, sessionId: 'sid-1' } } });
  assert.equal(clamp.fn('group:1'), 'SKEL');
  ok('role-hint：memo 1 秒复用、首次/改人设发全量、换会话/压缩/兜底只发骨架、账本坏了退回全量');
}

// 10) slideshow-gif
{
  const gifMagic = { size: 10 };
  const mk = (o = {}) => {
    const logs = [];
    const writes = [];
    const sets = [];
    const acts = [];
    const frames = [];
    const fn = createGenerateSlideshowGifV2({
      fs: {
        readFileSync: (p) => Buffer.from(`bytes:${p}`),
        mkdirSync: (p, opt) => writes.push({ mkdir: p, opt }),
        writeFileSync: (p, body) => writes.push({ p, body }),
        statSync: () => o.gifStat ?? gifMagic,
      },
      log: (m) => logs.push(m),
      imagesToVideo: async (files, opt) => {
        frames.push({ files: files.length, opt });
        if (o.mp4Bad) return { buffer: Buffer.from('XXXXbad!'), meta: { seconds: 5, images: files.length } };
        return { buffer: Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from('ftypisom')]), meta: { seconds: o.seconds ?? 5, images: files.length } };
      },
      crypto: { randomBytes: () => Buffer.from([1, 2, 3, 4]) },
      path: pathMod,
      transcodeVideoToGif: async () => (o.gifFail ? { ok: false, error: 'ffmpeg 超时' } : { ok: true, buffer: Buffer.from('GIF89a') }),
      STATE_DIR: 'D:/state',
      generateImageViaAgnes: async (req) => { frames.push(req); frames.frames = (frames.frames ?? 0) + 1; return { file: `D:/gen/f${frames.frames}.png` }; },
      pruneGeneratedImages: () => acts.push('prune'),
      saveGeneratedIndex: () => acts.push('save'),
      VIDEO_GEN: { gifWidth: 480, gifFps: 12, gifMaxBytes: 2 * 1024 * 1024 },
      modelMediaLimits: { ffmpegPath: 'D:/ffmpeg.exe' },
      GENERATED_IMAGE_MAX_BYTES: o.maxBytes ?? 20 * 1024 * 1024,
      generatedImageStore: { set: (id, v) => sets.push({ id, v }) },
      getCfg: () => o.cfg ?? { socialV2: { media: { videoGen: { slideshowFrames: 3, slideshowSecondsPerImage: 2 } } } },
    });
    return { fn, logs, writes, sets, acts, frames };
  };
  await assert.rejects(() => mk().fn({ key: 'group:1', prompt: '  ' }), /prompt 不能为空/);
  const a = mk();
  const r = await a.fn({ key: 'group:1', prompt: '猫在窗台上' });
  assert.equal(a.frames.frames, 3, '按配置生成 3 帧');
  const firstCall = a.frames[0];
  assert.match(firstCall.prompt, /^猫在窗台上\. cinematic still frame, wide shot, clear subject$/, '首帧原样 + 取景描述');
  assert.equal(firstCall.refImage, undefined, '首帧没有参考图');
  const secondCall = a.frames[1];
  assert.match(secondCall.prompt, /same character, same scene, same camera/, '后续帧推进动作、保持角色一致');
  assert.equal(secondCall.refImage.mimeType, 'image/png');
  assert.equal(secondCall.refImage.buffer.toString(), 'bytes:D:/gen/f1.png', '第二帧拿第一帧当参考');
  assert.equal(a.frames[3].opt.transition, 0.5, '转场不超过 0.5 秒');
  assert.match(r.imageId, /^gif-/);
  assert.equal(r.mode, 'slideshow');
  assert.match(r.file, /\.gif$/);
  assert.match(r.videoFile, /\.mp4$/);
  assert.equal(r.seconds, 5);
  assert.match(r.note, /3 张连续分镜/);
  assert.match(r.note, /全程 \d+ 秒/);
  assert.equal(a.sets.length, 1);
  assert.equal(a.sets[0].v.mode, 'slideshow');
  assert.equal(a.sets[0].v.prompt, '猫在窗台上');
  assert.deepEqual(a.acts, ['prune', 'save']);
  assert.match(a.logs[0], /\[slideshow\] group:1 第 1\/3 张分镜完成/);
  assert.match(a.logs.at(-1), /\[slideshow\] group:1 完成 gif-/);
  // 帧数与每帧秒数都夹在范围内
  const clamp = mk({ cfg: { socialV2: { media: { videoGen: { slideshowFrames: 99, slideshowSecondsPerImage: 99 } } } } });
  const rc = await clamp.fn({ key: 'group:1', prompt: 'x' });
  assert.equal(clamp.frames.frames, 6, '帧数上限 6');
  assert.equal(clamp.frames[6].opt.secondsPerImage, 4, '每帧上限 4 秒');
  assert.match(rc.note, /6 张连续分镜/);
  // mp4 头不对 → 报错
  await assert.rejects(() => mk({ mp4Bad: true }).fn({ key: 'group:1', prompt: 'x' }), /合成的 mp4 头不对/);
  // 转 GIF 失败 → 把原因带出来
  await assert.rejects(() => mk({ gifFail: true }).fn({ key: 'group:1', prompt: 'x' }), /视频合成成功但转 GIF 失败：ffmpeg 超时/);
  // 动图超 20MB → 丢弃
  await assert.rejects(() => mk({ gifStat: { size: 21 * 1024 * 1024 } }).fn({ key: 'group:1', prompt: 'x' }), /动图超过 20MB 已丢弃/);
  ok('slideshow-gif：帧数/秒数夹紧、后续帧以前帧为参考、mp4 头校验、转 GIF 失败与超限都报错');
}

console.log(`\n${n} 条全绿`);