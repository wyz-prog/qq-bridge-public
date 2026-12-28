// batch33：又一批单函数工厂/纯函数的「桩依赖 + 真跑」直测。
// 目标：absence-note / auto-viewed-image-lib / bridge-carryover / bridge-chain-advance /
//       bridge-drain-desktop-tier-events / bridge-fresh-angle / bridge-image-agnes /
//       bridge-image-text / bridge-maintain-pool-ledger / bridge-meme-persist
// 说明：这些工厂在 create 时把依赖取成局部常量，所以「换行为」必须换一整套桩再 create 一次。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { ABSENCE_DEFAULTS, resolveAbsenceConfig, describeGap, classifyGap, buildAbsenceBlock } from '../src/absence-note.js';
import { isImageMedia, pickDescribable, autoRememberImages } from '../src/auto-viewed-image-lib.js';
import { createCaptureCarryOverBeforeRetire } from '../src/bridge-carryover.js';
import { createChainAdvance } from '../src/bridge-chain-advance.js';
import { createDrainDesktopTierEvents } from '../src/bridge-drain-desktop-tier-events.js';
import { createFreshAngle } from '../src/bridge-fresh-angle.js';
import { createGenerateImageViaAgnes } from '../src/bridge-image-agnes.js';
import { createImageText } from '../src/bridge-image-text.js';
import { createMaintainPoolLedger } from '../src/bridge-maintain-pool-ledger.js';
import { createPersistMemeBuffer } from '../src/bridge-meme-persist.js';
import { modelChainCursor, tailRewindAt } from '../src/bridge-state.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'batch33-'));
let n = 0;
const ok = (msg) => { n += 1; console.log(`  ✓ ${msg}`); };

// ── 1. absence-note：断线实话（纯函数） ──────────────────────────
{
  assert.equal(ABSENCE_DEFAULTS.quietMin, 120);
  assert.equal(resolveAbsenceConfig({}).quietMin, 120, '没配置走默认');
  assert.equal(resolveAbsenceConfig({ socialV2: { absenceNote: { enabled: false } } }).enabled, false);
  const clamp = resolveAbsenceConfig({ socialV2: { absenceNote: { quietMin: 600, longGapMin: 60, maxChars: 10 } } });
  assert.equal(clamp.longGapMin, 600, 'longGapMin 不能小于 quietMin');
  assert.equal(clamp.maxChars, 40, 'maxChars 至少 40');
  assert.equal(resolveAbsenceConfig({ socialV2: { absenceNote: { quietMin: 'x', longGapMin: -1 } } }).quietMin, 120, '非法数字回默认');

  assert.equal(describeGap(0), '1 分钟');
  assert.equal(describeGap(45 * 60000), '45 分钟');
  assert.equal(describeGap(60 * 60000), '1 小时');
  assert.equal(describeGap(65 * 60000), '1 小时', '不足 10 分钟不显示');
  assert.equal(describeGap(90 * 60000), '1 小时 30 分钟');
  assert.equal(describeGap(24 * 3600000), '1 天');
  assert.equal(describeGap(25 * 3600000), '1 天 1 小时');
  assert.equal(describeGap('nope'), '');

  const now = 1700000000000;
  assert.equal(classifyGap({ lastAt: now - 60000, now }).level, 'none', '太短不说');
  assert.equal(classifyGap({ lastAt: now - 130 * 60000, now }).level, 'short');
  assert.equal(classifyGap({ lastAt: now - 9 * 3600000, now }).level, 'long');
  assert.equal(classifyGap({ lastAt: now + 60000, now }).level, 'none', '未来时间不标');
  assert.equal(classifyGap({ lastAt: 0, now }).level, 'none', '没有可信时间');
  assert.equal(classifyGap({ lastAt: new Date(now - 130 * 60000).toISOString(), now }).level, 'short', '字符串时间也认');
  assert.equal(classifyGap({ lastAt: now - 130 * 60000, now, cfg: { socialV2: { absenceNote: { enabled: false } } } }).level, 'none');

  assert.equal(buildAbsenceBlock({ lastAt: now - 60000, now }), '', '短了整段不注入');
  const short = buildAbsenceBlock({ lastAt: now - 130 * 60000, now, clockText: () => '20:00' });
  assert.match(short, /【你不在的这段时间】/);
  assert.match(short, /上一次有动静是 20:00/);
  assert.match(short, /隔了 2 小时/);
  assert.match(short, /别装作一直在/);
  assert.doesNotMatch(short, /别把上次的话头当刚说完往下接/, '短档不压话头');
  const long = buildAbsenceBlock({ lastAt: now - 9 * 3600000, now, clockText: () => '08:00' });
  assert.match(long, /别把上次的话头当刚说完往下接/);
  assert.match(long, /设备、程序、连接、会话、上下文、模型、提示词/, '内部词仍然封');
  assert.match(long, /\n\n$/, '末尾留空行');
  assert.equal(buildAbsenceBlock({ lastAt: now - 9 * 3600000, now, cfg: { socialV2: { absenceNote: { maxChars: 40 } } } }), '', '第一行都放不下就不说');
  ok('absence-note：配置夹取 / 人话时长 / 三档判定 / 超长按整行截断');
}

// ── 2. auto-viewed-image-lib：收图自动识图 ───────────────────────
{
  assert.equal(isImageMedia(null), false);
  assert.equal(isImageMedia({ kind: 'image' }), true);
  assert.equal(isImageMedia({ kind: 'sticker' }), true);
  assert.equal(isImageMedia({ kind: 'face' }), false);

  const picked = pickDescribable([
    { data: 'AAA', mimeType: 'image/png', text: '截图' },
    { data: '', mimeType: 'image/png' },
    { data: 'BBB', mimeType: 'video/mp4' },
    { data: 'CCC', mediaType: 'image/webp', kind: 'sticker', index: 7 },
    null,
  ]);
  assert.equal(picked.length, 2);
  assert.deepEqual(picked[0], { data: 'AAA', mimeType: 'image/png', label: '截图', index: 1 });
  assert.equal(picked[1].label, 'sticker', 'kind 当 label 兜底');
  assert.equal(picked[1].index, 7);

  const base = { images: [{ data: 'AAA', mimeType: 'image/png' }], key: 'private:1', desc: async () => '一只猫' };
  assert.equal((await autoRememberImages({ ...base, enabled: false })).disabled, true, '开关关掉直接返回');
  assert.equal((await autoRememberImages({ ...base, desc: null })).failed, 1, '没有 desc 算一次失败');

  const rec = [];
  const stat = await autoRememberImages({
    ...base, desc: async ({ label }) => `画面：${label}`,
    record: (x) => { rec.push(x); return { ok: true }; },
  });
  assert.equal(stat.seen, 1);
  assert.equal(stat.described, 1);
  assert.match(rec[0].text, /画面：图片1/);
  assert.equal(rec[0].via, '收图自动识图');
  assert.equal(rec[0].label, 'private:1#' + rec[0].imgHash.slice(0, 8));

  const dup = await autoRememberImages({ ...base, seenBefore: () => true, record: () => ({ ok: true }) });
  assert.equal(dup.dupImage, 1, '同一张图不再调视觉、不再落记忆');
  assert.equal(dup.described, 0);

  assert.equal((await autoRememberImages({ ...base, desc: async () => '   ', record: () => ({ ok: true }) })).failed, 1, '空描述算失败');
  assert.equal((await autoRememberImages({ ...base, record: () => ({ ok: false }) })).failed, 1, '落盘失败算失败');
  assert.equal((await autoRememberImages({ ...base, desc: async () => { throw new Error('视觉挂了'); } })).failed, 1, '识图抛错吞掉');
  const phashBoom = await autoRememberImages({ ...base, phashOf: async () => { throw new Error('解码失败'); }, record: () => ({ ok: true }) });
  assert.equal(phashBoom.described, 1, '指纹算不出来退回只按字节去重');
  const seenBoom = await autoRememberImages({ ...base, seenBefore: () => { throw new Error('查询挂了'); }, record: () => ({ ok: true }) });
  assert.equal(seenBoom.described, 1, '去重查询失败照常识图');
  ok('auto-viewed-image-lib：只认 image/sticker、超限不内联、字节去重、单张失败不影响其余');
}

// ── 3. bridge-carryover：换会话前抄尾巴 ──────────────────────────
{
  const state = { recentMessages: [] };
  const saves = [];
  const logs = [];
  const fn = createCaptureCarryOverBeforeRetire({
    isMineMessage: (m) => m.isSelf === true,
    isSystemNotice: (t) => t.startsWith('⚠️'),
    normalizeForRepeat: (t) => t.replace(/\s+/g, ''),
    relativeAgeText: () => '3 分钟前',
    log: (m) => logs.push(m),
    getSocialV2State: () => state,
    saveSocialV2State: () => saves.push(1),
    CARRY_OVER_MAX_MSGS: 10,
    CARRY_OVER_MAX_CHARS: 200,
  });

  fn('home:1');
  assert.equal(saves.length, 0, '家不抄尾巴');

  fn('group:1');
  assert.equal(saves.length, 0, '没有消息不抄');

  state.recentMessages = [
    { text: '早', isSelf: true, time: 1 },
    { text: '⚠️ 额度用尽', isSelf: false, sender: '一尾', time: 2 },
    { text: '在吗', isSelf: false, sender: '阿宝', time: 3, byHuman: false },
    { text: '我说的那句', byHuman: true, sender: '老大', time: 4 },
    { text: '   ', isSelf: false, sender: '空', time: 5 },
    { text: '早', isSelf: true, time: 6 },
  ];
  fn('private:1');
  const co = state.carryOver;
  assert.equal(co.scope, 'private');
  assert.equal(co.count, 6);
  assert.match(co.text, /（3 分钟前）我方：早/);
  assert.match(co.text, /主人手动：我说的那句/);
  assert.match(co.text, /对方·阿宝/);
  assert.doesNotMatch(co.text, /额度用尽/, '系统播报不进尾巴');
  assert.equal((co.text.match(/我方：早/g) || []).length, 1, '我方逐字重复只留最后一次');
  assert.equal(saves.length, 1);
  assert.match(logs.at(-1), /已抄下轮换前的尾巴 private:1：6 条/);

  state.recentMessages = [{ text: 'x'.repeat(300), isSelf: false, sender: '话痨', time: 7 }];
  fn('group:2');
  assert.equal(state.carryOver.text.endsWith('x'.repeat(120)), true, '单条先截 120 字');
  assert.ok(state.carryOver.text.length <= 200, '总长不超上限');

  const boom = createCaptureCarryOverBeforeRetire({
    isMineMessage: () => false, isSystemNotice: () => false, normalizeForRepeat: (t) => t,
    relativeAgeText: () => '', log: (m) => logs.push(m),
    getSocialV2State: () => { throw new Error('状态坏了'); },
    saveSocialV2State: () => {}, CARRY_OVER_MAX_MSGS: 5, CARRY_OVER_MAX_CHARS: 100,
  });
  boom('group:3');
  assert.match(logs.at(-1), /抄轮换尾巴失败 group:3：状态坏了/, '出错只记日志不外抛');
  ok('bridge-carryover：家不抄、系统播报剔除、主人手动保留、我方复读只留一次、超长切尾部');
}

// ── 4. bridge-chain-advance：降级链推进 ─────────────────────────
{
  const chain = [{ provider: 'p0', model: 'm0' }, { provider: 'p1', model: 'm1' }];
  const mk = (o = {}) => {
    let epoch = 0;
    const rotated = [];
    const saves = [];
    const { advanceModelChain } = createChainAdvance({
      resolveModelChain: () => chain,
      currentContextTokens: () => o.ctx ?? 0,
      pickDowngradeTier: (c, cur, ctx, opts) => (o.pick ? o.pick(opts) : null),
      kindCeilingOf: () => (o.ceiling ?? 5),
      chainPolicy: () => ({ contextRotateRatio: o.ratio ?? 1.2, contextRotateMinTokens: o.minTokens ?? 50000 }),
      rotateForWindowShrink: (...a) => rotated.push(a),
      TAIL_REWIND_GAP_MS: 60000,
      STATE_DIR: path.join(tmp, 'chain-state'),
      getModelSelectionEpoch: () => epoch,
      setModelSelectionEpoch: (v) => { epoch = v; },
      saveModelChainState: () => saves.push(1),
      // 2026-12-20：REQUIRED_DEPS 新增 isGatewayChainTier（网关别名档不按单档拉黑），桩里给恒 false
      isGatewayChainTier: () => false,
    });
    return { advanceModelChain, rotated, saves, getEpoch: () => epoch };
  };

  assert.throws(() => createChainAdvance({}), /缺失：工厂化模块依赖必须全部注入/);

  fs.mkdirSync(path.join(tmp, 'chain-state'), { recursive: true });
  const plain = mk({ pick: () => ({ index: 1, win: 0, tier: 'p1/m1' }) });
  const r = plain.advanceModelChain('private:9', '额度用尽');
  assert.deepEqual(r, chain[1]);
  assert.equal(modelChainCursor.get('private:9'), 1);
  assert.equal(plain.saves.length, 1, '立刻落盘');
  assert.equal(plain.getEpoch(), 1, 'epoch++ 让下次唤醒重新选模型');

  const rot = mk({ ctx: 100000, pick: () => ({ index: 1, win: 20000, tier: 'p1/m1' }) });
  rot.advanceModelChain('private:8', '窗口不够');
  assert.equal(rot.rotated.length, 1, '压缩比过大直接换本子');
  assert.deepEqual(rot.rotated[0].slice(1), [100000, 20000, 'p1/m1']);

  // 链中间无档（家会话 ceiling=Infinity）：回绕扫全链，并打 60s 防乒乓
  tailRewindAt.delete('home:1');
  const home = mk({ ceiling: Infinity, pick: (opts) => (opts && opts.scanAll ? { index: 1, win: 0, tier: 'p1/m1' } : null) });
  assert.deepEqual(home.advanceModelChain('home:1', '中间全隔离'), chain[1]);
  assert.ok(tailRewindAt.get('home:1') > 0, '回绕时间已记');

  // 全链都无档 → 落盘链尾告警，5 分钟内不反复刷
  const dead = mk({ pick: () => null });
  assert.equal(dead.advanceModelChain('group:9', '全挂'), null);
  const tailFile = path.join(tmp, 'chain-state', 'model-chain-tail.json');
  const first = JSON.parse(fs.readFileSync(tailFile, 'utf8'));
  assert.equal(first.count, 1);
  assert.equal(first.tier, 'p0/m0');
  assert.equal(dead.advanceModelChain('group:9', '还是挂'), null);
  assert.equal(JSON.parse(fs.readFileSync(tailFile, 'utf8')).count, 1, '5 分钟节流');
  ok('bridge-chain-advance：降级落盘/epoch++、压缩比过大换本子、家会话回绕、全链无档落告警且节流');
}

// ── 5. bridge-drain-desktop-tier-events：桌面失败回传入账与上闸 ──
{
  const mk = (o = {}) => {
    const content = o.content ?? Buffer.from('');
    let offset = o.offset ?? 0;
    const applied = [];
    const seen = new Set();
    const logs = [];
    const fn = createDrainDesktopTierEvents({
      fs: {
        statSync: () => { if (o.statThrows) throw new Error('ENOENT'); return { size: content.length }; },
        openSync: () => 1,
        closeSync: () => {},
        readSync: (fd, buf, off, len, pos) => {
          if (o.readThrows) throw new Error('读坏了');
          const slice = content.subarray(pos, pos + len);
          slice.copy(buf, off);
          return slice.length;
        },
      },
      desktopEventSeen: seen,
      logThrottled: (...a) => logs.push(a),
      log: (...a) => logs.push(a),
      recordTierOutcome: (...a) => applied.push(a),
      DESKTOP_EVENTS_FILE: 'events.jsonl',
      setDesktopEventsOffset: (v) => { offset = v; },
      getDesktopEventsOffset: () => offset,
      DESKTOP_EVENT_KINDS: new Set(['fail']),
    });
    return { fn, applied, seen, logs, getOffset: () => offset };
  };

  const missing = mk({ statThrows: true });
  assert.equal(missing.fn(), 0);
  assert.equal(missing.getOffset(), -1, '文件不在就等下次');

  const lines = '{"tier":"a/b","kind":"fail","at":1,"ms":9}\n'
    + '{"tier":"c/d","kind":"other","at":2}\n'
    + 'not-json\n'
    + '{"tier":"a/b","kind":"fail","at":1,"ms":9}\n';
  const a = mk({ content: Buffer.from(lines) });
  assert.equal(a.fn(), 1, '重复事件只入账一次');
  assert.equal(a.applied.length, 1);
  assert.deepEqual(a.applied[0], ['a/b', 'fail', 9, 1]);
  assert.equal(a.getOffset(), Buffer.byteLength(lines, 'utf8'), '偏移走到末尾');
  assert.equal(a.fn(), 0, '没有新内容就返回 0');
  // 2026-12-22 改：假熔断那次改动后（<50ms 的 fail 单独提示、不进熔断闸），
  // 本例的 ms=9 会先打一条 nofail 提示，健康账那条不再是 logs[0]，按位置断言就必红。
  // 改成按内容断言两条都在——要验的是「两种提示都出」，不是「谁排第一」。
  assert.ok(a.logs.some((l) => /桌面侧回传 1 条失败事件已入健康账/.test(String(l[2]))), '健康账那条要在');
  assert.ok(a.logs.some((l) => /9ms（没到端点就返回），记健康账但不进熔断闸/.test(String(l[2]))), '<50ms 的 fail 要单独提示');

  const half = mk({ content: Buffer.from('{"tier":"a/') });
  assert.equal(half.fn(), 0, '半行先不处理');
  assert.equal(half.getOffset(), Buffer.byteLength('{"tier":"a/', 'utf8'), '半行位置也要记住');

  const broken = mk({ content: Buffer.from('{"tier":"a/b","kind":"fail"}\n'), readThrows: true });
  assert.equal(broken.fn(), 0);
  assert.match(String(broken.logs[0][0]), /桌面失败回传读取异常（不影响发送）：读坏了/);
  ok('bridge-drain-desktop-tier-events：文件缺失/半行/坏行/重复事件、偏移推进与读异常兜底');
}

// ── 6. bridge-fresh-angle：复读就换角度 ─────────────────────────
{
  const logs = [];
  const mk = (o = {}) => createFreshAngle({
    cfg: { socialV2: { topicFreshness: o.fc ?? {} } },
    nearDuplicateScore: o.near ?? (() => 0),
    sameBeatScene: o.sameBeat ?? (() => false),
    repeatedImageView: o.repeatedImage ?? (() => null),
    log: (m) => logs.push(m),
    pickLifeSeed: o.seed ?? (() => null),
    STATE_DIR: path.join(tmp, 'fresh'),
    loadLife: () => ({}),
    pickFreshAngle: o.pick ?? (() => null),
    path,
  });

  assert.throws(() => mk().build({}), /必须传 key/);
  assert.equal(mk({ fc: { enabled: false } }).build({ key: 'g:1', st: { recentSelfSent: [{ text: 'a' }, { text: 'a' }] } }), '', '开关关了一个字都不加');
  assert.equal(mk().build({ key: 'g:1', st: { recentSelfSent: [{ text: 'a' }] } }), '', '说话太少不判复读');
  assert.equal(mk().build({ key: 'g:1', st: { recentSelfSent: [{ text: 'a' }, { text: 'b' }] } }), '', '不复读不注入');

  const dupSt = { recentSelfSent: [{ text: 'a' }, { text: 'b' }], recentMessages: [{ text: '在吗', isSelf: false }] };
  const seedOut = mk({ near: () => 0.9, seed: () => ({ id: 'L1', text: '上次说到被子' }) }).build({ key: 'g:2', st: dupSt });
  assert.equal(seedOut, '上次说到被子\n\n');
  assert.match(logs.at(-1), /旧事素材=L1/);

  const imgOut = mk({ repeatedImage: () => ({ count: 3 }) }).build({ key: 'g:3', st: dupSt });
  assert.match(imgOut, /【这张图】同一张图你前面已经讲过 3 遍了/);
  assert.match(logs.at(-1), /同图已讲 3 遍/);

  const pickOut = mk({ sameBeat: () => true, pick: () => ({ text: '聊聊今天的云', angle: { id: 'weather', tag: '天气' } }) })
    .build({ key: 'g:4', st: dupSt });
  assert.equal(pickOut, '聊聊今天的云\n\n');
  assert.match(logs.at(-1), /换个角度=weather（天气）/);

  assert.equal(mk({ near: () => { throw new Error('算不了'); } }).build({ key: 'g:5', st: dupSt }), '', '内部异常吞掉不注入');
  ok('bridge-fresh-angle：只在真复读时出手、同图优先按图说、有旧事用旧事、异常不外抛');
}

// ── 7. bridge-image-agnes：生图并落盘 ───────────────────────────
{
  const gdir = path.join(tmp, 'gen');
  fs.mkdirSync(gdir, { recursive: true });
  const realFetch = globalThis.fetch;
  const mk = (o = {}) => {
    const store = new Map();
    const logs = [];
    const pruned = [];
    const saved = [];
    const fn = createGenerateImageViaAgnes({
      loadAgnesAccounts: () => [{ endpoint: 'https://api.example.com/v1', key: 'k1' }],
      log: (m) => logs.push(m),
      crypto,
      path,
      fs,
      STATE_DIR: gdir,
      pruneGeneratedImages: () => pruned.push(1),
      saveGeneratedIndex: () => saved.push(1),
      cfg: { socialV2: { media: { imageModel: o.model ?? 'agnes-image-2.5-flash' } } },
      GENERATED_IMAGE_MAX_BYTES: o.maxBytes ?? 20 * 1024 * 1024,
      generatedImageStore: store,
    });
    return { fn, logs, pruned, saved, store };
  };

  try {
    // 正常：url 下载落盘
    globalThis.fetch = async (url) => ({
      ok: true,
      json: async () => ({ data: [{ url: 'https://cdn.example.com/a.png' }] }),
      arrayBuffer: async () => Buffer.from('PNGBYTES'),
      status: 200,
    });
    const a = mk();
    const r = await a.fn({ key: 'g:1', prompt: '画只猫', size: '1024x1024', ratio: '1:1' });
    assert.match(r.imageId, /^img-/);
    assert.equal(fs.readFileSync(r.file, 'utf8'), 'PNGBYTES');
    assert.equal(a.store.size, 1);
    assert.equal(a.pruned.length, 1);
    assert.equal(a.saved.length, 1);
    assert.match(a.logs[0], /生图模型=agnes-image-2.5-flash size=1024x1024 ratio=1:1/);

    // 去框：prompt 里没写框就补，写了就不叠
    const bodies = [];
    globalThis.fetch = async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ data: [{ b64_json: Buffer.from('X').toString('base64') }] }), status: 200 };
    };
    await mk().fn({ key: 'g:2', prompt: '画只狗', size: '512x512' });
    assert.match(bodies[0].prompt, /no border, no frame, full-bleed composition/);
    await mk().fn({ key: 'g:3', prompt: '画只带边框的狗 border', size: '512x512' });
    assert.doesNotMatch(bodies[1].prompt, /full-bleed/, '明确写了框就尊重原文');
    assert.equal(bodies[1].ratio, undefined, '非 1K~4K 不传 ratio');

    // 参考图走 data-URI
    await mk().fn({ key: 'g:4', prompt: '照这个画', size: '2K', ratio: '3:4', refImage: { buffer: Buffer.from('IMG'), mimeType: 'image/webp' } });
    assert.deepEqual(bodies[2].extra_body.image, ['data:image/webp;base64,' + Buffer.from('IMG').toString('base64')]);
    assert.equal(bodies[2].ratio, '3:4', '2K 才带 ratio');

    // HTTP 失败 / 格式异常 / 下载失败 / 超大 / 既无 url 也无 b64
    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) });
    await assert.rejects(mk().fn({ key: 'g:5', prompt: 'p', size: '512x512' }), /画图 API 返回 HTTP 500：boom/);

    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
    await assert.rejects(mk().fn({ key: 'g:6', prompt: 'p', size: '512x512' }), /返回格式异常/);

    globalThis.fetch = async (url) => (String(url).includes('/images/generations')
      ? { ok: true, status: 200, json: async () => ({ data: [{ url: 'https://cdn/x.png' }] }) }
      : { ok: false, status: 403 });
    await assert.rejects(mk().fn({ key: 'g:7', prompt: 'p', size: '512x512' }), /生成图下载失败（HTTP 403）/);

    globalThis.fetch = async (url) => (String(url).includes('/images/generations')
      ? { ok: true, status: 200, json: async () => ({ data: [{ url: 'https://cdn/x.png' }] }) }
      : { ok: true, arrayBuffer: async () => Buffer.alloc(64) });
    await assert.rejects(mk({ maxBytes: 10 }).fn({ key: 'g:8', prompt: 'p', size: '512x512' }), /超过 20MB/);

    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: [{}] }) });
    await assert.rejects(mk().fn({ key: 'g:9', prompt: 'p', size: '512x512' }), /未返回图片内容/);
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('bridge-image-agnes：模型走配置、自动去框、参考图 data-URI、五类失败各自报错');
}

// ── 8. bridge-image-text：图片转文字 ────────────────────────────
{
  const mk = (o = {}) => {
    const logs = [];
    const { convertImagesToText } = createImageText({
      modelSeesImages: () => o.sees ?? false,
      shouldDescribeImages: () => o.describe ?? false,
      canReceiveImages: () => o.canReceive ?? false,
      describeImageViaWorker: o.worker ?? (async () => '画面：一只猫'),
      describeImageViaAgnes: o.agnes ?? (async () => 'Agnes 也看见一只猫'),
      buildPixelGridText: o.grid ?? (async () => '像素网格'),
      cfg: { socialV2: { media: { rememberViewedImages: false, sendImages: o.sendImages ?? true } } },
      PIXEL_GRID: { enabled: o.gridOn ?? true },
      IMAGE_DESCRIBE: { enabled: o.describeOn ?? true, strategy: 'auto', preferDescribeOverGrid: o.preferDescribe ?? true, describeEvenWhenDirect: o.evenDirect ?? false },
    });
    return { convertImagesToText, logs };
  };
  assert.throws(() => createImageText({}), /缺失：工厂化模块依赖必须全部注入/);

  const parts = [{ type: 'image', name: 'a.png', data: 'AAA' }, { type: 'text', text: '你好' }];
  const passthrough = mk({ sees: true });
  assert.deepEqual(await passthrough.convertImagesToText(parts, { provider: 'p', model: 'm' }), parts, '看得见图且不转述 → 原样给');

  const direct = mk({ sees: true, evenDirect: true, canReceive: true });
  const dOut = await direct.convertImagesToText([{ type: 'image', name: 'b.png', data: 'BBB' }, { type: 'image', name: 'face-1', data: 'F' }], { provider: 'p', model: 'm' });
  assert.equal(dOut.length, 3, '预描述 + 原图并存，表情不转述');
  assert.match(dOut[0].text, /由专职视觉档转述/);
  assert.equal(dOut[1].name, 'b.png');
  assert.equal(dOut[2].name, 'face-1');

  const desc = mk({ describe: true });
  const descOut = await desc.convertImagesToText([{ type: 'image', name: 'c.png', data: 'CCC' }], { provider: 'blind', model: 'x' });
  assert.equal(descOut.length, 1);
  assert.match(descOut[0].text, /\[c\.png 的画面内容，由专职视觉档转述\]\n画面：一只猫/);

  const fallback = mk({ describe: true, worker: async () => { throw new Error('worker 401'); } });
  const fbOut = await fallback.convertImagesToText([{ type: 'image', name: 'd.png', data: 'D' }], { provider: 'blind', model: 'x' });
  assert.match(fbOut[0].text, /由识图模型转述\]\nAgnes 也看见一只猫/);

  const gridOnly = mk({ describe: true, worker: async () => { throw new Error('w'); }, agnes: async () => { throw new Error('a'); }, canReceive: false });
  const gOut = await gridOnly.convertImagesToText([{ type: 'image', name: 'e.png', data: 'E' }], { provider: 'blind', model: 'x' });
  assert.equal(gOut[0].text, '像素网格', '转述全挂退网格');

  const keep = mk({ describe: true, worker: async () => { throw new Error('w'); }, agnes: async () => { throw new Error('a'); }, grid: async () => '', canReceive: true });
  const kOut = await keep.convertImagesToText([{ type: 'image', name: 'f.png', data: 'F' }], { provider: 'p', model: 'm' });
  assert.equal(kOut[0].name, 'f.png', '收得下原图就塞原图');

  const placeholder = mk({ describe: true, worker: async () => { throw new Error('w'); }, agnes: async () => { throw new Error('a'); }, grid: async () => '', canReceive: false });
  const pOut = await placeholder.convertImagesToText([{ type: 'image', name: 'g.png', data: 'G' }], { provider: 'blind', model: 'x' });
  assert.match(pOut[0].text, /本轮模型读不到它的内容/);
  ok('bridge-image-text：直读档预描述并存、worker→Agnes→网格→原图/占位五级回退、表情不转述');
}

// ── 9. bridge-maintain-pool-ledger：额度台账对账 ─────────────────
{
  const mk = (o = {}) => {
    const logs = [];
    const writes = [];
    const spends = [];
    const tops = [];
    const fn = createMaintainPoolLedger({
      parseExpireAt: (v) => (v ? Date.parse(v) : 0),
      applyLedgerSpend: (pool, amount) => { spends.push(amount); return o.gone ?? []; },
      applyLedgerTopUp: (pool, amount) => { tops.push(amount); return o.topUpOk !== false; },
      fs: { statSync: () => ({ mtimeMs: 1 }) },
      log: (m) => logs.push(m),
      liveCreditOf: (p) => (o.live ? o.live[p] ?? null : null),
      POOL_LEDGER_FILE: path.join(tmp, 'pool-ledger.json'),
      setPoolLedgerCache: () => {},
      atomicWriteJson: (file, data) => { if (o.writeThrows) throw new Error('盘满了'); writes.push(data); },
    });
    return { fn, logs, writes, spends, tops };
  };

  assert.equal(mk().fn(null), null, '没有台账原样返回');
  const weird = { pools: 'x' };
  assert.equal(mk().fn(weird), weird, 'pools 不是对象也原样返回');

  const now = Date.parse('2026-12-18T12:00:00Z');
  const ledger = { pools: {
    a: { batches: [{ amount: 10, expiresAt: '2026-12-01T00:00:00Z' }, { amount: 0, expiresAt: '2027-01-01T00:00:00Z' }, { amount: 5, expiresAt: '2027-01-01T00:00:00Z' }] },
    b: { batches: [], _lastSeenBalance: 30 },
    c: { batches: [], _lastSeenBalance: 10 },
  } };
  const a = mk({ live: { b: { balance: 20 }, c: { balance: 15 } }, gone: ['2026-12-31'] });
  a.fn(ledger, now, '定时');
  assert.equal(ledger.pools.a.batches.length, 1, '过期批次与销完批次都清掉');
  assert.equal(ledger.pools.b.balance, 20);
  assert.equal(ledger.pools.b._lastSeenBalance, 20);
  assert.deepEqual(a.spends, [10], '余额下降记消费');
  assert.deepEqual(a.tops, [5], '余额明显上升自动登记批次');
  assert.equal(a.writes.length, 1);
  assert.match(ledger.updatedAt, /^2026-12-18 \d{2}:\d{2}$/, 'sv-SE 时间戳');
  assert.match(a.logs[0], /台账自动对账（定时）/);

  const probeLedger = { pools: { d: { batches: [{ amount: 1, expiresAt: '2027-01-01T00:00:00Z' }] } } };
  const p = mk({ live: { d: { balance: 42, batches: [{ amount: 42, expiresAt: '2026-12-18T23:59:00Z' }] } } });
  p.fn(probeLedger, now, '签到');
  assert.equal(probeLedger.pools.d.batches.length, 1);
  assert.equal(probeLedger.pools.d.batches[0].amount, 42, '探针分组批次整组覆盖');
  assert.equal(probeLedger.pools.d.batches[0].auto, true);
  assert.match(p.logs[0], /分组批次同步 1 笔（最近 2026-12-18 到期剩 42）/);
  assert.equal(p.spends.length, 0, '探针带批次时不再按余额差扣减');

  const same = { pools: { e: { batches: [] } } };
  assert.equal(mk().fn(same, now), same, '没有变化直接返回，不写盘');

  const boom = mk({ live: { f: { balance: 1 } }, writeThrows: true });
  const bLedger = { pools: { f: { batches: [] } } };
  boom.fn(bLedger, now);
  assert.match(boom.logs[0], /台账自动对账写盘失败（本轮沿用内存）：盘满了/);
  ok('bridge-maintain-pool-ledger：过期/销完批次清理、探针批次整组覆盖、消费与充值分道、写盘失败不外抛');
}

// ── 10. bridge-meme-persist：收藏表情落盘 ───────────────────────
{
  const memeRoot = path.join(tmp, 'memes');
  fs.mkdirSync(path.join(memeRoot, 'collected', 'memes'), { recursive: true });
  const stateFile = path.join(tmp, 'meme-collect.json');
  const mk = (o = {}) => {
    const logs = [];
    const acts = [];
    const indexed = [];
    const touched = [];
    const rebuilt = [];
    const fn = createPersistMemeBuffer({
      memeExtForMime: () => '.png',
      mimeFromBuffer: () => 'image/png',
      log: (m) => logs.push(m),
      readJsonSafe: () => o.state ?? { day: new Date().toISOString().slice(0, 10), count: 0 },
      MEME_ROOT: memeRoot,
      ROOT: tmp,
      appendActivity: (m) => acts.push(m),
      memeCollectCfg: () => ({ maxBytes: o.maxBytes ?? 1024, maxPerDay: o.maxPerDay ?? 30 }),
      loadMemeIndex: () => ({ memes: o.memes ?? [] }),
      memePublicView: (e) => ({ ...e }),
      sanitizeMemeSlug: (s, len, d) => String(s || d).slice(0, len),
      getMemeRootReal: () => (o.rootMissing ? null : fs.realpathSync.native(o.rootReal ?? memeRoot)),
      appendMemeToIndex: (entry, note) => { indexed.push([entry, note]); return o.indexOk !== false; },
      touchCollectedManifest: (cat, note) => touched.push([cat, note]),
      scheduleMemeIndexRebuild: () => rebuilt.push(1),
      cfg: {},
      MEME_COLLECT_STATE_FILE: stateFile,
      COLLECTED_MEME_PACK: 'collected',
    });
    return { fn, logs, acts, indexed, touched, rebuilt };
  };

  await assert.rejects(mk().fn('g:1', { buffer: Buffer.alloc(0) }), /图片内容为空/);
  await assert.rejects(mk({ maxBytes: 4 }).fn('g:1', { buffer: Buffer.alloc(10) }), /超过 0MB 上限/);
  await assert.rejects(mk({ rootMissing: true }).fn('g:1', { buffer: Buffer.from('img') }), /表情目录不可用/);

  const buf = Buffer.from('meme-bytes-1');
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const a = mk({ memes: [{ sha256: sha, category: 'cat', label: '猫猫' }] });
  const dup = await a.fn('g:1', { buffer: buf });
  assert.equal(dup.duplicated, true);
  assert.match(dup.message, /这张库里已经有了（cat\/猫猫）/);

  const b = mk();
  const r = await b.fn('g:2', { buffer: buf, mimeType: 'image/png', category: 'Cat Pics', label: '哈哈', note: '  收来的  ', source: '群友', sourceUrl: 'https://x/y.png' });
  assert.equal(r.duplicated, false);
  assert.ok(fs.existsSync(r.meme.file), '文件真的落盘');
  assert.equal(r.meme.category, 'cat_pics', '分类 slug 小写并压掉空格');
  assert.equal(r.meme.rel.startsWith('memes/collected/memes/'), true);
  assert.equal(r.meme.bytes, buf.length);
  assert.match(r.message, /收好了：cat_pics\/哈哈/);
  assert.equal(b.indexed[0][1], '收来的', '备注去空格并截 80');
  assert.equal(b.touched.length, 1);
  assert.equal(b.rebuilt.length, 1);
  assert.match(b.logs.at(-1), /收藏表情 cat_pics\/哈哈（0KB，来源 群友）/);
  assert.match(b.acts[0], /\[meme\] 收藏表情：cat_pics\/哈哈/);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).count, 1, '计数 +1 落盘');

  const idxDown = mk({ indexOk: false });
  const r2 = await idxDown.fn('g:3', { buffer: Buffer.from('other'), label: 'x' });
  assert.match(r2.message, /但表情索引正在重建/);

  const today = new Date().toISOString().slice(0, 10);
  await assert.rejects(mk({ state: { day: today, count: 2 }, maxPerDay: 2 }).fn('g:4', { buffer: Buffer.from('q') }), /今天已经收了 2 张，到上限 2 张了/);
  const skip = await mk({ state: { day: today, count: 2 }, maxPerDay: 2 }).fn('g:5', { buffer: Buffer.from('self-made'), skipDailyQuota: true });
  assert.equal(skip.duplicated, false, '自己造的表情不占收藏配额');

  const outside = path.join(tmp, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  await assert.rejects(mk({ rootReal: outside }).fn('g:6', { buffer: Buffer.from('escape') }), /已拒绝写入/);
  ok('bridge-meme-persist：空/超限/目录不可用拒绝、sha256 去重、落盘二次校验、配额与跳过配额、索引降级提示');
}

console.log(`\n${n} 条全绿`);