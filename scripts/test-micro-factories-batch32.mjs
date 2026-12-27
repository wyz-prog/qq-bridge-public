// batch32：10 个取数/发送/探测类模块（文件发送、睡前日记、OneBot 取图、媒体打包、视觉转述、视觉会话、唤醒调度、回合模型、灵犀探活、Qoder 探活）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import pathMod from 'node:path';

import { S } from '../src/bridge-state.js';
import { createSendFileV2 } from '../src/bridge-file-send.js';
import { createStartDiaryNightWake } from '../src/bridge-diary-wake.js';
import { createFetchOneBotImage } from '../src/bridge-onebot-image.js';
import { createFetchMediaData } from '../src/bridge-media-fetch.js';
import { createDescribeImageViaWorker } from '../src/bridge-vision-describe.js';
import { createEnsureVisionWorkerSession } from '../src/bridge-vision-worker.js';
import { createScheduleWakeV2 } from '../src/bridge-wake-schedule.js';
import { createEnsureTurnModel } from '../src/bridge-ensure-turn-model.js';
import { createProbeLingxiWithCookie } from '../src/bridge-lingxi-probe.js';
import { createProbeQoderOnce } from '../src/bridge-qoder-probe.js';

let n = 0;
const ok = (label) => { n += 1; console.log(`  ✓ ${label}`); };
const tick = () => new Promise((r) => setImmediate(r));
const newChain = () => {
  let chain = Promise.resolve();
  return { getSendChain: () => chain, setSendChain: (p) => { chain = p; } };
};

// 1) send-file-v2
{
  const realFetch = globalThis.fetch;
  const mk = (o = {}) => {
    const { getSendChain, setSendChain } = newChain();
    const calls = [];
    const fn = createSendFileV2({
      path: pathMod,
      sanitizeSendFileName: (name, fallback) => (name ? `safe-${name}` : fallback),
      guardEgress: (dir, ctx) => { calls.push({ dir, ctx }); return o.egress ?? { ok: true }; },
      formatBytes: (b) => `${b}B`,
      fileCfg: () => ({ maxBytes: 1024 }),
      assertOutboundAuditOk: (k, tag) => { calls.push({ audit: k, tag }); if (o.auditThrows) throw new Error('审计不过'); },
      inspectSendFile: () => (o.info ?? { ok: true, name: '报告.pdf', size: 12, warnings: ['含个人信息'] }),
      captureSendGuard: () => () => { if (o.guardThrows) throw new Error('风控'); },
      assertGroupSpeakable: async (kind, id) => { calls.push({ speak: `${kind}:${id}` }); if (o.speakThrows) throw new Error('本群禁言'); },
      cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000/', accessToken: 'tk' } },
      getSendChain,
      setSendChain,
      STATE_DIR: 'D:/state',
    });
    return { fn, calls };
  };
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { file_id: 'f1' } }) });
  try {
    await assert.rejects(() => mk({ auditThrows: true }).fn('group:1', 'D:/a.pdf'), /审计不过/);
    await assert.rejects(() => mk({ info: { ok: false, error: '太大' } }).fn('group:1', 'D:/a.pdf'), /文件不可发送：太大/);
    await assert.rejects(() => mk({ egress: { ok: false, reason: '文件名带路径' } }).fn('group:1', 'D:/a.pdf'), /出口检查拦截：文件名带路径/);
    const a = mk();
    const r = await a.fn('group:1', 'D:/报告.pdf', { name: '报告' });
    assert.deepEqual(r, { fileId: 'f1', mode: 'group-file', name: 'safe-报告', bytes: 12, detail: 'safe-报告（12B）', warnings: ['含个人信息'] });
    assert.deepEqual(a.calls[0], { audit: 'group:1', tag: '[文件:报告.pdf]' });
    assert.equal(a.calls[1].ctx.action, 'upload');
    assert.equal(a.calls[1].ctx.attachments[0].name, 'safe-报告');
    // 私聊走 upload_private_file
    let seen = null;
    globalThis.fetch = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { data: { file_id: 'f2' } } }) }; };
    const p = await mk().fn('private:5', 'D:/x.pdf', { audit: false });
    assert.match(seen.url, /upload_private_file$/);
    assert.equal(JSON.parse(seen.init.body).user_id, 5);
    assert.equal(p.mode, 'private-message');
    assert.equal(p.fileId, 'f2', '包裹一层 data 也认');
    assert.equal(p.name, '报告.pdf', '没给名字用检测出来的');
    // guard=true 会过风控闸
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: {} }) });
    await assert.rejects(() => mk({ guardThrows: true }).fn('group:1', 'D:/a.pdf', { guard: true }), /风控/);
    await assert.rejects(() => mk({ speakThrows: true }).fn('group:1', 'D:/a.pdf'), /本群禁言/);
    // 网关失败 + 426 提示
    globalThis.fetch = async () => ({ ok: false, status: 426, json: async () => ({ status: 'failed' }) });
    await assert.rejects(() => mk().fn('group:1', 'D:/a.pdf'), /HTTP 426：snowluma\.httpUrl 可能指向了 WebSocket 端口/);
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: 'failed', message: '没权限' }) });
    await assert.rejects(() => mk().fn('group:1', 'D:/a.pdf'), /网关 upload_group_file 失败: 没权限/);
    globalThis.fetch = async () => { throw new Error('连接断了'); };
    await assert.rejects(() => mk().fn('group:1', 'D:/a.pdf'), /连接断了/);
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('send-file-v2：审计/体积/出口三道闸、私聊上传私发、426 给排错提示、file_id 两种包法都认');
}

// 2) diary-night-wake
{
  const realSetInterval = globalThis.setInterval;
  const RealDate = Date;
  let captured = null;
  globalThis.setInterval = (fn) => { captured = fn; return { unref() {} }; };
  try {
    const at = (h, m) => {
      const fixed = new RealDate(2025, 5, 1, h, m, 0).getTime();
      class FakeDate extends RealDate {
        constructor(...args) { super(...(args.length ? args : [fixed])); }
        static now() { return fixed; }
      }
      globalThis.Date = FakeDate;
      return fixed;
    };
    const mk = (o = {}) => {
      const logs = [];
      const delivered = [];
      const audits = [];
      const fn = createStartDiaryNightWake({
        diaryTodaySH: (t) => (t ? '2025-06-01' : o.day ?? '2025-06-01'),
        log: (m) => logs.push(m),
        readChatDay: () => o.rows ?? [
          { key: 'private:888', who: 'self' },
          { key: 'group:1' }, { key: 'group:1' }, { key: 'group:1' },
        ],
        readSceneDay: () => { if (o.sceneThrows) throw new Error('读不到'); return [1, 2, 3]; },
        isSessionAllowedInCurrentMode: (k) => { if (o.notAllowed?.includes(k)) throw new Error('不在模式内'); return k !== 'group:2'; },
        deliverPrompt: (k, p, opt) => {
          delivered.push({ k, opt });
          if (o.deliverThrows) return Promise.reject(new Error('投递炸了'));
          return Promise.resolve(o.deliverResult ?? { ok: true });
        },
        buildDiaryNightPrompt: (k, day) => `PROMPT:${k}:${day}`,
        scheduleDiaryAudit: (x) => audits.push(x),
        cfg: o.cfg ?? { ownerQQ: '888', socialV2: { diaryNight: { enabled: true, at: '23:15', minMessages: 2, minMessagesOwner: 1 } } },
        dshReady: o.ready !== false,
        socialV2: o.socialV2 ?? { paused: false, conversations: new Map([
          ['private:888', { lastIncomingAt: 1 }],
          ['group:1', { lastActionAt: 1 }],
          ['group:2', { lastActionAt: 1 }],
          ['bad', { lastActionAt: 1 }],
          ['group:3', {}],
          ['group:4', { lastActionAt: 1 }],
        ]) },
        currentMode: o.mode ?? 'reserved2',
      });
      return { fn, logs, delivered, audits };
    };
    // 关闭 / 时间不在窗口内
    at(23, 16);
    mk({ cfg: { socialV2: { diaryNight: { enabled: false } } } }).fn();
    const inst0 = captured; inst0();
    assert.equal(mk().delivered.length, 0, '默认时间 23:15 之外不叫');
    at(10, 0);
    const outside = mk();
    outside.fn();
    captured();
    assert.equal(outside.delivered.length, 0);
    // 正常：挑老大私聊，投递成功后排审计
    at(23, 20);
    const a = mk();
    a.fn();
    assert.match(a.logs[0], /\[diary-night\] 睡前本人写日记已挂上：每天 23:15（QQ 私聊\/群聊，30 分钟自愈窗口）/);
    captured();
    await tick();
    assert.equal(a.delivered.length, 1);
    assert.equal(a.delivered[0].k, 'private:888', '优先老大私聊');
    assert.deepEqual(a.delivered[0].opt, { silent: true });
    assert.equal(a.audits.length, 1);
    assert.deepEqual(a.audits[0].pick, 'private:888');
    assert.equal(a.audits[0].beforeLen, 3);
    assert.equal(a.logs.some((m) => /叫 private:888 写今天的日记/.test(m)), true);
    // 同一分钟再 tick 不重复
    assert.equal(a.delivered.length, 1);
    // 桥接没准备好：打一次提示，5 分钟内不再刷
    const notReady = mk({ ready: false });
    notReady.fn();
    captured();
    captured();
    assert.equal(notReady.delivered.length, 0);
    assert.equal(notReady.logs.filter((m) => /到点了但桥接\/仿真没在跑/.test(m)).length, 1, '5 分钟内只提示一次');
    // 暂停 / 模式不对 都不叫
    mk({ socialV2: { paused: true, conversations: new Map() } }).fn();
    captured();
    mk({ mode: 'normal' }).fn();
    captured();
    // 今天没有够分量的窗口
    const quiet = mk({ rows: [], socialV2: { paused: false, conversations: new Map([['group:1', { lastActionAt: 1 }]]) } });
    quiet.fn();
    captured();
    assert.match(quiet.logs.at(-1), /今天没有够分量的 QQ 窗口（安静跳过 1 个），今晚不叫/);
    // 投递失败只留日志；读场景抛错按 0
    const failed = mk({ deliverResult: { ok: false, error: '会话忙' }, rows: [{ key: 'group:1' }, { key: 'group:1' }], socialV2: { paused: false, conversations: new Map([['group:1', { lastActionAt: 1 }]]) }, sceneThrows: true });
    failed.fn();
    captured();
    await tick();
    assert.equal(failed.audits.length, 0, '没投递成功不排审计');
    assert.match(failed.logs.at(-1), /睡前写日记：未投递（会话忙）/);
    // 投递抛错
    const boom = mk({ deliverThrows: true, rows: [{ key: 'group:1' }, { key: 'group:1' }], socialV2: { paused: false, conversations: new Map([['group:1', { lastActionAt: 1 }]]) } });
    boom.fn();
    captured();
    await tick();
    assert.match(boom.logs.at(-1), /睡前写日记投递失败：投递炸了/);
    // 今天的窗口都在别的日子/不在模式内 → 也算安静跳过
    const other = mk({ rows: [], socialV2: { paused: false, conversations: new Map([['group:9', { lastActionAt: 1 }]]) } });
    other.fn();
    captured();
    assert.match(other.logs.at(-1), /今晚不叫/);
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.Date = RealDate;
  }
  ok('diary-night-wake：30 分钟窗口内补叫、不重复、优先老大私聊、没准备好只在 5 分钟内提示一次');
}

// 3) onebot-image
{
  const mk = (o = {}) => {
    const logs = [];
    const fn = createFetchOneBotImage({
      emojiIdFromFileName: (f) => (String(f || '').includes('e123') ? '123' : ''),
      emojiCdnCandidates: (id) => (id ? [`https://cdn.em/${id}.gif`, `https://cdn.em/${id}.png`] : []),
      safeFetchBuffer: async (url) => {
        if (o.urlFails?.includes(url) || o.urlFailAll) throw new Error('取不到');
        return { buffer: Buffer.from(`img:${url}`) };
      },
      mimeFromUrl: (url) => (url.endsWith('.png') ? 'image/png' : 'image/gif'),
      isProbablySafeImageFileRef: (f) => !String(f).includes('..'),
      base64FromMaybe: (v) => (typeof v === 'string' && /^[A-Za-z0-9+/=]+$/.test(v) ? v : ''),
      log: (m) => logs.push(m),
      fs: {
        existsSync: () => o.localExists !== false,
        statSync: () => ({ size: o.localSize ?? 10 }),
        readFileSync: () => Buffer.from('local-bytes'),
      },
      acceptImageBuffer: (buf, what) => {
        if (o.rejectAll) return null;
        if (o.rejectWhat && what.includes(o.rejectWhat)) return null;
        return { buffer: buf, ...(o.acceptMime ? { mimeType: 'image/webp' } : {}) };
      },
      isSafeLocalMediaPath: () => o.localSafe !== false,
      isSafeSelfMediaPath: () => o.localSafeSelf !== false,
      MAX_MEDIA_BYTES: o.maxBytes ?? 1024,
      bot: { getImage: async () => { if (o.getImageThrows) throw new Error('网关炸了'); return o.getImage ?? {}; } },
    });
    return { fn, logs };
  };
  // 表情包：URL 优先
  const sticker = await mk().fn({ kind: 'sticker', url: 'https://a/x.gif', emojiId: '9' });
  assert.equal(sticker.buffer.toString(), 'img:https://a/x.gif');
  assert.equal(sticker.mimeType, 'image/gif');
  // 没有 url 时用 CDN 候选，accept 给了 mimeType 就用它
  const cdn = await mk({ acceptMime: true }).fn({ kind: 'sticker', file: 'e123.gif' });
  assert.equal(cdn.buffer.toString(), 'img:https://cdn.em/123.gif');
  assert.equal(cdn.mimeType, 'image/webp');
  // 表情包 URL 全挂 → 回落 get_image 的 base64
  const b64 = Buffer.from('hello').toString('base64');
  const viaBase64 = await mk({ urlFailAll: true, getImage: { data: b64 } }).fn({ kind: 'sticker', emojiId: '9', file: 'abc' });
  assert.equal(viaBase64.buffer.toString(), 'hello');
  // base64 超限 → 打日志跳过，再试 obj.url
  const over = await mk({ maxBytes: 2, getImage: { data: b64, url: 'https://a/y.png' } }).fn({ kind: 'image', file: 'abc.png' });
  assert.equal(over.buffer.toString(), 'img:https://a/y.png');
  const overNoUrl = mk({ maxBytes: 2, getImage: { data: b64 } });
  assert.equal(await overNoUrl.fn({ kind: 'image', file: 'abc.png' }), null);
  assert.match(overNoUrl.logs[0], /get_image 返回的图片 base64 超限，已跳过（\d+KB）/);
  // 普通图片：get_image 先，URL 后
  const plain = await mk({ getImage: { base64: Buffer.from('hi').toString('base64') } }).fn({ kind: 'image', file: 'a.png', url: 'https://a/z.png' });
  assert.equal(plain.buffer.toString(), 'hi');
  // get_image 不给东西 → 走 URL
  const plainUrl = await mk().fn({ kind: 'image', url: 'https://a/w.png' });
  assert.equal(plainUrl.buffer.toString(), 'img:https://a/w.png');
  // 不安全的 file 不给网关
  assert.equal(await mk({ urlFailAll: true }).fn({ kind: 'image', file: '../etc/passwd' }), null);
  // 非 image/sticker 类型也不给网关
  assert.deepEqual(await mk({ urlFailAll: true }).fn({ kind: 'video', file: 'a.mp4' }), { error: 'QQ 只给了 file 引用，没有可直下的 URL' });
  // 本地缓存文件：超限打日志，不超限读盘
  const localOver = mk({ urlFailAll: true, getImage: { file: 'D:/c/a.png' }, localSize: 4096 });
  assert.equal(await localOver.fn({ kind: 'image', file: 'a.png' }), null);
  assert.match(localOver.logs.find((m) => /本地图片文件超限/.test(m)), /本地图片文件超限，已跳过（4KB）/);
  const localOk = await mk({ urlFailAll: true, getImage: { file: 'D:/c/a.png' } }).fn({ kind: 'image', file: 'a.png' });
  assert.equal(localOk.buffer.toString(), 'local-bytes');
  // 不安全的本地路径不读
  assert.equal(await mk({ urlFailAll: true, getImage: { file: 'D:/c/a.png' }, localSafe: false }).fn({ kind: 'image', file: 'a.png' }), null);
  // 自己发过的本地图：先 stat 挡超限，不把整张大图读进内存
  const selfOver = mk({ urlFailAll: true, localSize: 4096, maxBytes: 1024 });
  assert.equal(await selfOver.fn({ kind: 'image', localPath: 'D:/c/self.png' }), null);
  assert.match(selfOver.logs.find((m) => /本地图片文件超限/.test(m)), /本地图片文件超限，已跳过（4KB）/);
  const selfOk = await mk({ urlFailAll: true }).fn({ kind: 'image', localPath: 'D:/c/self.png' });
  assert.equal(selfOk.buffer.toString(), 'local-bytes');
  // 全失败：按失败次数打一行日志（最多列 3 条）
  const allFail = mk({ urlFailAll: true, getImageThrows: true });
  assert.equal(await allFail.fn({ kind: 'image', url: 'https://a/1.png', emojiId: '3' }), null);
  assert.match(allFail.logs[0], /\[media\] (图片|表情)获取失败（\d+ 次尝试）：/);
  // 图片 URL 拿到的不是图片 → 记失败继续
  const notImg = mk({ rejectWhat: 'URL' });
  assert.equal(await notImg.fn({ kind: 'image', url: 'https://a/n.png' }), null);
  assert.match(notImg.logs[0], /不是有效图片/);
  ok('onebot-image：表情包先走 CDN、base64 超限跳过、本地安全路径才读、失败汇总一行');
}

// 4) media-fetch
{
  const mk = (o = {}) => {
    const fn = createFetchMediaData({
      fetchFaceMedia: async () => o.face ?? { buffer: Buffer.from('face'), mimeType: 'image/gif', text: '[表情:狗头]' },
      toModelMedia: async (buf, mime, label, opts) => {
        assert.equal(opts.video, false, '取数口不做视频转述');
        if (o.prepFail) return { ok: false, error: '转述失败' };
        return { ok: true, buffer: o.prepBuffer ?? Buffer.from('x'), mimeType: 'image/png', note: o.note, localPath: o.localPath };
      },
      fetchOneBotImage: async () => o.img ?? { buffer: Buffer.from('img'), mimeType: 'image/jpeg' },
      MAX_MEDIA_COUNT: o.maxCount ?? 3,
      MAX_MEDIA_BYTES: o.maxBytes ?? 1024,
    });
    return fn;
  };
  assert.deepEqual(await mk()(null), []);
  const a = await mk({ maxCount: 5 })([
    { kind: 'face', faceId: 7 },
    { kind: 'image', file: 'a.png', url: 'https://x', summary: '图' },
    { kind: 'sticker', emojiId: '5', subType: '1' },
    null,
  ]);
  assert.equal(a[0].kind, 'face');
  assert.equal(a[0].faceId, '7');
  assert.equal(a[0].data, Buffer.from('x').toString('base64'));
  assert.equal(a[0].text, '[表情:狗头]');
  assert.equal(a[1].kind, 'image');
  assert.equal(a[1].file, 'a.png');
  assert.equal(a[1].url, 'https://x');
  assert.equal(a[1].summary, '图');
  assert.equal(a[2].kind, 'sticker');
  assert.equal(a[2].emojiId, '5');
  assert.equal(a[2].subType, '1');
  assert.equal(a.length, 3, 'null 媒体直接跳过，但序号照走');
  // 超过单条上限 → 只留一句说明
  const capped = await mk({ maxCount: 1 })([{ kind: 'face' }, { kind: 'sticker' }, { kind: 'image' }]);
  assert.equal(capped[1].text, '（超过单条上限 1，已跳过）');
  assert.equal(capped[1].kind, 'sticker');
  assert.equal(capped[1].data, undefined);
  // 总字节超限：脸和图片都只给路径提示
  const big = await mk({ maxBytes: 0, localPath: 'D:/tmp/a.png', note: '已压到 512' })([{ kind: 'face', faceId: 1 }, { kind: 'image' }]);
  assert.match(big[0].text, /表情总大小超限，未内联；已落盘，可用本地路径单独查看/);
  assert.equal(big[0].localPath, 'D:/tmp/a.png');
  assert.match(big[1].text, /图片总大小超限，未内联；已落盘/);
  // 转述失败 / 取图失败 / 没 buffer
  const fails = await mk({ prepFail: true })([{ kind: 'face', faceId: 1 }, { kind: 'image' }]);
  assert.equal(fails[0].text, '（获取失败：转述失败）');
  assert.equal(fails[1].text, '（图片获取失败：转述失败）');
  const noImg = await mk()([{ kind: 'image' }]);
  assert.equal(noImg.length, 1);
  const noBuf = createFetchMediaData({
    fetchFaceMedia: async () => ({ text: '[表情#9]' }),
    toModelMedia: async () => { throw new Error('不该走到这'); },
    fetchOneBotImage: async () => null,
    MAX_MEDIA_COUNT: 5,
    MAX_MEDIA_BYTES: 1024,
  });
  const nb = await noBuf([{ kind: 'face', faceId: 9 }, { kind: 'sticker' }]);
  assert.equal(nb[0].text, '[表情#9]');
  assert.equal(nb[1].text, '（表情获取失败）');
  // note 会拼进 text
  const noted = await mk({ note: '3 帧动图', prepBuffer: Buffer.from('y') })([{ kind: 'face', faceId: 1 }]);
  assert.match(noted[0].text, /（3 帧动图）/);
  // 视频字节不计入图片内联预算：大视频在前，后续小图片仍正常内联
  const vidThenImg = await mk({
    img: { buffer: Buffer.alloc(2048, 1), mimeType: 'video/mp4' },
    prepBuffer: Buffer.from('tiny'),
    maxBytes: 1024,
  })([{ kind: 'video' }, { kind: 'image' }]);
  assert.equal(vidThenImg[0].kind, 'video');
  assert.equal(vidThenImg[1].kind, 'image');
  assert.equal(vidThenImg[1].text, '');
  assert.equal(vidThenImg[1].data, Buffer.from('tiny').toString('base64'));
  ok('media-fetch：只内联预算内的、超限给本地路径、null 只跳项不跳号、取数口不转视频');
}

// 5) vision-describe
{
  const mk = (o = {}) => {
    const logs = [];
    const cache = new Map(o.cache ?? []);
    const sessions = [];
    let queue = Promise.resolve();
    let tierOk = [];
    let tierFail = [];
    let sessionCleared = 0;
    let unlinked = 0;
    const fn = createDescribeImageViaWorker({
      crypto: { createHash: () => ({ update: () => ({ digest: () => 'hash-1' }) }) },
      log: (m) => logs.push(m),
      VISION_DESCRIBE_PROMPT: '描述这张图',
      visionSleep: async (ms) => sessions.push({ slept: ms }),
      fs: { unlinkSync: () => { unlinked += 1; } },
      visionRetryable: () => o.retryable !== false,
      ensureVisionWorkerSession: async () => { if (o.ensureThrows) throw new Error('建不了会话'); return 'vs-1'; },
      visionRetryDelay: () => 250,
      waitLearnerTurn: async () => { if (o.waitThrows) throw new Error('视觉转述返回空文本'); return o.text ?? '一只猫'; },
      visionDescribeCache: cache,
      VISION_DESCRIBE_TTL_MS: 60000,
      VISION_TURN_TOTAL_MS: 60000,
      api: { sessions: { prompt: async () => { if (o.reject) return { result: { ok: false, error: { code: 'E', message: '没额度' } } }; return { result: { ok: true } }; } } },
      setVisionWorkerSessionId: () => { sessionCleared += 1; },
      getVisionWorkerQueue: () => queue,
      setVisionWorkerQueue: (p) => { queue = p; },
      readJsonSafe: () => ({ tier: o.tier ?? 'hy3' }),
      VISION_SESSION_FILE: 'D:/state/vision-session.json',
      visionTierOk: (t) => tierOk.push(t),
      visionTierFail: (t, a, m) => tierFail.push({ t, a, m }),
    });
    return { fn, logs, cache, tierOk: () => tierOk, tierFail: () => tierFail, cleared: () => sessionCleared, unlinked: () => unlinked, sessions };
  };
  const b64 = Buffer.from('abc').toString('base64');
  await assert.rejects(() => mk().fn({ dataBase64: '' }), /图片字节为空/);
  // 缓存命中
  const hit = mk({ cache: [['hash-1', { text: '缓存里的猫', at: Date.now() }]] });
  assert.equal(await hit.fn({ dataBase64: b64 }), '缓存里的猫');
  assert.match(hit.logs[0], /转述命中缓存/);
  // 正常一次过
  const a = mk();
  assert.equal(await a.fn({ dataBase64: b64, mimeType: 'image/png', label: '图1' }), '一只猫');
  assert.equal(a.cache.get('hash-1').text, '一只猫');
  assert.deepEqual(a.tierOk(), ['hy3'], '成功的档记 ok');
  assert.match(a.logs.at(-1), /转述 图1 完成/);
  // 首次失败 → 退避重试成功
  let calls = 0;
  const retry = mk();
  const fnRetry = createDescribeImageViaWorker({
    crypto: { createHash: () => ({ update: () => ({ digest: () => 'h2' }) }) },
    log: (m) => retry.logs.push(m),
    VISION_DESCRIBE_PROMPT: 'p',
    visionSleep: async () => {},
    fs: { unlinkSync: () => {} },
    visionRetryable: () => true,
    ensureVisionWorkerSession: async () => 'vs-1',
    visionRetryDelay: () => 300,
    waitLearnerTurn: async () => { calls += 1; if (calls === 1) throw new Error('超时'); return '第二次好了'; },
    visionDescribeCache: new Map(),
    VISION_DESCRIBE_TTL_MS: 1,
    VISION_TURN_TOTAL_MS: 60000,
    api: { sessions: { prompt: async () => ({ result: { ok: true } }) } },
    setVisionWorkerSessionId: () => {},
    getVisionWorkerQueue: () => Promise.resolve(),
    setVisionWorkerQueue: () => {},
    readJsonSafe: () => ({ tier: 't1' }),
    VISION_SESSION_FILE: 'f',
    visionTierOk: () => a.tierOk().push('x'),
    visionTierFail: (t) => a.tierFail().push({ t }),
  });
  assert.equal(await fnRetry({ dataBase64: b64 }), '第二次好了');
  assert.match(retry.logs.find((m) => /退避重试（1\/1）/.test(m)), /300ms 后退避重试（1\/1）/);
  assert.equal(a.tierFail().length, 1, '首次失败要回写档级冷却');
  // 被拒 + 不可重试 → 直接抛，且档级冷却照记
  const reject = mk({ reject: true, retryable: false });
  await assert.rejects(() => reject.fn({ dataBase64: b64 }), /视觉转述被拒：E 没额度/);
  assert.equal(reject.tierFail().length, 1);
  // 会话类错误：清会话、删文件、不回写档冷却；不可重试就抛
  const sessionErr = mk({ waitThrows: true, retryable: false });
  // waitThrows 报的是空文本，不是会话错误；换个真会话错误
  const realSessionErr = createDescribeImageViaWorker({
    crypto: { createHash: () => ({ update: () => ({ digest: () => 'h3' }) }) },
    log: (m) => sessionErr.logs.push(m),
    VISION_DESCRIBE_PROMPT: 'p',
    visionSleep: async () => {},
    fs: { unlinkSync: () => sessionErr.logs.push('unlink') },
    visionRetryable: () => false,
    ensureVisionWorkerSession: async () => 'vs-1',
    visionRetryDelay: () => 1,
    waitLearnerTurn: async () => { throw new Error('Connection error'); },
    visionDescribeCache: new Map(),
    VISION_DESCRIBE_TTL_MS: 1,
    VISION_TURN_TOTAL_MS: 60000,
    api: { sessions: { prompt: async () => ({ result: { ok: true } }) } },
    setVisionWorkerSessionId: (v) => sessionErr.logs.push(`clear:${v}`),
    getVisionWorkerQueue: () => Promise.resolve(),
    setVisionWorkerQueue: () => {},
    readJsonSafe: () => ({ tier: 't9' }),
    VISION_SESSION_FILE: 'f',
    visionTierOk: () => {},
    visionTierFail: () => sessionErr.logs.push('tierFail'),
  });
  await assert.rejects(() => realSessionErr({ dataBase64: b64 }), /Connection error/);
  assert.equal(sessionErr.logs.includes('clear:null'), true);
  assert.equal(sessionErr.logs.includes('unlink'), true);
  assert.equal(sessionErr.logs.includes('tierFail'), false, '会话类错误不算档的错');
  assert.match(sessionErr.logs.find((m) => /视觉会话已失效/.test(m)), /下一轮重建：/);
  // 空文本 → 错误信息
  await assert.rejects(() => mk({ text: '   ', retryable: false }).fn({ dataBase64: b64 }), /视觉转述返回空文本/);
  // 缓存上限 200：满了挤掉最老的
  const cache = new Map();
  for (let i = 0; i < 200; i += 1) cache.set(`k${i}`, { text: 't', at: 0 });
  const capped = mk({ cache });
  await capped.fn({ dataBase64: b64 });
  assert.equal(capped.cache.size, 200, '超过 200 条先删最老的一条');
  assert.equal(capped.cache.has('k0'), false);
  // 超时卡死：首次失效会话并清本地状态；5 分钟内同类超时不重复失效，重试一次后抛出
  const logsT = [];
  let clearedT = 0;
  let unlinkedT = 0;
  let timeouts = 0;
  const timeoutFn = createDescribeImageViaWorker({
    crypto: { createHash: () => ({ update: () => ({ digest: () => 'h-t' }) }) },
    log: (m) => logsT.push(m),
    VISION_DESCRIBE_PROMPT: 'p',
    visionSleep: async () => {},
    fs: { unlinkSync: () => { unlinkedT += 1; } },
    visionRetryable: () => true,
    ensureVisionWorkerSession: async () => 'vs-1',
    visionRetryDelay: () => 1,
    waitLearnerTurn: async () => { timeouts += 1; throw new Error('等待学习会话 turn 超时(87~88s)'); },
    visionDescribeCache: new Map(),
    VISION_DESCRIBE_TTL_MS: 1,
    VISION_TURN_TOTAL_MS: 60000,
    api: { sessions: { prompt: async () => ({ result: { ok: true } }) } },
    setVisionWorkerSessionId: () => { clearedT += 1; },
    getVisionWorkerQueue: () => Promise.resolve(),
    setVisionWorkerQueue: () => {},
    readJsonSafe: () => ({ tier: 't-t' }),
    VISION_SESSION_FILE: 'f',
    visionTierOk: () => {},
    visionTierFail: () => {},
  });
  await assert.rejects(() => timeoutFn({ dataBase64: b64 }), /等待学习会话 turn 超时/);
  assert.equal(timeouts, 2, '首次失败退避重试一次，第二次仍超时');
  assert.equal(clearedT, 1, '只在首次超时清一次本地会话，5 分钟内不重复失效');
  assert.equal(unlinkedT, 1);
  assert.match(logsT.find((m) => /视觉会话卡死/.test(m)), /下一轮重建：/);
  ok('vision-describe：缓存命中/200 条上限、失败退避重试、会话类错误清会话不回写档、被拒直接抛');
}

// 6) vision-worker
{
  const mk = (o = {}) => {
    const logs = [];
    const followed = [];
    let sessionId = o.sessionId ?? null;
    const writes = [];
    const selects = [];
    const fn = createEnsureVisionWorkerSession({
      log: (m) => logs.push(m),
      path: pathMod,
      fs: { mkdirSync: () => {} },
      unwrap: (v) => v,
      visionTierKey: (t) => `${t.provider}/${t.model}`,
      VISION_ROLE_RESET: '你是视觉助手',
      resolvePresetName: () => (o.noPreset ? null : 'vision-preset'),
      waitLearnerTurn: async () => { if (o.resetThrows) throw new Error('注入被限流'); return 'ok'; },
      cfg: { slang: { learnerPreset: 'p' } },
      learnerSessions: { add: (v) => followed.push(`add:${v}`) },
      api: {
        events: { follow: (v) => followed.push(`follow:${v}`) },
        workspace: { create: async () => ({ workspace: { workspaceId: 'ws-1' } }) },
        sessions: {
          create: async () => ({ sessionId: 'new-sid' }),
          selectModel: async (args) => {
            selects.push(args);
            if (o.selectFailsFor?.includes(`${args.provider}/${args.model}`)) return { result: { ok: false } };
            if (o.selectThrowsFor?.includes(`${args.provider}/${args.model}`)) throw new Error('选档炸了');
            return { result: { ok: true } };
          },
          prompt: async () => ({ result: { ok: true } }),
        },
      },
      VISION_CHAIN: o.chain ?? [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }],
      readJsonSafe: () => o.saved ?? null,
      VISION_SESSION_FILE: 'D:/state/vision-session.json',
      visionTierCooling: (t) => (o.cooling ?? []).includes(t),
      STATE_DIR: 'D:/state',
      visionTierFail: (t, a, m) => logs.push(`fail:${t}:${m}`),
      atomicWriteJson: (p, v) => writes.push(v),
      visionTierOk: (t) => logs.push(`ok:${t}`),
      getVisionWorkerSessionId: () => sessionId,
      setVisionWorkerSessionId: (v) => { sessionId = v; },
    });
    return { fn, logs, writes, selects, followed, sid: () => sessionId };
  };
  await assert.rejects(() => mk({ noPreset: true }).fn(), /缺少已验证的安全 preset/);
  // 已有会话：直接复用并 follow
  const reuse = mk({ sessionId: 'live-1' });
  assert.equal(await reuse.fn(), 'live-1');
  assert.deepEqual(reuse.followed, ['add:live-1', 'follow:live-1']);
  // 存档可用：复用
  const savedOk = mk({ saved: { sessionId: 'saved-1', preset: 'vision-preset', personaReset: true, tier: 'a/1' } });
  assert.equal(await savedOk.fn(), 'saved-1');
  assert.deepEqual(savedOk.followed, ['add:saved-1', 'follow:saved-1']);
  // 存档的档在冷却 → 重建并说明原因
  const cooling = mk({ saved: { sessionId: 'saved-2', preset: 'vision-preset', personaReset: true, tier: 'a/1' }, cooling: ['a/1'] });
  assert.equal(await cooling.fn(), 'new-sid');
  assert.match(cooling.logs[0], /旧视觉会话重建（档 a\/1 限流冷却中）：/);
  // 没有 personaReset 标记 → 重建
  const noReset = mk({ saved: { sessionId: 'saved-3', preset: 'vision-preset', personaReset: false } });
  await noReset.fn();
  assert.match(noReset.logs[0], /无 personaReset 标记（人格劫持）/);
  // 新建：冷却档排到最后、选不上的继续试
  const created = mk({ cooling: ['a/1'], selectFailsFor: ['b/2'] });
  assert.equal(await created.fn(), 'new-sid');
  assert.match(created.logs.find((m) => /选模型跳过冷却档/.test(m)), /a\/1/);
  assert.deepEqual(created.selects.map((s) => `${s.provider}/${s.model}`), ['b/2', 'a/1'], '冷却档排后面');
  assert.equal(created.selects[1].reasoningEffort, undefined);
  assert.equal(created.writes.at(-1).personaReset, true, '角色重置成功才写标记');
  assert.equal(created.writes.at(-1).tier, 'a/1');
  assert.match(created.logs.at(-1), /视觉转述会话已创建：new-sid → a\/1/);
  // 全部选不上 → 回落 Agnes
  const none = mk({ selectFailsFor: ['a/1', 'b/2'] });
  await none.fn();
  assert.equal(none.writes.at(-1).tier, '');
  assert.match(none.logs.at(-1), /未选上视觉档（将回落 Agnes）/);
  // 选档抛错 → 记冷却继续
  const throwSel = mk({ selectThrowsFor: ['a/1'] });
  await throwSel.fn();
  assert.equal(throwSel.writes.at(-1).tier, 'b/2');
  assert.match(throwSel.logs.find((m) => /fail:a\/1/.test(m)), /选档炸了/);
  // 角色重置失败 → 不写 personaReset
  const resetFail = mk({ resetThrows: true });
  await resetFail.fn();
  assert.equal(resetFail.writes.at(-1).personaReset, false);
  assert.match(resetFail.logs.find((m) => /角色重置注入失败/.test(m)), /本次会话不标记 personaReset/);
  ok('vision-worker：已有/存档复用、冷却档排后、全败回落 Agnes、重置失败不写标记');
}

// 7) wake-schedule
{
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const timers = [];
  let cleared = 0;
  globalThis.setTimeout = (fn, ms) => { const h = { fn, ms, unref() {} }; timers.push(h); return h; };
  globalThis.clearTimeout = () => { cleared += 1; };
  try {
    const mk = (o = {}) => {
      const logs = [];
      const wakes = [];
      const noted = [];
      const cancelled = [];
      const st = o.st ?? {};
      const fn = createScheduleWakeV2({
        prewarmService: () => { if (o.prewarmThrows) throw new Error('预热炸了'); logs.push('prewarm'); },
        ttsConfig: () => ({ engine: 'gptsovits' }),
        log: (m) => logs.push(m),
        isPrivateKey: (k) => String(k).startsWith('private:'),
        isSessionAllowedInCurrentMode: (k) => !o.notAllowed?.includes(k),
        // 2026-12-19：scheduleWakeV2 新增「一个身体」在场闸，不注入就会去读真实
        // state/self/presence.json，本机她正在别处时这个用例会莫名其妙不升级。显式钉成不在场。
        selfPresenceElsewhere: () => (o.presenceElsewhere ?? null),
        // 同上：不注入就会去读真实 state/self/single-body.json（本机是 enabled:true、主键是老大私聊），
        // 群会话在 L75 就直接被「只有一个她」拦掉，后面合并窗口升级根本轮不到。默认关，要测就 o.singleBody:true。
        singleBodyConfig: () => ({ enabled: o.singleBody === true, primaryKey: o.primaryKey ?? 'private:1' }),
        getSocialV2State: () => st,
        wakePriorityV2: (r) => ({ 概率: 1, 印象: 2, memeDone: 3 }[r] ?? 0),
        privateWakeDebounceEnabled: () => o.debounce !== false,
        sendWakePromptV2: async (k, why) => { wakes.push({ k, why }); if (o.sendThrows) throw new Error('发送炸了'); },
        privateBatchWindowMs: () => o.privateWindow ?? 10000,
        isConversationBusyV2: () => o.busy === true,
        notePendingWakeV2: (k, s, r, seq) => noted.push({ k, r, seq }),
        cancelReplyCheckV2: (k) => cancelled.push(k),
        getCfg: () => o.cfg ?? { socialV2: { enabled: true, voice: { tts: { engine: 'gptsovits' } } } },
        getSocialV2: () => ({ paused: o.paused === true }),
      });
      return { fn, logs, wakes, noted, cancelled, st };
    };
    assert.equal(mk({ cfg: { socialV2: { enabled: false } } }).fn('group:1', '概率'), undefined);
    // gptsovits 会预热（失败也吞）
    const warm = mk();
    warm.fn('group:1', '概率');
    assert.equal(warm.logs[0], 'prewarm');
    assert.doesNotThrow(() => mk({ prewarmThrows: true }).fn('group:1', '概率'));
    // 暂停 / 不在模式内
    assert.equal(mk({ paused: true }).fn('group:1', '概率'), undefined);
    const notAllowed = mk({ notAllowed: ['group:1'] });
    notAllowed.fn('group:1', '概率');
    assert.match(notAllowed.logs.at(-1), /跳过计划唤醒 group:1（概率）：会话已不在当前模式允许范围内/);
    // force：先拆旧窗口
    cleared = 0;
    const forced = mk({ st: { pendingWakeTimer: 'old' } });
    forced.fn('group:1', '概率', { force: true });
    assert.equal(cleared, 1);
    assert.equal(forced.st.pendingWakeTimer !== 'old', true);
    assert.equal(forced.st.pendingWakeReason, '概率');
    // 合并窗口内升级原因（概率 → memeDone）
    const upgrade = mk({ st: { pendingWakeTimer: 'live', pendingWakeReason: '概率' } });
    upgrade.fn('group:1', 'memeDone');
    assert.equal(upgrade.st.pendingWakeReason, 'memeDone');
    assert.match(upgrade.logs.at(-1), /合并窗口内升级唤醒原因 group:1: 概率 -> memeDone/);
    // 优先级不升就不改
    const noUp = mk({ st: { pendingWakeTimer: 'live', pendingWakeReason: 'memeDone' } });
    noUp.fn('group:1', '概率');
    assert.equal(noUp.st.pendingWakeReason, 'memeDone');
    // 私聊防抖：重置计时器
    cleared = 0;
    const debounce = mk({ st: { pendingWakeTimer: 'live', pendingWakeReason: '概率' } });
    debounce.fn('private:5', '概率');
    assert.equal(cleared, 1, '又来了消息就重置窗口');
    assert.equal(timers.at(-1).ms, 10000);
    debounce.st.pendingWakeTimer.fn();
    await tick();
    assert.deepEqual(debounce.wakes, [{ k: 'private:5', why: '概率' }]);
    // 关了防抖就不重置
    const noDebounce = mk({ st: { pendingWakeTimer: 'live', pendingWakeReason: '概率' }, debounce: false });
    noDebounce.fn('private:5', '概率');
    assert.equal(noDebounce.st.pendingWakeTimer, 'live');
    // 忙 → 记账待唤醒
    const busy = mk({ busy: true, st: { lastUnreadSeq: 9 } });
    busy.fn('group:1', '概率');
    assert.deepEqual(busy.noted[0], { k: 'group:1', r: '概率', seq: 9 });
    // 正常排队：取消回复检查、清睡眠定时器、按群窗口 8 秒
    const normal = mk({ st: { sleepTimer: 's' }, cfg: { socialV2: { enabled: true, wake: { batchWindowMs: 6000 }, voice: { tts: {} } } } });
    normal.fn('group:1', '概率');
    assert.deepEqual(normal.cancelled, ['group:1']);
    assert.equal(normal.st.sleepTimer, null);
    assert.equal(timers.at(-1).ms, 6000, '用全局攒批窗口');
    assert.match(normal.logs.at(-1), /计划唤醒 group:1（概率），6s 后发送/);
    // deferMs 优先
    const defer = mk();
    defer.fn('group:1', '概率', { deferMs: 1500 });
    assert.equal(timers.at(-1).ms, 1500);
    // 没有全局窗口就退回会话里的，再退回 8000，且不少于 1 秒
    const fromSt = mk({ st: { wakeConfig: { batchWindowMs: 3000 } }, cfg: { socialV2: { enabled: true, voice: { tts: {} } } } });
    fromSt.fn('group:1', '概率');
    assert.equal(timers.at(-1).ms, 3000);
    const fallback = mk({ cfg: { socialV2: { enabled: true, wake: { batchWindowMs: 0 }, voice: { tts: {} } } } });
    fallback.fn('group:1', '概率');
    assert.equal(timers.at(-1).ms, 8000);
    // 私聊用专用窗口
    const priv = mk();
    priv.fn('private:5', '概率');
    assert.equal(timers.at(-1).ms, 10000);
    // 到点真投递，失败要留日志
    timers.at(-1).fn();
    await tick();
    assert.deepEqual(priv.wakes, [{ k: 'private:5', why: '概率' }]);
    const failSend = mk({ sendThrows: true });
    failSend.fn('group:1', '概率');
    timers.at(-1).fn();
    await tick();
    assert.match(failSend.logs.at(-1), /\[reserved2\] 计划唤醒异常 group:1:/);
    // ── 回退实现：不注入 singleBodyConfig / selfPresenceElsewhere 时自己读 state 目录 ──
    const logsSb = [];
    const notedSb = [];
    const cancelledSb = [];
    const mkFallback = (o = {}) => createScheduleWakeV2({
      prewarmService: () => {},
      ttsConfig: () => ({}),
      log: (m) => logsSb.push(m),
      isPrivateKey: (k) => String(k).startsWith('private:'),
      isSessionAllowedInCurrentMode: () => true,
      selfPresenceElsewhere: o.presenceThrows ? () => { throw new Error('presence 炸了'); } : undefined,
      getSocialV2State: () => ({}),
      wakePriorityV2: () => 1,
      privateWakeDebounceEnabled: () => true,
      sendWakePromptV2: async () => {},
      privateBatchWindowMs: () => 10000,
      isConversationBusyV2: () => false,
      notePendingWakeV2: (k, s, r, seq) => notedSb.push({ k, r, seq }),
      cancelReplyCheckV2: (k) => cancelledSb.push(k),
      getCfg: () => ({ ownerQQ: '1', socialV2: { enabled: true } }),
      getSocialV2: () => ({ paused: false }),
    });
    const realStateDir = S.STATE_DIR;
    const tmpA = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'wake-sb-'));
    const tmpB = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'wake-pres-'));
    try {
      // 单人闸：single-body.json 启用、主键是老大私聊，别的会话只记一笔不另起她
      fs.mkdirSync(pathMod.join(tmpA, 'self'), { recursive: true });
      fs.writeFileSync(pathMod.join(tmpA, 'self', 'single-body.json'), JSON.stringify({ enabled: true, primaryKey: 'private:1' }), 'utf8');
      S.STATE_DIR = tmpA;
      mkFallback()('group:7', '概率');
      assert.deepEqual(notedSb[0], { k: 'group:7', r: '概率', seq: 0 });
      assert.equal(cancelledSb.length, 0, '被单人闸拦下，不走真实唤醒');
      assert.match(logsSb.find((m) => /只有一个她/.test(m)), /现在在 private:1/);

      // single-body.json 读不到 → 安全默认关闭，继续往下排队
      S.STATE_DIR = pathMod.join(os.tmpdir(), `wake-nonexistent-${Date.now()}`);
      mkFallback()('group:8', '概率');
      assert.equal(cancelledSb.includes('group:8'), true, '兜底关闭后照常排队');

      // 在场闸：presence.json 显示她在 group:9，本次不叫醒 group:1，先记着
      fs.mkdirSync(pathMod.join(tmpB, 'self'), { recursive: true });
      fs.writeFileSync(pathMod.join(tmpB, 'self', 'presence.json'), JSON.stringify({ holder: 'group:9', hb: Date.now(), ttlMs: 90000, since: Date.now() }), 'utf8');
      S.STATE_DIR = tmpB;
      mkFallback()('group:1', '概率');
      assert.deepEqual(notedSb[1], { k: 'group:1', r: '概率', seq: 0 });
      assert.match(logsSb.find((m) => /她正在 group:9/.test(m)), /还剩/);

      // 在场探测抛错 → 兜底当作没人在，继续排队
      mkFallback({ presenceThrows: true })('group:2', '概率');
      assert.equal(cancelledSb.includes('group:2'), true);
    } finally {
      S.STATE_DIR = realStateDir;
    }
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
  ok('wake-schedule：暂停/模式/忙三态早退、合并窗口升优先级、私聊防抖重置、攒批窗口四级回退');
}

// 8) ensure-turn-model
{
  const mk = (o = {}) => {
    const logs = [];
    const onVision = new Map(o.onVision ?? []);
    const cache = new Map();
    const readCache = new Map([['sid-1', 1]]);
    const applied = new Set(o.applied ?? []);
    const baselines = [];
    const selects = [];
    const fn = createEnsureTurnModel({
      sessionOnVisionModel: onVision,
      sessionModelCache: cache,
      writeAppliedBaseline: (...a) => baselines.push(a),
      sessionModelReadCache: readCache,
      log: (m) => logs.push(m),
      unwrap: (v) => v,
      modelAppliedSessions: applied,
      resolveSessionModel: () => o.back ?? { provider: 'zhipu', model: 'glm', effort: 'high' },
      SEND_IMAGES: o.sendImages !== false,
      VISION_MODEL_FALLBACK: o.visionFallback === true,
      api: { sessions: { selectModel: async (args) => {
        selects.push(args);
        if (o.selectThrows && !(o.throwOnlyWhenEffort && !args.reasoningEffort)) throw new Error(o.selectThrows);
        return { selected: { provider: args.provider, model: args.model } };
      } } },
      VISION_MODEL: { provider: 'hy3', model: 'v1' },
      cfg: { dsh: { reasoningEffort: 'medium' } },
      REASONING_EFFORT_DEFAULT: 'low',
    });
    return { fn, logs, onVision, cache, readCache, applied, baselines, selects };
  };
  assert.equal(await mk().fn('sid-1', 'group:1', true), false, '不发图直接 false');
  assert.equal(await mk({ sendImages: true }).fn('sid-1', 'group:1', true), false, '视觉回落关掉也不切');
  // 无图 + 不在视觉档 → false
  assert.equal(await mk({ sendImages: true, visionFallback: true }).fn('sid-1', 'group:1', false), false);
  // 无图 + 在视觉档 → 切回常规
  const back = mk({ sendImages: true, visionFallback: true, onVision: [['sid-1', true]] });
  assert.equal(await back.fn('sid-1', 'group:1', false), false);
  assert.deepEqual(back.selects[0], { sessionId: 'sid-1', provider: 'zhipu', model: 'glm', reasoningEffort: 'high' });
  assert.equal(back.onVision.get('sid-1'), false);
  assert.equal(back.readCache.has('sid-1'), false, '切回要清读缓存');
  assert.equal(back.applied.has('sid-1'), false);
  assert.deepEqual(back.baselines[0], ['sid-1', 'group:1', 'zhipu', 'glm', 'high']);
  assert.match(back.logs[0], /图片轮结束，会话模型切回 zhipu\/glm（group:1）/);
  // inherit 就不切
  const inherit = mk({ sendImages: true, visionFallback: true, onVision: [['sid-1', true]], back: { inherit: true } });
  assert.equal(await inherit.fn('sid-1', 'group:1', false), false);
  assert.equal(inherit.selects.length, 0);
  // 切回失败只留日志
  const backFail = mk({ sendImages: true, visionFallback: true, onVision: [['sid-1', true]], selectThrows: '模型没了' });
  assert.equal(await backFail.fn('sid-1', 'group:1', false), false);
  assert.match(backFail.logs[0], /切回常规模型失败 sid-1（group:1）: 模型没了/);
  // 有图 + 已在视觉档 → true
  assert.equal(await mk({ sendImages: true, visionFallback: true, onVision: [['sid-1', true]] }).fn('sid-1', 'group:1', true), true);
  // 本来就是视觉模型 → 只打标记
  const already = mk({ sendImages: true, visionFallback: true, back: { provider: 'hy3', model: 'v1' } });
  assert.equal(await already.fn('sid-1', 'group:1', true), true);
  assert.equal(already.selects.length, 0);
  assert.equal(already.onVision.get('sid-1'), true);
  // 正常切：带 reasoningEffort，成功后写缓存与基线
  const cut = mk({ sendImages: true, visionFallback: true });
  assert.equal(await cut.fn('sid-1', 'group:1', true), true);
  assert.deepEqual(cut.selects[0], { sessionId: 'sid-1', provider: 'hy3', model: 'v1', reasoningEffort: 'medium' });
  assert.equal(cut.cache.get('sid-1').actualModel, 'v1');
  assert.equal(cut.onVision.get('sid-1'), true);
  assert.match(cut.logs[0], /这一轮有图，会话模型临时切到 hy3\/v1（group:1）/);
  // 不认 reasoning effort → 去掉再试一次
  const noEffort = mk({ sendImages: true, visionFallback: true, selectThrows: 'model does not support reasoning effort', throwOnlyWhenEffort: true });
  assert.equal(await noEffort.fn('sid-1', 'group:1', true), true);
  assert.equal(noEffort.selects.length, 2);
  assert.equal(noEffort.selects[1].reasoningEffort, undefined, '第二次不带 effort');
  // 其它错误 → 只发文字
  const other = mk({ sendImages: true, visionFallback: true, selectThrows: '额度没了' });
  assert.equal(await other.fn('sid-1', 'group:1', true), false);
  assert.match(other.logs[0], /切到视觉模型失败（group:1）: 额度没了；这一轮只发文字标签，不发图/);
  ok('ensure-turn-model：无图切回常规（inherit 跳过）、有图才切视觉、effort 不认就降级重试');
}

// 9) lingxi-probe
{
  const realFetch = globalThis.fetch;
  const mk = (o = {}) => createProbeLingxiWithCookie({
    lingxiBasicHeaders: () => ({ cookie: 'c' }),
    isTierQuotaExhausted: (t) => /额度用尽/.test(t),
    isTierThrottled: (t) => /限流/.test(t),
    LINGXI_BASE: 'https://lingxi.test',
    lingxiDeviceId: () => 'dev-1',
    lingxiRegion: () => 'cn',
  });
  const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const withFetch = async (handler, fn) => { globalThis.fetch = handler; try { return await fn(); } finally { globalThis.fetch = realFetch; } };
  // 建会话 401 → hard
  const r401 = await withFetch(async () => resp(401, 'no'), () => mk()('c', 'm'));
  assert.equal(r401.kind, 'hard');
  assert.match(r401.detail, /灵犀登录态失效 http=401/);
  // 建会话 500 → fail
  const r500 = await withFetch(async () => resp(500, 'boom'), () => mk()('c', 'm'));
  assert.equal(r500.kind, 'fail');
  assert.match(r500.detail, /建会话 http=500 boom/);
  // 没有 session_id
  const noSess = await withFetch(async () => resp(200, { data: {} }), () => mk()('c', 'm'));
  assert.equal(noSess.detail, '灵犀未返回 session_id');
  // 领 run 被额度拦
  let step = 0;
  const quota = await withFetch(async () => { step += 1; return step === 1 ? resp(200, { data: { session_id: 's1' } }) : resp(429, '额度用尽'); }, () => mk()('c', 'm'));
  assert.equal(quota.kind, 'quota');
  // 没有 run_id
  step = 0;
  const noRun = await withFetch(async () => { step += 1; return step === 1 ? resp(200, { data: { session_id: 's1' } }) : resp(200, { data: {} }); }, () => mk()('c', 'm'));
  assert.equal(noRun.detail, '灵犀未返回 run_id');
  // 成功 + 读到余额
  step = 0;
  const good = await withFetch(async (url) => {
    step += 1;
    if (url.endsWith('/cowork/sessions')) return resp(200, { data: { session_id: 's1' } });
    if (url.endsWith('/credits/runs')) return resp(200, { data: { run_id: 'r1' } });
    if (url.endsWith('/chat/completions')) return resp(200, { ok: true });
    if (url.endsWith('/credits/balance')) return resp(200, { data: { total_balance: 900, bonus_credits: [{ expire_time: '2026-01-05T00:00:00Z' }, { expire_time: '2025-12-30T00:00:00Z' }] } });
    return resp(404, 'x');
  }, () => mk()('c', 'm'));
  assert.equal(good.kind, 'ok');
  assert.equal(good.balance, 900);
  assert.equal(good.balanceUnit, '积分');
  assert.equal(good.balanceExpireAt, '2025-12-30T00:00:00Z', '取最早到期');
  assert.match(good.detail, /积分余额 900（12-30 到期）/);
  // 余额接口炸 → 只说可用
  step = 0;
  const noBal = await withFetch(async (url) => {
    if (url.endsWith('/cowork/sessions')) return resp(200, { data: { session_id: 's1' } });
    if (url.endsWith('/credits/runs')) return resp(200, { data: { run_id: 'r1' } });
    if (url.endsWith('/chat/completions')) return resp(200, { ok: true });
    throw new Error('余额挂了');
  }, () => mk()('c', 'm'));
  assert.equal(noBal.detail, '可用（灵犀 1 token）');
  assert.equal(noBal.balance, undefined);
  // 对话 401 → hard；额度/限流/其它
  const chatCase = (status, body) => async (url) => {
    if (url.endsWith('/cowork/sessions')) return resp(200, { data: { session_id: 's1' } });
    if (url.endsWith('/credits/runs')) return resp(200, { data: { run_id: 'r1' } });
    return resp(status, body);
  };
  assert.equal((await withFetch(chatCase(403, 'x'), () => mk()('c', 'm'))).kind, 'hard');
  assert.equal((await withFetch(chatCase(400, '额度用尽'), () => mk()('c', 'm'))).kind, 'quota');
  assert.equal((await withFetch(chatCase(400, '限流中'), () => mk()('c', 'm'))).kind, 'throttle');
  const other = await withFetch(chatCase(400, '别的原因'), () => mk()('c', 'm'));
  assert.equal(other.kind, 'fail');
  assert.match(other.detail, /灵犀对话 http=400/);
  // 网络异常
  const netErr = await withFetch(async () => { throw new Error('DNS 挂了'); }, () => mk()('c', 'm'));
  assert.equal(netErr.kind, 'fail');
  assert.equal(netErr.detail, 'DNS 挂了');
  ok('lingxi-probe：401/403 判失效、额度与限流分流、余额读不到不影响可用、网络异常兜底');
}

// 10) qoder-probe
{
  const realFetch = globalThis.fetch;
  const mk = (o = {}) => createProbeQoderOnce({
    readQoderJson: () => o.accounts ?? {
      accounts: [{ pat: 'pt-good' }, { pat: 'pt-dead' }, { pat: 'oops' }],
    },
    qoderLocalCheckin: () => o.local ?? null,
  });
  const resp = (status, body) => ({ status, text: async () => JSON.stringify(body) });
  const usage = (patch = {}) => ({ qoderUsage: {
    userQuota: { remaining: 287, total: 300 },
    addOnQuota: { remaining: 1400, total: 1400 },
    refreshAt: 1766000000000,
    ...patch,
  } });
  const withFetch = async (handler, fn) => { globalThis.fetch = handler; try { return await fn(); } finally { globalThis.fetch = realFetch; } };
  // 两个号：一个正常、一个 exchange 失败
  const a = await withFetch(async (url, init) => {
    if (url.includes('jobToken')) {
      const pat = JSON.parse(init.body).personal_token;
      return pat === 'pt-dead' ? resp(500, {}) : resp(200, { token: 'jwt' });
    }
    return resp(200, usage());
  }, () => mk()('group:1'));
  assert.equal(a.kind, 'ok');
  assert.equal(a.balance, 1687);
  assert.equal(a.balanceTotal, 1700);
  assert.equal(a.balanceLive, true);
  assert.match(a.detail, /积分 1687 \/ 1700/);
  assert.match(a.detail, /#1 套餐 287\/300\+加油包 1400\/1400/);
  // 没有 remaining 的号 → 无额度文案；总额 0 就不显示比例
  const zero = await withFetch(async (url) => (url.includes('jobToken') ? resp(200, { token: 't' }) : resp(200, { qoderUsage: { userQuota: { remaining: 0, total: 0 }, refreshAt: 253402214400000 } })), () => mk()('group:1'));
  assert.equal(zero.kind, 'quota');
  assert.match(zero.detail, /积分 0（#1 套餐 0\(不过期\)/);
  assert.equal(zero.balanceTotal, undefined);
  assert.equal(zero.balanceExpireAt, '', '哨兵到期日不算真到期');
  // 额度为 0 但到期日不同 → 取最早的
  let i = 0;
  const two = await withFetch(async (url) => {
    if (url.includes('jobToken')) return resp(200, { token: 't' });
    i += 1;
    return resp(200, usage({ userQuota: { remaining: i === 1 ? 0 : 10, total: 10 }, addOnQuota: {}, refreshAt: i === 1 ? 1767000000000 : 1766000000000 }));
  }, () => mk()('group:1'));
  assert.equal(two.balance, 10);
  assert.match(two.detail, /#1 套餐 0\/10/);
  assert.deepEqual(two.balanceExpireAt, new Date(1766000000000).toISOString(), '到期取最早的那个');
  // 上游全取不到 → 本地签到记录
  const noUpstream = await withFetch(async () => resp(500, {}), () => mk({
    accounts: { accounts: [{ pat: 'pt-a' }] },
    local: { total: 120, nearest: new Date(2026, 0, 2, 3, 4).getTime() },
  })('group:1'));
  assert.equal(noUpstream.kind, 'ok');
  assert.equal(noUpstream.balance, 120);
  assert.match(noUpstream.detail, /签到积分 120（上游未取到，1-2 到期）/);
  // 本地也没有
  const nothing = await withFetch(async () => resp(500, {}), () => mk({ accounts: { accounts: [] }, local: null })('group:1'));
  assert.equal(nothing.kind, 'skip');
  // 本地过期 → skip
  const expired = await withFetch(async () => resp(500, {}), () => mk({ accounts: { accounts: [] }, local: { total: 0, nearest: 0 } })('group:1'));
  assert.equal(expired.kind, 'skip');
  assert.match(expired.detail, /签到积分已全部过期/);
  // 没有 accounts 字段 → 直接走本地
  const noAccounts = await withFetch(async () => resp(500, {}), () => mk({ accounts: {}, local: { total: 5, nearest: 0 } })('group:1'));
  assert.equal(noAccounts.balance, 5);
  ok('qoder-probe：多 PAT 遍历求和、单号失败不影响、哨兵不过期、上游全败退回本地签到');
}

console.log(`\n${n} 条全绿`);
