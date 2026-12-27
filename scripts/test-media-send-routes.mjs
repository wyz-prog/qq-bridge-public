// 媒体外发族（11 路由）行为测试。
// 2026-12-14 第三十六刀搬出 src/console-routes-media-send.js 时配套编写。
//
// 这族最容易在「搬出去」时丢掉的东西，按模块头注释逐条验：
//   ① 闸门顺序与文案：群额度 403 在最前，key 空 400 先于模式 403
//   ② 三种 token 通道不同：send-voice/send-file/send-image/send-meme 用 body.token + tokenCanSendTo，
//      send-sticker/taste/meme-taste/generate-* 只认 header + agentTokenOk
//   ③ 限流失败要回滚 sendTimes（否则一次失败把用户锁死一分钟）
//   ④ imageGenTimes / videoJobs 是注入的共享 Map（模块内 new 会让画图限频失效、任务查不到）
//   ⑤ /api/socialV2/taste 不判方法：GET 是查询、DELETE 也进同一分支
//   ⑥ send-meme 的 text 先过长度→干净度→出口检查三道，任一失败整条请求拒掉
//   ⑦ send-image 的截图/OCR 必须过出口检查
//   ⑧ async 视频任务：sync!=1 时立刻返回 pending，不做同步等待
import assert from 'node:assert/strict';
import { createMediaSendRoutes } from '../src/console-routes/console-routes-media-send.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

function mk(over = {}) {
  const calls = { send: [], logs: [], acts: [], saved: 0, scheduled: [], cleaned: [], bursts: [], recorded: [], groupGates: [] };
  const state = over.state ?? { recentMessages: [], sendTimes: [], wakeConfig: { noActionCount: 3 }, lastAiReplyAt: 0, lastActionAt: 0 };
  const d = {
    sendJson: (b, st) => calls.send.push({ body: JSON.parse(JSON.stringify(b ?? null)), status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    log: (...a) => calls.logs.push(a.join(' ')),
    appendActivity: (t) => calls.acts.push(t),
    getCfg: () => over.cfg ?? {
      socialV2: {
        send: { maxSendPerMinute: 0, maxSendPerHour: 0 },
        context: { recentLimit: 100 },
        voice: { enabled: true, tts: { enabled: true } },
        file: { enabled: true },
        taste: { enabled: true },
      },
    },
    getCurrentMode: () => over.mode ?? 'reserved2',
    groupBudgetSendError: (k) => (over.budget ? `群额度用完了（${k}）` : null),
    shouldBlockSilentReply: () => over.silent === true,
    groupImageGate: (k, t) => { calls.groupGates.push(k); return over.groupGateDenied ? { ok: false, reason: '群图闸拒' } : { ok: true, reason: '' }; },
    tokenCanSendTo: (k, t) => t === 'good',
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    modeAllowed: () => over.modeAllowed !== false,
    allowed: () => true,
    getSocialV2State: () => state,
    saveSocialV2State: () => { calls.saved += 1; if (over.saveHistoryFails) throw new Error('记账落盘炸了'); },
    scheduleReplyCheckV2: (k) => calls.scheduled.push(k),
    resolveReplyTargetV2: async (st, kind, id, mid) => (over.replyMissing
      ? null
      : { info: { messageId: mid, text: '被引用的那句' }, messageId: Number(mid) }),
    recordSentMessagesV2: (k, arr) => calls.recorded.push({ k, arr }),
    truncateText: (s, n) => { calls.truncated = { s, n }; return String(s ?? '').slice(0, n); },
    // 口径同 src/taste-lib.js：认数字与"喜欢/讨厌/一般"三类词，认不出就是 0（调用方据此判 400）。
    parseSentiment: (v) => {
      const s = String(v ?? '').trim();
      if (/^超(级)?(喜欢|讨厌)$/.test(s)) return /讨厌/.test(s) ? -1 : 1;
      if (/喜欢|爱/.test(s)) return /不/.test(s) ? -0.6 : 0.6;
      if (/讨厌|烦/.test(s)) return -0.6;
      if (/^(0|0\.0+|一般|还行|无所谓|都可以|没感觉)$/.test(s)) return 0;
      const n = Number(s);
      return Number.isFinite(n) ? n : 0;
    },

    voiceCfg: () => over.voice ?? { enabled: over.voiceOff !== true, dir: 'D:/tmp/voice', maxBytes: 1048576, maxSeconds: 60, loudness: -16 },
    resolveSpeakEmotion: () => '开心',
    ttsConfig: () => ({ enabled: over.ttsOff !== true }),
    synthesize: async () => (over.synthFails
      ? { ok: false, error: '服务没起来' }
      : { ok: true, name: 'say.mp3', file: 'D:/tmp/voice/say.mp3', chars: 3, ms: 900, text: '你好' }),
    cleanupSynth: (f) => calls.cleaned.push(f),
    resolveVoicePathForV2: (v) => { if (over.voiceBadPath) throw new Error('语音库里没有这个文件'); return { path: `D:/tmp/voice/${v || 'a.mp3'}` }; },
    voiceBudgetCheck: () => { if (over.voiceBudget) throw Object.assign(new Error('语音额度已满'), { statusCode: 429 }); },
    inspectAudio: async () => (over.audioBad ? { ok: false, error: '超过 60 秒' } : { ok: true, seconds: 3 }),
    describeAudio: () => '3.0s / 24kbps',
    sendVoiceForV2: async (k, v) => ({
      messageId: 11, file: 'D:/tmp/voice/a.mp3', detail: 'ok', audioProcessing: null,
      verification: { confirmed: over.voiceUnverified !== true }, readback: null, warnings: [],
    }),
    sendWakePromptV2: async (k, why) => { if (over.wakeFails) throw new Error('唤醒通道断了'); return { ok: true, why }; },

    fileCfg: () => ({ enabled: over.fileOff !== true }),
    resolveFilePathForV2: (f) => { if (over.fileBadPath) throw new Error('文件不存在'); return { path: `D:/tmp/out/${f || 'a.pdf'}` }; },
    inspectSendFile: () => (over.fileBad ? { ok: false, error: '超过 100MB' } : { ok: true, name: 'a.pdf', size: 1024, ext: 'pdf' }),
    sanitizeSendFileName: (n, fallback) => n || fallback,
    fileBudgetCheck: () => {},
    sendFileV2: async () => { if (over.fileSendFails) throw new Error('文件上传通道断了'); return { fileId: 'f1', name: 'a.pdf', bytes: 1024, mode: 'group-file', detail: 'ok', file: 'D:/tmp/out/a.pdf' } },
    fileBudgetCommit: () => {},
    recordFileSentV2: (k, s) => calls.recorded.push({ k, s }),
    verifyFileUploadedV2: async () => ({ confirmed: true }),

    stickerEnabled: () => over.stickerOff !== true,
    resolveAtTargetV2: async (k, kind, id, t) => { if (over.atTargetFails) throw new Error('@ 目标解析炸了'); return { atUserId: over.atUserId ?? null } },
    sendStickerV2: async (k, id) => { if (over.stickerFails) throw new Error('收藏夹满了'); return { messageId: 21, entry: { id, desc: '笑', localNote: '' } }; },

    tasteEnabled: () => over.tasteOff !== true,
    tasteCfg: () => ({}),
    tasteStore: {
      degraded: false,
      list: ({ kind, limit }) => { calls.tasteList = { kind, limit }; return over.tasteRows ?? [{ thing: '香菜', kind: 'like', sentiment: 0.6 }]; },
      memeTaste: () => ({ style: '可爱' }),
      forget: (thing) => (over.forgetMiss ? null : thing),
      record: (input) => (over.recordBad ? null : { thing: input.thing, kind: 'like', sentiment: input.sentiment, hits: 1, created: true }),
      setStyle: ({ style }) => ({ style }),
      rateMeme: ({ verdict }) => ({ verdict: verdict || 'like' }),
    },
    currentMemeTaste: () => ({ stats: { rated: 3 } }),
    loadMemeIndex: () => ({ memes: over.memes ?? [{ id: 'm1', category: 'cat', label: '猫猫', rel: 'm1' }] }),

    generateImageViaAgnes: async ({ prompt }) => { if (over.genFails) throw new Error('上游 500'); return { imageId: `img-${prompt.length}` }; },
    resolveRefImageFromMessage: async () => null,
    generateGifV2: async () => { if (over.gifFails) throw new Error('动图生成上游炸了'); return { imageId: 'gif-1', frames: 3 } },
    generateVideoGifV2: async () => ({ imageId: 'vid-1', seconds: 4 }),
    beginVideoGifJob: () => ({ job: { jobId: 'job-1', key: 'k', prompt: 'p', state: 'running' }, reused: false }),
    videoJobs: over.videoJobs ?? new Map(),
    videoJobView: (job) => ({ state: job.state, jobId: job.jobId }),
    imageGenTimes: over.imageGenTimes ?? new Map(),

    sendPhotoFileV2: async (k, p) => ({ path: p, messageId: 31 }),
    deliverGeneratedImageV2: async (k, id) => ({ prompt: `来自 ${id}` }),
    STATE_DIR: 'D:/tmp/state',
    guardEgress: (dir, input) => {
      calls.guard = input;
      if (over.guardBlock) return { ok: false, reason: '含手机号' };
      return { ok: true, text: input.text ? input.text.replace('13800000000', '[手机]') : 'x' };
    },

    memeEnabled: () => over.memeOff !== true,
    pickSendMaxChars: () => over.maxChars ?? 30,
    cleanOutbound: (k, t) => (over.cleanBlock ? { ok: false, error: '含自伤词' } : { ok: true, text: t }),
    sendBurstToQQ: async (k, arr) => { calls.bursts.push({ k, arr }); return over.burstBack ?? [{ messageId: 41 }]; },
    sendMemeV2: async (k, id) => { if (over.memeFails) throw new Error('本地库缺图'); return { messageId: 42, meme: { id, label: '猫猫' } }; },
  };
  const routes = createMediaSendRoutes(d);
  const call = async (method, p, { headers = {}, query = '', body } = {}) => {
    // 每个用例自带 body：handler 走的是 d.readBody()，换掉它比给每个用例建一套 mock 便宜。
    if (body !== undefined) d.readBody = async () => body;
    const fn = routes[`${method} ${p}`] || routes[`* ${p}`];
    if (!fn) throw new Error(`路由不存在：${method} ${p}`);
    await fn({ req: { method, headers }, url: new URL(`http://x${p}${query ? `?${query}` : ''}`) });
    return calls.send[calls.send.length - 1];
  };
  return { calls, routes, call, state, d };
}

const K = 'group:100';
const H = { 'x-agent-token': 'good' };

// ── 路由表本身 ────────────────────────────────
await ok('路由表：11 个端点齐、taste 带通配键', async () => {
  const { routes } = mk();
  const keys = Object.keys(routes);
  for (const p of ['send-voice', 'sing-done', 'send-file', 'send-sticker', 'taste', 'meme-taste',
    'generate-image', 'generate-gif', 'gif-job', 'send-image', 'send-meme']) {
    assert.ok(keys.some((k) => k.endsWith(`/api/socialV2/${p}`)), `缺 ${p}`);
  }
  assert.ok(keys.includes('* /api/socialV2/taste'), 'taste 缺通配键（非 GET/POST 会掉出原分支）');
});

// ── send-voice ────────────────────────────────
await ok('send-voice：群额度用完 → 403（最前）', async () => {
  const r = await mk({ budget: true }).call('POST', '/api/socialV2/send-voice', { headers: H });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /额度/);
});

await ok('send-voice：语音关闭 → 403', async () => {
  const r = await mk({ voiceOff: true }).call('POST', '/api/socialV2/send-voice', { headers: H });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /语音功能已关闭/);
});

await ok('send-voice：缺 key → 400（400 先于模式 403）', async () => {
  const r = await mk({ mode: 'reserved1' }).call('POST', '/api/socialV2/send-voice', { headers: H });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /key 不能为空/);
});

await ok('send-voice：非 reserved2 → 403，token 无效 → 403', async () => {
  const a = await mk({ mode: 'reserved1' }).call('POST', '/api/socialV2/send-voice', { headers: H, body: { key: K, token: 'good' } });
  assert.equal(a.status, 403);
  assert.match(a.body.error, /仅 reserved2/);
  const b = await mk().call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'bad' } });
  assert.equal(b.status, 403);
  assert.match(b.body.error, /token 无效/);
});

await ok('send-voice：工具未启用 / 会话不允许 / 静默 / key 格式 → 各自拦截', async () => {
  assert.equal((await mk({ tools: { sendVoice: false } }).call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good' } })).status, 403);
  assert.equal((await mk({ sessionAllowed: false }).call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good' } })).status, 403);
  assert.equal((await mk({ silent: true }).call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good' } })).status, 403);
  const bad = await mk().call('POST', '/api/socialV2/send-voice', { body: { key: 'group-100', token: 'good' } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /key 格式/);
});

await ok('send-voice：dryRun 只解析不发送，返回时长描述', async () => {
  const m = mk();
  const r = await m.call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good', voice: 'a.mp3', dryRun: true } });
  if (process.env.DBG) console.log('DBG', JSON.stringify(r));
  assert.equal(r.status, 200);
  assert.equal(r.body.dryRun, true);
  assert.match(r.body.detail, /3\.0s/);
  assert.equal(m.calls.send.length, 1);
});

await ok('send-voice：带 text 先合成，发完删临时文件，回执带 synthesized', async () => {
  const m = mk();
  const r = await m.call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good', text: '你好' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.verified, true, 'verification.confirmed 要映射成 verified');
  assert.equal(r.body.synthesized.chars, 3);
  assert.deepEqual(m.calls.cleaned, ['D:/tmp/voice/say.mp3']);
});

await ok('send-voice：合成关闭 → 403；合成失败 → 500', async () => {
  const a = await mk({ ttsOff: true }).call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good', text: '你好' } });
  assert.equal(a.status, 403);
  assert.match(a.body.error, /语音合成未启用/);
  const b = await mk({ synthFails: true }).call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good', text: '你好' } });
  assert.equal(b.status, 500);
  assert.match(b.body.error, /语音合成失败/);
});

await ok('send-voice：语音库找不到文件 → 400', async () => {
  const r = await mk({ voiceBadPath: true }).call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good', voice: 'nope.mp3' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /语音库里没有/);
});

// ── sing-done ─────────────────────────────────
await ok('sing-done：成功只记账不唤醒，清空待办计数', async () => {
  const m = mk();
  const r = await m.call('POST', '/api/socialV2/sing-done', { body: { key: K, token: 'good', song: '小星星', seconds: 12 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.woke, false);
  assert.equal(m.state.wakeConfig.noActionCount, 0);
  assert.match(m.state.recentMessages.at(-1).text, /唱歌完成/);
  assert.equal(m.calls.saved, 1);
});

await ok('sing-done：失败才唤醒；唤醒炸了也不报错', async () => {
  const a = await mk().call('POST', '/api/socialV2/sing-done', { body: { key: K, token: 'good', status: 'failed', song: 'x' } });
  assert.equal(a.body.woke, true);
  const b = await mk({ wakeFails: true }).call('POST', '/api/socialV2/sing-done', { body: { key: K, token: 'good', status: 'failed', song: 'x' } });
  assert.equal(b.status, 200);
  assert.equal(b.body.woke, false);
});

await ok('sing-done：缺 key → 400；token 无效 → 403', async () => {
  assert.equal((await mk().call('POST', '/api/socialV2/sing-done', { body: {} })).status, 400);
  assert.equal((await mk().call('POST', '/api/socialV2/sing-done', { body: { key: K, token: 'bad' } })).status, 403);
});

// ── send-file ─────────────────────────────────
await ok('send-file：功能关闭 403、缺 key 400、dryRun 返回元信息', async () => {
  assert.equal((await mk({ fileOff: true }).call('POST', '/api/socialV2/send-file', { body: { key: K, token: 'good' } })).status, 403);
  assert.equal((await mk().call('POST', '/api/socialV2/send-file', { body: { token: 'good' } })).status, 400);
  const r = await mk().call('POST', '/api/socialV2/send-file', { body: { key: K, token: 'good', file: 'a.pdf', dryRun: true } });
  assert.equal(r.body.dryRun, true);
  assert.equal(r.body.bytes, 1024);
  assert.equal(r.body.mode, 'group-file');
});

await ok('send-file：真发成功 → fileId + verified', async () => {
  const r = await mk().call('POST', '/api/socialV2/send-file', { body: { key: K, token: 'good', file: 'a.pdf' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.fileId, 'f1');
  assert.equal(r.body.verified, true);
});

await ok('send-file：校验不过 400、路径非法 400', async () => {
  assert.equal((await mk({ fileBad: true }).call('POST', '/api/socialV2/send-file', { body: { key: K, token: 'good', file: 'a.pdf' } })).status, 400);
  const r = await mk({ fileBadPath: true }).call('POST', '/api/socialV2/send-file', { body: { key: K, token: 'good', file: 'x' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /文件不存在/);
});

// ── send-sticker ──────────────────────────────
await ok('send-sticker：表情体系关闭 → 403', async () => {
  const r = await mk({ stickerOff: true }).call('POST', '/api/socialV2/send-sticker', { headers: H });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /表情包体系已关闭/);
});

await ok('send-sticker：带文字 → 400（表情不能配文）', async () => {
  const r = await mk().call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1', message: '哈哈' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /不能附带文字/);
});

await ok('send-sticker：私聊 @ 人 → 400；成功记账并排下一次回复检查', async () => {
  const bad = await mk().call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: 'private:9', stickerId: 'm1', atUserId: 1 } });
  assert.equal(bad.status, 400);
  const m = mk();
  const r = await m.call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.sent, 1);
  assert.equal(m.state.recentMessages.at(-1).sticker.id, 'm1');
  assert.deepEqual(m.calls.scheduled, [K]);
});

await ok('send-sticker：发送失败要回滚 sendTimes（不能把用户锁死）', async () => {
  const state = { recentMessages: [], sendTimes: [], wakeConfig: {} };
  const r = await mk({ state, stickerFails: true }).call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1' } });
  assert.equal(r.status, 500);
  assert.equal(state.sendTimes.length, 0, '失败后计数没回滚');
});

await ok('send-sticker：超过每分钟上限 → 429', async () => {
  const cfg = { socialV2: { send: { maxSendPerMinute: 1, maxSendPerHour: 0 }, context: { recentLimit: 100 } } };
  const state = { recentMessages: [], sendTimes: [Date.now()], wakeConfig: {} };
  const r = await mk({ cfg, state }).call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1' } });
  assert.equal(r.status, 429);
});

await ok('send-sticker：引用消息解析不到 → 400', async () => {
  const r = await mk({ replyMissing: true }).call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1', replyToMessageId: '12' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /无法解析被引用消息/);
});

// ── taste ─────────────────────────────────────
await ok('taste：GET 查询走 list，带上限夹取与提示', async () => {
  const m = mk();
  const r = await m.call('GET', '/api/socialV2/taste', { query: 'key=group%3A100&limit=999', headers: H });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(m.calls.tasteList.limit, 60, 'limit 999 应夹到 80 以内且默认 60');
  assert.match(r.body.hint, /action=/);
});

await ok('taste：DELETE 也进同一分支（原实现不判方法）', async () => {
  const r = await mk().call('DELETE', '/api/socialV2/taste', { query: 'key=group%3A100', headers: H });
  assert.notEqual(r, undefined, '通配键没接住非 GET/POST');
});

await ok('taste：key 格式错 → 400；账本关闭 → 403', async () => {
  assert.equal((await mk().call('GET', '/api/socialV2/taste', { query: 'key=oops', headers: H })).status, 400);
  assert.equal((await mk({ tasteOff: true }).call('GET', '/api/socialV2/taste', { query: 'key=group%3A100', headers: H })).status, 403);
});

await ok('taste：record 没读出态度 → 400；forget 不存在 → 404', async () => {
  const a = await mk().call('POST', '/api/socialV2/taste', { headers: H, body: { key: K, action: 'record', thing: '香菜', sentiment: '随便' } });
  assert.equal(a.status, 400);
  assert.match(a.body.error, /没读出态度/);
  const b = await mk({ forgetMiss: true }).call('POST', '/api/socialV2/taste', { headers: H, body: { key: K, action: 'forget', thing: '香菜' } });
  assert.equal(b.status, 404);
});

await ok('taste：record 归一化后为空 → 400；未知 action → 400', async () => {
  assert.equal((await mk({ recordBad: true }).call('POST', '/api/socialV2/taste', { headers: H, body: { key: K, action: 'record', thing: 'x', sentiment: 0.5 } })).status, 400);
  const r = await mk().call('POST', '/api/socialV2/taste', { headers: H, body: { key: K, action: 'wat' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /只支持 record/);
});

// ── meme-taste ────────────────────────────────
await ok('meme-taste：rate 找不到图 → 404；style 成功带 stats', async () => {
  const a = await mk().call('POST', '/api/socialV2/meme-taste', { headers: H, body: { key: K, action: 'rate', memeId: 'nope' } });
  assert.equal(a.status, 404);
  const b = await mk().call('POST', '/api/socialV2/meme-taste', { headers: H, body: { key: K, action: 'style', style: '温柔' } });
  assert.equal(b.status, 200);
  assert.equal(b.body.stats.rated, 3);
});

await ok('meme-taste：未知 action → 400', async () => {
  const r = await mk().call('POST', '/api/socialV2/meme-taste', { headers: H, body: { key: K, action: 'x' } });
  assert.equal(r.status, 400);
});

// ── generate-image ────────────────────────────
await ok('generate-image：prompts 空 → 400；超 2 条 → 400；单条 >800 → 400', async () => {
  assert.equal((await mk().call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K } })).status, 400);
  assert.equal((await mk().call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['a', 'b', 'c'] } })).status, 400);
  assert.equal((await mk().call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['x'.repeat(801)] } })).status, 400);
});

await ok('generate-image：成功返回 images 与"别把 id 写进文字"提示', async () => {
  const r = await mk().call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['一只猫'] } });
  assert.equal(r.status, 200);
  assert.equal(r.body.images[0].imageId, 'img-3');
  assert.match(r.body.note, /qq_send_image/);
});

await ok('generate-image：imageGenTimes 用的是注入的 Map（限频计数落在共享表里）', async () => {
  const shared = new Map();
  await mk({ imageGenTimes: shared }).call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['猫'] } });
  assert.equal(shared.get(K).length, 1, '计数没写进注入的 Map');
});

await ok('generate-image：超限 → 429；上游失败 → 500', async () => {
  const shared = new Map([[K, [Date.now(), Date.now(), Date.now()]]]);
  const a = await mk({ imageGenTimes: shared }).call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['猫'] } });
  assert.equal(a.status, 429);
  const b = await mk({ genFails: true }).call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['猫'] } });
  assert.equal(b.status, 500);
  assert.match(b.body.error, /生成图片失败/);
});

// ── generate-gif / gif-job ────────────────────
await ok('generate-gif：mode=video 且 sync!=1 → 立刻 pending，不阻塞', async () => {
  const r = await mk().call('POST', '/api/socialV2/generate-gif', { headers: H, body: { key: K, prompt: '转圈', mode: 'video' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.pending, true);
  assert.equal(r.body.jobId, 'job-1');
});

await ok('generate-gif：sync=1 走同步视频；frames 模式成功；缺 prompt 400', async () => {
  const a = await mk().call('POST', '/api/socialV2/generate-gif', { headers: H, body: { key: K, prompt: '转圈', mode: 'video', sync: '1' } });
  assert.equal(a.body.imageId, 'vid-1');
  const b = await mk().call('POST', '/api/socialV2/generate-gif', { headers: H, body: { key: K, prompt: '转圈' } });
  assert.equal(b.body.frames, 3);
  assert.equal((await mk().call('POST', '/api/socialV2/generate-gif', { headers: H, body: { key: K } })).status, 400);
});

await ok('gif-job：任务不存在 404；不属于本会话 403；正常返回视图', async () => {
  const empty = await mk().call('GET', '/api/socialV2/gif-job', { headers: H, query: 'key=group%3A100&jobId=nope' });
  assert.equal(empty.status, 404);
  const jobs = new Map([['j2', { jobId: 'j2', key: 'group:999', state: 'running' }]]);
  const other = await mk({ videoJobs: jobs }).call('GET', '/api/socialV2/gif-job', { headers: H, query: 'key=group%3A100&jobId=j2' });
  assert.equal(other.status, 403);
  const jobs2 = new Map([['j3', { jobId: 'j3', key: K, state: 'running' }]]);
  const mine = await mk({ videoJobs: jobs2 }).call('GET', '/api/socialV2/gif-job', { headers: H, query: 'key=group%3A100&jobId=j3' });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.state, 'running');
});

await ok('gif-job：缺参 → 400', async () => {
  assert.equal((await mk().call('GET', '/api/socialV2/gif-job', { headers: H, query: 'key=group%3A100' })).status, 400);
});

// ── send-image ────────────────────────────────
await ok('send-image：静默模式先于群图闸，拒发时不记群图冷却额度', async () => {
  const m = mk({ silent: true });
  const r = await m.call('POST', '/api/socialV2/send-image', {
    headers: H, body: { key: K, imageId: 'img-1' },
  });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /静默模式/);
  assert.equal(m.calls.groupGates.length, 0, '静默拒发仍调了群图闸，占了冷却额度');
});

await ok('send-image：非静默群聊发图会过群图闸', async () => {
  const m = mk();
  await m.call('POST', '/api/socialV2/send-image', {
    headers: H, body: { key: K, imageId: 'img-1' },
  });
  assert.ok(m.calls.groupGates.includes(K), '群聊发图没走群图闸');
});

await ok('send-image：截图或带 OCR 必须过出口检查，拦下 → 403', async () => {
  const r = await mk({ guardBlock: true }).call('POST', '/api/socialV2/send-image', {
    headers: H, body: { key: K, imageId: 'img-1', source: 'screenshot', ocrText: '13800000000' },
  });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /出口检查拦截/);
});

await ok('send-image：不发截图时不做出口检查（guardEgress 不该被调用）', async () => {
  const m = mk();
  await m.call('POST', '/api/socialV2/send-image', { headers: H, body: { key: K, imageId: 'img-1' } });
  assert.equal(m.calls.guard, undefined, '普通发图也去查出口了');
});

await ok('send-image：imageId 与 path 二选一，两个都没有 → 400', async () => {
  assert.equal((await mk().call('POST', '/api/socialV2/send-image', { headers: H, body: { key: K } })).status, 400);
});

await ok('send-image：path 走相册图、imageId 走生成图，回执字段不同', async () => {
  const a = await mk().call('POST', '/api/socialV2/send-image', { headers: H, body: { key: K, path: 'D:/p.jpg' } });
  assert.equal(a.body.photo.path, 'D:/p.jpg');
  const b = await mk().call('POST', '/api/socialV2/send-image', { headers: H, body: { key: K, imageId: 'img-1' } });
  assert.equal(b.body.image.id, 'img-1');
});

// ── send-meme ─────────────────────────────────
await ok('send-meme：本地表情库关闭 → 403', async () => {
  const r = await mk({ memeOff: true }).call('POST', '/api/socialV2/send-meme', { headers: H });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /本地表情库已关闭/);
});

await ok('send-meme：text 超长 → 400；干净度不过 → 403；出口检查拦 → 403', async () => {
  const a = await mk({ maxChars: 2 }).call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1', text: '太长了' } });
  assert.equal(a.status, 400);
  assert.match(a.body.error, /不能超过 2 字/);
  const b = await mk({ cleanBlock: true }).call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1', text: '嗨' } });
  assert.equal(b.status, 403);
  const c = await mk({ guardBlock: true }).call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1', text: '嗨' } });
  assert.equal(c.status, 403);
  assert.match(c.body.error, /出口检查拦截/);
});

await ok('send-meme：带 text 先发一条独立气泡再发图，sent=2', async () => {
  const m = mk();
  const r = await m.call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1', text: '嗨' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.sent, 2);
  assert.equal(m.calls.bursts.length, 1);
  assert.equal(m.calls.recorded.length, 1, '文字气泡要用回执 id 记账');
});

await ok('send-meme：纯表情 sent=1，且不调用 burst', async () => {
  const m = mk();
  const r = await m.call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1' } });
  assert.equal(r.body.sent, 1);
  assert.equal(m.calls.bursts.length, 0);
});

await ok('send-meme：失败要回滚 sendTimes 并 500', async () => {
  const state = { recentMessages: [], sendTimes: [], wakeConfig: {} };
  const r = await mk({ state, memeFails: true }).call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1' } });
  assert.equal(r.status, 500);
  assert.equal(state.sendTimes.length, 0);
  assert.match(r.body.error, /发表情失败/);
});

await ok('send-meme：缺 memeId → 400；引用解析失败 → 400', async () => {
  assert.equal((await mk().call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K } })).status, 400);
  const r = await mk({ replyMissing: true }).call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1', replyToMessageId: '7' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /无法解析被引用消息/);
});

console.log(`\n${pass} 条通过`);
if (process.exitCode) console.error('有不通过的用例');

// ── 补牙齿（2026-12-14）：下面 5 条专为杀掉存活变异而写 ──────────────────────
await ok('send-sticker：正好用满每分钟额度仍能发（边界不能误杀）', async () => {
  // 杀 `recentMinute + 1 > maxMinute` 的 `>`→`>=`：上限 2、已用 1，第 2 条必须放行。
  const cfg = { socialV2: { send: { maxSendPerMinute: 2, maxSendPerHour: 0 }, context: { recentLimit: 100 } } };
  const state = { recentMessages: [], sendTimes: [Date.now() - 1000], wakeConfig: {} };
  const r = await mk({ cfg, state }).call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1' } });
  assert.equal(r.status, 200, `第 2 条应放行，实际 ${r.status} ${r.body?.error ?? ''}`);
  assert.equal(state.sendTimes.length, 2);
});

await ok('send-sticker：group:0 这种非法会话 id 直接被挡', async () => {
  // 杀 `id <= 0` 的 `<=`→`<`：id=0 不是合法会话，必须 403，不能继续往下发。
  const r = await mk().call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: 'group:0', stickerId: 'm1' } });
  assert.equal(r.status, 403, `id=0 应 403，实际 ${r.status}`);
  assert.match(r.body.error, /不在当前模式允许范围/);
});

await ok('send-voice：只传 volume 时仍按微调参数下发（不是 null）', async () => {
  // 杀 `body.volume !== undefined || ...` 的 `||`→`&&`：只给 volume 也该进微调分支。
  const m = mk();
  let opts;
  m.d.sendVoiceForV2 = async (k, v, o) => {
    opts = o;
    return { messageId: 12, file: 'D:/tmp/voice/a.mp3', detail: 'ok', audioProcessing: null, verification: { confirmed: true }, readback: null, warnings: [] };
  };
  const r = await m.call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good', voice: 'a.mp3', volume: 0.8 } });
  assert.equal(r.status, 200, `应 200，实际 ${r.status} ${r.body?.error ?? ''}`);
  assert.deepEqual(opts.audio, { volume: 0.8, normalize: false, loudness: undefined });
});

await ok('taste：新记口味时 activity 用中文「喜欢」，不是英文 kind', async () => {
  // 杀 `res.kind === 'like'` 的 `===`→`!==`：文案一改就写成「讨厌」，人看账本会误读。
  const m = mk();
  const r = await m.call('POST', '/api/socialV2/taste', { headers: H, body: { key: K, action: 'record', thing: '香菜', sentiment: '喜欢' } });
  assert.equal(r.status, 200, `应 200，实际 ${r.status} ${r.body?.error ?? ''}`);
  assert.ok(m.calls.acts.some((t) => t.includes('喜欢')), `activity 应为中文：${JSON.stringify(m.calls.acts)}`);
});

await ok('send-image：上游 429 原样透传（不能一律 500）', async () => {
  // 杀 `error?.statusCode === 429 ? 429 : 500` 的 `===`→`!==`：429 是「等一会再试」，
  // 报成 500 会让上层以为是服务挂了。
  const m = mk();
  m.d.sendPhotoFileV2 = async () => { throw Object.assign(new Error('限频了'), { statusCode: 429 }); };
  const r = await m.call('POST', '/api/socialV2/send-image', { headers: H, body: { key: K, path: 'x.jpg' } });
  assert.equal(r.status, 429, `应透传 429，实际 ${r.status}`);
});

await ok('taste：记「讨厌」时 activity 也必须是讨厌（kind 两个三元项都要对）', async () => {
  // 杀 `res.kind === 'hate'` 的 `===`→`!==`：写反了会把讨厌记成喜欢。
  const m = mk();
  m.d.tasteStore.record = (input) => ({ thing: input.thing, kind: 'hate', sentiment: -0.6, hits: 1, created: true });
  const r = await m.call('POST', '/api/socialV2/taste', { headers: H, body: { key: K, action: 'record', thing: '香菜', sentiment: '讨厌' } });
  assert.equal(r.status, 200, `应 200，实际 ${r.status} ${r.body?.error ?? ''}`);
  const line = m.calls.acts[m.calls.acts.length - 1] ?? '';
  assert.ok(line.includes('讨厌'), `activity 应含「讨厌」，实际：${line}`);
});

await ok('generate-image：refMessageId=null 不能被当成字符串 "null" 去查图', async () => {
  // 杀 `!== undefined && !== null` 的 `&&`→`||`：一旦写错，String(null) 会变成 "null" 传给上游。
  const m = mk();
  const asked = [];
  m.d.resolveRefImageFromMessage = async (k, id) => { asked.push(id); return null; };
  const r = await m.call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['猫'], refMessageId: null } });
  assert.equal(r.status, 200, `应 200，实际 ${r.status} ${r.body?.error ?? ''}`);
  assert.deepEqual(asked, [], `不该去查引用图，实际查了：${JSON.stringify(asked)}`);
});

await ok('send-voice：readback 只有显式 true 才开启（不传不能被当成 true）', async () => {
  // 杀 `body.readback === true` 的 `===`→`!==`。
  const pick = async (body) => {
    const m = mk();
    let opts;
    m.d.sendVoiceForV2 = async (k, v, o) => { opts = o; return { messageId: 12, file: 'D:/tmp/voice/a.mp3', detail: 'ok', audioProcessing: null, verification: { confirmed: true }, readback: null, warnings: [] }; };
    const r = await m.call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good', voice: 'a.mp3', ...body } });
    assert.equal(r.status, 200, `应 200，实际 ${r.status}`);
    return opts.readback;
  };
  assert.equal(await pick({}), false, '不传 readback 时不能变成 true');
  assert.equal(await pick({ readback: true }), true);
});

await ok('generate-image：正好 2 条描述允许（只有 >2 才拒）', async () => {
  // 杀 `prompts.length > 2` 的 `>`→`>=`。
  const r = await mk().call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['猫', '狗'] } });
  assert.equal(r.status, 200, `2 条应放行，实际 ${r.status} ${r.body?.error ?? ''}`);
  assert.equal(r.body.images.length, 2);
});

await ok('generate-image：正好用满每分钟 3 张仍允许（边界不能误杀）', async () => {
  // 杀 `recentMinute + prompts.length > 3` 的 `>`→`>=`：1 分钟内已 1 张 + 这 2 张 = 3，正好到顶。
  const shared = new Map([[K, [Date.now() - 5000]]]);
  const r = await mk({ imageGenTimes: shared }).call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['猫', '狗'] } });
  assert.equal(r.status, 200, `正好 3 张应放行，实际 ${r.status} ${r.body?.error ?? ''}`);
});

await ok('send-meme：text 正好等于上限允许（>上限才拒）', async () => {
  // 杀 `textFirst.length > maxCharsFirst` 的 `>`→`>=`。
  const r = await mk({ maxChars: 3 }).call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1', text: '三字呀' } });
  assert.equal(r.status, 200, `正好 3 字应放行，实际 ${r.status} ${r.body?.error ?? ''}`);
});

await ok('generate-image：10 分钟窗口正好用满 8 张仍允许（第二个条件也要守对）', async () => {
  // 杀 `recentTenMin + prompts.length > 8` 的 `>`→`>=`：6 张在 5 分钟前（不占分钟额度）+ 这 2 张 = 8。
  const six = Array.from({ length: 6 }, (_, i) => Date.now() - 300000 - i * 1000);
  const shared = new Map([[K, six]]);
  const r = await mk({ imageGenTimes: shared }).call('POST', '/api/socialV2/generate-image', { headers: H, body: { key: K, prompts: ['猫', '狗'] } });
  assert.equal(r.status, 200, `正好 8 张应放行，实际 ${r.status} ${r.body?.error ?? ''}`);
});

// ── 本轮补：5 个 stable 口径存活变异（限频 3 个 + 日志兜底 1 个 + 裁剪 1 个）──
// 时间边界必须冻结 Date.now 才踩得准：真实时钟在两次取数之间漂移会把「正好 3600000」
// 变成 3600000+ε，< 与 <= 就分不出来了。用后立刻还原，不影响其它用例。

await ok('send-sticker：配了每小时上限就必须真的拦（不能被 && 0 清零）', async () => {
  // 杀 `Number(sendCfg.maxSendPerHour) || 0` 的 `||`→`&&`：配 1 条/小时，已发 1 条应 429；
  // 改成 && 0 后 maxHour 变 0、小时闸门被跳过，会错误放行成 200。
  const FIXED = 1700000000000;
  const realNow = Date.now;
  Date.now = () => FIXED;
  try {
    const cfg = { socialV2: { send: { maxSendPerMinute: 0, maxSendPerHour: 1 }, context: { recentLimit: 100 } } };
    const state = { recentMessages: [], sendTimes: [FIXED - 1000], wakeConfig: {} };
    const r = await mk({ cfg, state }).call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1' } });
    assert.equal(r.status, 429, `已用 1/小时应 429，实际 ${r.status} ${r.body?.error ?? ''}`);
  } finally {
    Date.now = realNow;
  }
});

await ok('send-sticker：恰好 1 小时前的记录出窗不计入（< 3600000 不能变 <=）', async () => {
  // 杀 `now - t < 3600000` 的 `<`→`<=`：t 恰好 = now-3600000（整 3600000ms）时不在小时窗口内，
  // 第 1 条额度仍放行 200；改成 <= 会把这条边界记录数进 recentHour 而误报 429。
  const FIXED = 1700000000000;
  const realNow = Date.now;
  Date.now = () => FIXED;
  try {
    const cfg = { socialV2: { send: { maxSendPerMinute: 0, maxSendPerHour: 1 }, context: { recentLimit: 100 } } };
    const state = { recentMessages: [], sendTimes: [FIXED - 3600000], wakeConfig: {} };
    const r = await mk({ cfg, state }).call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1' } });
    assert.equal(r.status, 200, `恰好 1 小时前应出窗放行，实际 ${r.status} ${r.body?.error ?? ''}`);
  } finally {
    Date.now = realNow;
  }
});

await ok('meme-taste：style 写回后日志必须带上返回的风格名（不能退化成空串）', async () => {
  // 杀 `String(out.style || '')` 的 `||`→`&&`：风格名非空时日志要原样带出；
  // 改成 && '' 后无论 out.style 是什么都拼成空串，审计日志里看不到写了什么风格。
  const m = mk();
  m.d.tasteStore.setStyle = () => ({ style: '可爱日系风（记录用）', promptSuffix: 'soft' });
  const r = await m.call('POST', '/api/socialV2/meme-taste', { headers: H, body: { key: K, action: 'style', style: '可爱日系风（记录用）' } });
  assert.equal(r.status, 200, `应 200，实际 ${r.status} ${r.body?.error ?? ''}`);
  const line = m.calls.logs.at(-1) ?? '';
  assert.ok(line.includes('可爱日系风（记录用）'), `日志应带返回的风格名，实际：${line}`);
});

// ── 补覆盖率缺口：resolveReplyCtx 非整数/成功、各路由 catch 500、记历史容错、限频边界 ──
await ok('引用消息 id 非整数 → 400；合法且解析成功 → 200 带 quoted', async () => {
  const bad = await mk().call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1', replyToMessageId: 'abc' } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /非零整数/);
  const ok2 = await mk().call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1', replyToMessageId: '12' } });
  assert.equal(ok2.status, 200, `解析成功应 200，实际 ${ok2.status} ${ok2.body?.error ?? ''}`);
  assert.equal(ok2.body.quoted.text, '被引用的那句');
});

await ok('send-voice：额度检查抛错 → 500（catch 兜底，不误报成功）', async () => {
  const r = await mk({ voiceBudget: true }).call('POST', '/api/socialV2/send-voice', { body: { key: K, token: 'good', voice: 'a.mp3' } });
  assert.equal(r.status, 500);
});

await ok('send-file：上传通道抛错 → 500', async () => {
  const r = await mk({ fileSendFails: true }).call('POST', '/api/socialV2/send-file', { body: { key: K, token: 'good', file: 'a.pdf' } });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /文件上传通道断了/);
});

await ok('send-sticker：@ 目标解析抛错 → 400', async () => {
  const r = await mk({ atTargetFails: true }).call('POST', '/api/socialV2/send-sticker', { headers: H, body: { key: K, stickerId: 'm1' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /@ 目标解析炸了/);
});

await ok('taste：forget 命中 → 200 并带遗忘的口味名', async () => {
  const r = await mk().call('POST', '/api/socialV2/taste', { headers: H, body: { key: K, action: 'forget', thing: '香菜' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.forgotten, '香菜');
});

await ok('meme-taste：rate 命中表情 → 200 回执带分类与标签', async () => {
  const r = await mk().call('POST', '/api/socialV2/meme-taste', { headers: H, body: { key: K, action: 'rate', memeId: 'm1', verdict: 'like' } });
  assert.equal(r.status, 200, `应 200，实际 ${r.status} ${r.body?.error ?? ''}`);
  assert.equal(r.body.meme.id, 'm1');
  assert.equal(r.body.meme.category, 'cat');
});

await ok('generate-gif：frames 模式上游抛错 → 500', async () => {
  const r = await mk({ gifFails: true }).call('POST', '/api/socialV2/generate-gif', { headers: H, body: { key: K, prompt: '转圈' } });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /生成动图失败/);
});

await ok('send-image：相册图记历史炸了不影响发送，仍 200', async () => {
  const r = await mk({ saveHistoryFails: true }).call('POST', '/api/socialV2/send-image', { headers: H, body: { key: K, path: 'D:/p.jpg' } });
  assert.equal(r.status, 200, `记历史失败不该挡发送，实际 ${r.status} ${r.body?.error ?? ''}`);
  assert.equal(r.body.photo.path, 'D:/p.jpg');
});

await ok('send-meme：占满每分钟额度 → 429', async () => {
  const cfg = { socialV2: { send: { maxSendPerMinute: 1, maxSendPerHour: 0 }, context: { recentLimit: 100 } } };
  const state = { recentMessages: [], sendTimes: [Date.now()], wakeConfig: {} };
  const r = await mk({ cfg, state }).call('POST', '/api/socialV2/send-meme', { headers: H, body: { key: K, memeId: 'm1' } });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /频率超限/);
});

