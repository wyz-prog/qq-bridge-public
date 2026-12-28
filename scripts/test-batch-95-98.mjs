// 第 95~98 刀直测：fetchMediaData / resolveMediaList / modelPickerSnapshot / recordSentMessagesV2
// 判据全部落在「函数自己的分支」上，不依赖主文件接线。
import assert from 'node:assert/strict';
import { createFetchMediaData } from '../src/bridge-media-fetch.js';
import { createResolveMediaList } from '../src/bridge-media-list.js';
import { createModelPickerSnapshot } from '../src/bridge-model-picker-snapshot.js';
import { createRecordSentMessagesV2 } from '../src/bridge-sent-record.js';

let pass = 0;
function ok(name, fn) {
  fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}
async function okAsync(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

console.log('fetchMediaData');

const mkFetchMediaData = (over = {}) => createFetchMediaData({
  fetchFaceMedia: over.fetchFaceMedia || (async () => ({ buffer: null, text: '[表情]' })),
  toModelMedia: over.toModelMedia || (async (buf) => ({ ok: true, buffer: buf, mimeType: 'image/png' })),
  fetchOneBotImage: over.fetchOneBotImage || (async () => ({ buffer: null })),
  MAX_MEDIA_COUNT: over.MAX_MEDIA_COUNT ?? 3,
  MAX_MEDIA_BYTES: over.MAX_MEDIA_BYTES ?? 1024,
});

await okAsync('超过单条上限的项写成「已跳过」，且不再取图', async () => {
  let calls = 0;
  const fn = mkFetchMediaData({ fetchOneBotImage: async () => { calls += 1; return { buffer: null }; } });
  const out = await fn([{ kind: 'image' }, { kind: 'image' }, { kind: 'image' }, { kind: 'image' }, { kind: 'sticker' }]);
  assert.equal(out.length, 5);
  assert.match(out[3].text, /超过单条上限 3，已跳过/);
  assert.equal(out[4].kind, 'sticker');
  assert.equal(calls, 3, '只取前三张');
});

await okAsync('表情内联：带 mimeType + base64，text 合并表情标签与 note', async () => {
  const fn = mkFetchMediaData({
    fetchFaceMedia: async () => ({ buffer: Buffer.from('abc'), mimeType: 'image/png', text: '[微笑]' }),
    toModelMedia: async (buf) => ({ ok: true, buffer: buf, mimeType: 'image/png', note: '已压缩' }),
  });
  const out = await fn([{ kind: 'face', faceId: 14 }]);
  assert.equal(out[0].kind, 'face');
  assert.equal(out[0].faceId, '14');
  assert.equal(out[0].data, Buffer.from('abc').toString('base64'));
  assert.equal(out[0].mimeType, 'image/png');
  assert.equal(out[0].text, '[微笑] （已压缩）');
});

await okAsync('表情总字节超限：不内联、留 localPath 并说明', async () => {
  const fn = mkFetchMediaData({
    MAX_MEDIA_BYTES: 2,
    fetchFaceMedia: async () => ({ buffer: Buffer.from('abcdef'), mimeType: 'image/png' }),
    toModelMedia: async (buf) => ({ ok: true, buffer: buf, mimeType: 'image/png', localPath: 'D:/tmp/face.png' }),
  });
  const out = await fn([{ kind: 'face', faceId: 1 }]);
  assert.equal(out[0].data, undefined, '不能内联');
  assert.equal(out[0].localPath, 'D:/tmp/face.png');
  assert.match(out[0].text, /总大小超限/);
});

await okAsync('图片压缩失败：写明原因，不抛', async () => {
  const fn = mkFetchMediaData({
    fetchOneBotImage: async () => ({ buffer: Buffer.from('x'), mimeType: 'image/gif' }),
    toModelMedia: async () => ({ ok: false, error: '动图太大' }),
  });
  const out = await fn([{ kind: 'image', file: 'a.gif' }]);
  assert.match(out[0].text, /图片获取失败：动图太大/);
  assert.equal(out[0].file, 'a.gif');
});

await okAsync('取图失败（无 buffer）也返回一项，kind 按 sticker 归一', async () => {
  const fn = mkFetchMediaData({});
  const out = await fn([null, { kind: 'sticker' }]);
  assert.equal(out.length, 1, 'null 项直接跳过');
  assert.equal(out[0].kind, 'sticker');
  assert.match(out[0].text, /表情获取失败/);
});

console.log('resolveMediaList');

const mkResolveMediaList = (over = {}) => createResolveMediaList({
  fetchFaceMedia: over.fetchFaceMedia || (async () => ({ buffer: Buffer.from('f'), mimeType: 'image/png', text: '[微笑]' })),
  toModelMedia: over.toModelMedia || (async (buf) => ({ ok: true, buffer: buf, mimeType: 'image/png' })),
  fetchOneBotImage: over.fetchOneBotImage || (async () => ({ buffer: Buffer.from('i'), mimeType: 'image/jpeg' })),
  personHintFor: over.personHintFor || (async () => '多人'),
  textHintFor: over.textHintFor || (async () => ''),
  resolveSessionModel: over.resolveSessionModel || (() => ({ provider: 'p', model: 'm' })),
  MAX_MEDIA_COUNT: over.MAX_MEDIA_COUNT ?? 3,
  MAX_MEDIA_BYTES: over.MAX_MEDIA_BYTES ?? 1024,
  SEND_IMAGES: over.SEND_IMAGES ?? true,
  convertImagesToText: over.convertImagesToText || (async (parts, target, opts) => ({ parts, target, opts })),
  stickerLabel: over.stickerLabel || ((s) => (s ? `[表情包:${String(s).replace(/[[\]]/g, '')}]` : null)),
  kindOfKey: over.kindOfKey || ((k) => (String(k).startsWith('group:') ? 'group' : 'private')),
  log: over.log || (() => {}),
});

await okAsync('SEND_IMAGES=true 塞 image part；模型档与 group 标记一起传给识图收口', async () => {
  const fn = mkResolveMediaList({});
  const r = await fn([{ kind: 'image' }], 'group:123');
  assert.deepEqual(r.target, { provider: 'p', model: 'm' });
  assert.equal(r.opts.blindTextOnly, true, '群聊默认只走文本识图');
  assert.equal(r.opts.viewKey, 'group:123');
  const img = r.parts.find((p) => p.type === 'image');
  assert.ok(img, '应有 image part');
  assert.equal(img.mediaType, 'image/png', '压缩后的类型优先');
  assert.match(img.name, /^qq-image-1\.png$/);
});

await okAsync('SEND_IMAGES=false 时只留文字标签（纯文本模型不炸）', async () => {
  const fn = mkResolveMediaList({ SEND_IMAGES: false });
  const r = await fn([{ kind: 'image' }], 'private:9');
  assert.equal(r.parts.filter((p) => p.type === 'image').length, 0);
  assert.ok(r.parts.some((p) => p.type === 'text' && p.text === '[图片1]'));
  assert.equal(r.opts.blindTextOnly, false);
});

await okAsync('动图被转述（described）时不再塞 image part，且不吃字节配额', async () => {
  const fn = mkResolveMediaList({
    toModelMedia: async () => ({ described: true, description: '：一只猫跳了两下', note: '动图转述' }),
    MAX_MEDIA_BYTES: 1,
  });
  const r = await fn([{ kind: 'image' }], 'private:9');
  assert.equal(r.parts.filter((p) => p.type === 'image').length, 0);
  assert.ok(r.parts.some((p) => p.text === '[图片1]：一只猫跳了两下'));
});

await okAsync('解析本轮模型抛错：按看不见图处理，不影响出参', async () => {
  const logs = [];
  const fn = mkResolveMediaList({
    resolveSessionModel: () => { throw new Error('state 坏了'); },
    log: (m) => logs.push(m),
  });
  const r = await fn([{ kind: 'image' }], 'private:9');
  assert.equal(r.target, null);
  assert.ok(logs.some((m) => /解析本轮模型失败/.test(m)));
});

await okAsync('超过上限的项写「已跳过」且不取图', async () => {
  let calls = 0;
  const fn = mkResolveMediaList({
    MAX_MEDIA_COUNT: 1,
    fetchOneBotImage: async () => { calls += 1; return { buffer: Buffer.from('i') }; },
  });
  const r = await fn([{ kind: 'image' }, { kind: 'image' }], 'private:9');
  assert.equal(calls, 1);
  assert.ok(r.parts.some((p) => /超过单条上限 1，已跳过/.test(p.text || '')));
});

console.log('modelPickerSnapshot');

const mkSnapshot = (over = {}) => createModelPickerSnapshot({
  tierLoadSnapshot: over.tierLoadSnapshot || (() => new Map()),
  desktopPickerStatus: over.desktopPickerStatus || (() => null),
  providerLoadSnapshot: over.providerLoadSnapshot || (() => new Map()),
  resolveModelChain: over.resolveModelChain || (() => []),
  tierConcurrencyLimit: over.tierConcurrencyLimit || (() => 2),
  providerConcurrencyLimit: over.providerConcurrencyLimit || (() => 0),
  isTierBlocked: over.isTierBlocked || (() => false),
  TIER_CONCURRENCY_ACTIVE_MS: 60000,
  tierCapPenalty: over.tierCapPenalty || new Map(),
});

ok('桌面占用叠加进 inUse，并单独给出 desktopInUse', () => {
  const load = new Map([['p/m', 1]]);
  const fn = mkSnapshot({
    tierLoadSnapshot: () => load,
    desktopPickerStatus: () => ({ at: 1, ageMs: 5, pid: 9, inflight: { 'p/m': 2 } }),
    providerLoadSnapshot: (l) => new Map([['p', l.get('p/m') || 0]]),
    resolveModelChain: () => [{ provider: 'p', model: 'm' }],
    tierConcurrencyLimit: () => 4,
  });
  const r = fn();
  assert.equal(r.ok, true);
  assert.equal(r.activeMs, 60000);
  const t = r.tiers[0];
  assert.equal(t.tier, 'p/m');
  assert.equal(t.bridgeInUse, 1);
  assert.equal(t.desktopInUse, 2);
  assert.equal(t.inUse, 3);
  assert.equal(t.saturated, false);
  assert.equal(t.selectable, true);
});

ok('被封/满档/供应商满分别进 reason，selectable 才变 false', () => {
  const fn = mkSnapshot({
    tierLoadSnapshot: () => new Map([['p/m', 2]]),
    resolveModelChain: () => [{ provider: 'p', model: 'm' }],
    tierConcurrencyLimit: () => 2,
    providerConcurrencyLimit: () => 1,
    providerLoadSnapshot: () => new Map([['p', 5]]),
    isTierBlocked: () => true,
  });
  const t = fn().tiers[0];
  assert.equal(t.saturated, true);
  assert.equal(t.blocked, true);
  assert.equal(t.reason, 'blocked+tier-full+provider-full');
  assert.equal(t.selectable, false);
});

ok('惩罚未过期给 penaltyUntil，过期给 0', () => {
  const future = new Map([['p/m', { until: Date.now() + 60000 }]]);
  const past = new Map([['p/m', { until: Date.now() - 60000 }]]);
  const chain = () => [{ provider: 'p', model: 'm' }];
  const a = mkSnapshot({ tierCapPenalty: future, resolveModelChain: chain })();
  const b = mkSnapshot({ tierCapPenalty: past, resolveModelChain: chain })();
  assert.ok(a.tiers[0].penaltyUntil > Date.now());
  assert.equal(b.tiers[0].penaltyUntil, 0);
});

ok('某条链解析失败只少一项，不让整个快照炸', () => {
  const fn = mkSnapshot({
    resolveModelChain: (k) => {
      if (k === 'group:') throw new Error('链坏了');
      return [{ provider: 'q', model: 'n' }];
    },
  });
  const r = fn();
  assert.equal(r.ok, true);
  assert.ok(r.tiers.some((t) => t.tier === 'q/n'));
});

console.log('recordSentMessagesV2');

function mkRecord(over = {}) {
  const st = over.st ?? {
    recentMessages: over.recentMessages || [],
    begLicense: over.begLicense,
    begTimes: over.begTimes,
    wakeTurn: over.wakeTurn,
  };
  const calls = { ackVideo: [], ackMeme: [], saved: 0, recorded: [], day: [], logs: [] };
  const fn = createRecordSentMessagesV2({
    ackVideoJobNotices: (k) => calls.ackVideo.push(k),
    ackMemeJobNotices: (k) => calls.ackMeme.push(k),
    getSocialV2State: () => st,
    redactKnownTokensOnly: (s) => s.replace(/sk-\w+/g, '[密钥]'),
    saveSocialV2State: () => { calls.saved += 1; },
    cfg: over.cfg || { socialV2: { context: { recentLimit: 2 }, dayArchive: { enabled: false } } },
    FOOD_CFG: { begCooldownMs: 2 * 3600 * 1000 },
    aiSent: { record: (k, t, at) => calls.recorded.push({ k, t, at }) },
    log: (m) => calls.logs.push(m),
    countBegsToday: () => 3,
    describeCooldown: (ms) => `${ms / 3600000} 小时`,
    noteDayMessage: (k, payload, opts) => calls.day.push({ k, payload, opts }),
  });
  return { fn, st, calls };
}

ok('系统话登记指纹但不进上下文（防自激循环）', () => {
  const { fn, st, calls } = mkRecord({});
  fn('private:1', ['⚠️ 这段对话我记太多了，换个新本子']);
  assert.equal(st.recentMessages.length, 0);
  assert.equal(calls.recorded.length, 1, '指纹照登记');
  assert.equal(calls.saved, 1);
});

ok('普通话进上下文：isSelf=true / isOwner=false / messageId 转字符串', () => {
  const msgs = ['嗯，我在', '密钥 sk-abc 不能外传'];
  msgs.ids = [42, null];
  const { fn, st } = mkRecord({});
  fn('private:1', msgs);
  assert.equal(st.recentMessages.length, 2);
  const [a, b] = st.recentMessages;
  assert.equal(a.isSelf, true);
  assert.equal(a.isOwner, false);
  assert.equal(a.ownerLabel, '');
  assert.equal(a.messageId, '42');
  assert.equal(b.messageId, null);
  assert.equal(b.text, '密钥 [密钥] 不能外传', '出站前脱敏');
  assert.equal(a.time <= b.time, true);
});

ok('recentLimit 从尾部截断，只留最近 N 条', () => {
  const { fn, st } = mkRecord({ recentMessages: [{ sender: '我', text: '旧1' }, { sender: '我', text: '旧2' }] });
  fn('private:1', ['新1']);
  assert.equal(st.recentMessages.length, 2);
  assert.equal(st.recentMessages[1].text, '新1');
  assert.equal(st.recentMessages[0].text, '旧2');
});

ok('讨饭许可只用一次：logged 后不再记第二条冷却日志', () => {
  const begLicense = { used: 1, logged: false };
  const { fn, st, calls } = mkRecord({ begLicense });
  fn('private:1', ['给我点好吃的嘛']);
  assert.equal(st.begLicense.logged, true);
  assert.equal(st.begTimes.length, 1);
  assert.equal(calls.logs.filter((m) => /讨饭/.test(m)).length, 1);
  fn('private:1', ['再给点']);
  assert.equal(calls.logs.filter((m) => /讨饭/.test(m)).length, 1, '第二次不再记');
  assert.equal(st.begTimes.length, 1);
});

ok('wakeTurn.sent 累加本次条数；睡眠等待时间戳清零', () => {
  const { fn, st } = mkRecord({ wakeTurn: { sent: 2 }, st: null });
  st.wakeTurn = { sent: 2 };
  st.recentMessages = [];
  st.preSleepWaitSatisfiedAt = 123;
  st.preSleepWaitObservedAt = 456;
  st.preSleepWaitAccumMs = 789;
  fn('private:1', ['a', 'b', 'c']);
  assert.equal(st.wakeTurn.sent, 5);
  assert.equal(st.preSleepWaitSatisfiedAt, 0);
  assert.equal(st.preSleepWaitObservedAt, 0);
  assert.equal(st.preSleepWaitAccumMs, 0);
});

ok('systemNotice 标记透传进上下文条目', () => {
  const { fn, st } = mkRecord({});
  fn('private:1', ['【系统】登录态失效'], { systemNotice: true });
  assert.equal(st.recentMessages[0].systemNotice, true);
});

console.log(`\n✓ ${pass} 条断言全部通过`);