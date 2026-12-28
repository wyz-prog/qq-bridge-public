// 媒体归一化（体积 + 动图抽帧）的离线回归。
//
// 背景（2026-10-18 审计，见 docs/audits/AUDIT_2026-10-18_MEDIA_AND_WATERMARK.md）：
//   1. DSH 的 MCP 图片入口用正则校验 base64，实测 base64 ≥ 4,474,880 字符（原始字节 ≈3.20 MiB）
//      必抛 RangeError: Maximum call stack size exceeded → 工具结果降级成
//      `[image unavailable: image/gif; Maximum call stack size exceeded; …]`。
//      而桥接的抓取上限默认 8 MiB ⇒ 3.2–8 MiB 的图「桥接认为合法、DSH 必然拒绝」。
//   2. DSH 对 image/gif 一律归一化成单帧（sharp 只解 page 0），模型永远只看第一帧且不知道是动图。
//
// 本文件验证：格式/帧数探测、决策纯函数、以及（有 ffmpeg 时）真实的抽帧拼图与降采样。
// 不访问网络；ffmpeg 缺失时只跑纯函数部分并明确打印 SKIP。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  MEDIA_DEFAULTS,
  VIDEO_DEFAULTS,
  describeImage,
  normalizeImageForModel,
  planAnimation,
  planNormalization,
  resolveLabelFont,
  sniffImage,
  toModelVideo,
  transcodeVideoToGif
} from '../src/media-normalize.js';
import { resolveFfmpeg } from '../src/voice-core.js';
import { bridgeHarness } from './audit-bridge-harness.mjs';

let failures = 0;
let skipped = 0;
async function test(name, run) {
  try { await run(); console.log('PASS', name); }
  catch (error) {
    if (error?.skip) { skipped++; console.log('SKIP', name, '—', error.skip); return; }
    failures++; console.error('FAIL', name, '—', error?.stack ?? error);
  }
}
const skip = (why) => Object.assign(new Error(why), { skip: why });

// ── 固定夹具：手写的最小 GIF（1 帧 / 2 帧），不依赖 ffmpeg ──────────────────
// 注意 GCE 是 8 字节：21 F9 04 [packed] [delay 2] [tindex] [00 终结符]。
// 少写这个终结符会让子块链一路吞到下一个块，解析结果变成「0 帧」—— 手工夹具最容易踩的坑。
const GIF_HEAD = '47494638396101000100800000ffffff000000'; // GIF89a + 1×1 + 2 色 GCT
const GIF_FRAME = '21f9040100000000' + '2c0000000001000100000202440100'; // GCE + 图像描述符
const GIF_1 = Buffer.from(GIF_HEAD + GIF_FRAME + '3b', 'hex');
const GIF_2 = Buffer.from(GIF_HEAD + GIF_FRAME + GIF_FRAME + '3b', 'hex');
const PNG_1x1 = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');
// 审计 harness 的 FakeBot.getImage 固定回这一张 1×1 PNG（用于断言「原始字节没被重编码」）。
const FAKE_GATEWAY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3ioAAAAASUVORK5CYII=',
  'base64'
);

// 本机 ffmpeg 不在 PATH 上（桥接自带 /srv/qq-bridge\bin\ffmpeg.exe），探 PATH 会误判成「没装」，
// 白扔掉两条真实用例。走 resolveFfmpeg 走的那套候选，跟运行时用的是同一个二进制。
const FFMPEG = resolveFfmpeg({});
const hasFfmpeg = (() => {
  try {
    // resolveFfmpeg 找不到真二进制时会回落到 process.execPath（node.exe），
    // 全量并发跑时 probe 会拖成 spawnSync ETIMEDOUT，把「没装 ffmpeg 该跳过」误报成红。
    // 先认二进制名，再给短超时：不是 ffmpeg 就直接判定没有。
    if (!/^ffmpeg(\.exe)?$/i.test(path.basename(String(FFMPEG || '')))) return false;
    return spawnSync(FFMPEG, ['-version'], { stdio: 'ignore', timeout: 15000 }).status === 0;
  } catch { return false; }
})();

// ── 1. 格式/帧数探测（纯函数） ─────────────────────────────────────────────
await test('sniffImage 认出 PNG 并读取尺寸/透明通道', async () => {
  const info = sniffImage(PNG_1x1);
  assert.equal(info?.format, 'png');
  assert.equal(info.width, 1);
  assert.equal(info.height, 1);
  assert.equal(info.alpha, true);
  assert.equal(info.animated, false);
});

await test('sniffImage 数出 GIF 帧数（1 帧 / 2 帧）', async () => {
  assert.equal(sniffImage(GIF_1)?.frames, 1);
  assert.equal(sniffImage(GIF_1)?.animated, false);
  const two = sniffImage(GIF_2);
  assert.equal(two?.frames, 2, '两帧 GIF 必须数成 2 帧');
  assert.equal(two?.animated, true, '两帧 GIF 必须标记为动图');
  assert.equal(two?.format, 'gif');
});

await test('sniffImage 对未知/垃圾字节返回 null（不瞎猜）', async () => {
  assert.equal(sniffImage(Buffer.from('this is not an image at all')), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
  // 只有 SOI 没有 SOF 的伪 JPEG：认不出尺寸 ⇒ null（调用方据此走「保守拒绝」分支）
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0])), null);
});

await test('describeImage 摘要含帧数（日志与提示共用）', async () => {
  assert.match(describeImage(GIF_2), /动图 2 帧/);
  assert.match(describeImage(PNG_1x1), /png 1×1/);
});

// ── 2. 决策纯函数 ─────────────────────────────────────────────────────────
await test('planNormalization：小图原样放行（零额外延迟）', async () => {
  const info = { format: 'jpeg', width: 800, height: 600, frames: 1, durationMs: 0, animated: false, alpha: false };
  assert.equal(planNormalization(info, 120 * 1024, MEDIA_DEFAULTS), null);
});

await test('planNormalization：小图（32~639px）放大、极小占位（<32）与正常图原样（2026-12-11 下限下调到 32）', async () => {
  const mk = (w, h) => ({ format: 'jpeg', width: w, height: h, frames: 1, durationMs: 0, animated: false, alpha: false });
  // <32：纯占位图（1×1、16×16），原样放行不浪费 token
  assert.equal(planNormalization(mk(1, 1), 512, MEDIA_DEFAULTS), null, '1×1 占位原样');
  assert.equal(planNormalization(mk(16, 16), 1024, MEDIA_DEFAULTS), null, '16px 占位原样');
  // 32~639：此前被 200 下限挡住的小图，现在都要放大（含用户实测的 48×48 表情包）
  for (const [w, h] of [[32, 32], [48, 48], [78, 82], [96, 96], [150, 120], [199, 199], [500, 375]]) {
    const plan = planNormalization(mk(w, h), 30 * 1024, MEDIA_DEFAULTS);
    assert.equal(plan?.action, 'upscale', `${w}×${h} 应放大`);
    assert.ok(plan.targetEdge > Math.max(w, h), '目标长边大于原图');
  }
  // ≥640：正常图不受影响
  assert.equal(planNormalization(mk(640, 480), 120 * 1024, MEDIA_DEFAULTS), null, '640px 原样');
  assert.equal(planNormalization(mk(720, 720), 120 * 1024, MEDIA_DEFAULTS), null, '720px 原样');
});

await test('planNormalization：超字节或超长边 ⇒ shrink', async () => {
  const small = { format: 'jpeg', width: 800, height: 600, frames: 1, durationMs: 0, animated: false, alpha: false };
  assert.equal(planNormalization(small, 2 * 1024 * 1024, MEDIA_DEFAULTS)?.action, 'shrink');
  const big = { format: 'jpeg', width: 4000, height: 3000, frames: 1, durationMs: 0, animated: false, alpha: false };
  assert.equal(planNormalization(big, 300 * 1024, MEDIA_DEFAULTS)?.action, 'shrink', '长边超限也要压');
});

await test('planNormalization：动图 ⇒ animate（不论体积）', async () => {
  const info = { format: 'gif', width: 320, height: 300, frames: 48, durationMs: 4000, animated: true, alpha: true };
  assert.equal(planNormalization(info, 50 * 1024, MEDIA_DEFAULTS)?.action, 'animate');
});

await test('planNormalization：认不出格式且超大 ⇒ reject（不发注定被 DSH 丢掉的字节）', async () => {
  const plan = planNormalization(null, 4 * 1024 * 1024, MEDIA_DEFAULTS);
  assert.equal(plan?.action, 'reject');
});

await test('planNormalization：上限有硬顶（config 写再大也压到 DSH 炸栈线下沿）', async () => {
  const plan = planNormalization(null, 5 * 1024 * 1024, { maxModelBytes: 100 * 1024 * 1024 });
  assert.equal(plan?.action, 'reject');
  const huge = { format: 'jpeg', width: 9000, height: 9000, frames: 1, durationMs: 0, animated: false, alpha: false };
  assert.ok(planNormalization(huge, 9 * 1024 * 1024, { maxModelBytes: 100 * 1024 * 1024 }).maxBytes <= 3 * 1024 * 1024);
});

await test('planAnimation：48 帧/4s ⇒ 3×2、fps≈1.5', async () => {
  const layout = planAnimation({ frames: 48, durationMs: 4000 }, MEDIA_DEFAULTS);
  assert.equal(layout.cols, 3);
  assert.equal(layout.rows, 2);
  assert.equal(layout.sampleFrames, 6);
  assert.ok(Math.abs(layout.fps - 1.5) < 1e-6);
});

await test('planAnimation：帧数少于目标时全用（不填充垃圾格）', async () => {
  const layout = planAnimation({ frames: 3, durationMs: 300 }, MEDIA_DEFAULTS);
  assert.equal(layout.sampleFrames, 3);
  assert.equal(layout.cols * layout.rows, 3);
});

await test('planAnimation：时长未知时按每帧 100ms 估算（不会 fps=NaN）', async () => {
  const layout = planAnimation({ frames: 10, durationMs: 0 }, MEDIA_DEFAULTS);
  assert.ok(Number.isFinite(layout.fps) && layout.fps > 0, `fps=${layout.fps}`);
});

// ── 3. 主入口：不做多余的活 ────────────────────────────────────────────────
await test('normalizeImageForModel：小 PNG 原样返回（不 spawn ffmpeg、不改字节）', async () => {
  const out = await normalizeImageForModel(PNG_1x1, 'image/png', MEDIA_DEFAULTS);
  assert.equal(out.ok, true);
  assert.equal(out.buffer, PNG_1x1, '应当返回同一个 buffer 引用（零拷贝放行）');
  assert.equal(out.note, '');
});

await test('normalizeImageForModel：enabled=false 直接放行（应急开关）', async () => {
  const big = Buffer.concat([PNG_1x1, Buffer.alloc(2 * 1024 * 1024)]);
  const out = await normalizeImageForModel(big, 'image/png', { ...MEDIA_DEFAULTS, enabled: false });
  assert.equal(out.ok, true);
  assert.equal(out.buffer, big);
});

await test('normalizeImageForModel：压不动的垃圾字节 ⇒ ok:false 且给出原因', async () => {
  const junk = Buffer.alloc(4 * 1024 * 1024, 0x41); // 认不出格式 + 超过上限
  const out = await normalizeImageForModel(junk, 'image/jpeg', MEDIA_DEFAULTS);
  assert.equal(out.ok, false);
  assert.match(out.error, /上限|压不到/);
});

// ── 4. 真实 ffmpeg：抽帧拼图 / 降采样（没装 ffmpeg 就跳过） ─────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-media-test-'));
const ff = (args) => spawnSync(FFMPEG, ['-v', 'error', '-y', ...args], { stdio: 'ignore' });

await test('真实动图 → 抽帧拼图（单张 JPEG + 帧数说明）', async () => {
  if (!hasFfmpeg) throw skip('本机没有 ffmpeg');
  const gif = path.join(tmp, 'anim.gif');
  const made = ff(['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=10:duration=1', '-vf',
    'split[a][b];[a]palettegen[p];[b][p]paletteuse', gif]);
  if (made.status !== 0) throw skip('ffmpeg 生成夹具失败');
  const src = fs.readFileSync(gif);
  const info = sniffImage(src);
  assert.ok(info.frames >= 8, `应当识别出多帧，实际 ${info.frames}`);

  const out = await normalizeImageForModel(src, 'image/gif', { ...MEDIA_DEFAULTS, tmpDir: tmp });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.mimeType, 'image/jpeg', '拼图必须是模型能吃的单帧 JPEG');
  assert.equal(sniffImage(out.buffer)?.frames, 1, '拼图结果不能再是动图');
  assert.match(out.note, /动图 \d+ 帧/);
  assert.match(out.note, /网格/);
  const strip = sniffImage(out.buffer);
  assert.ok(strip.width > 160, `拼图应当比单帧宽（${strip.width}）`);
  assert.ok(out.buffer.length <= MEDIA_DEFAULTS.maxModelBytes);
});

await test('真实大图（3000×2000）→ 降采样到长边上限以内', async () => {
  if (!hasFfmpeg) throw skip('本机没有 ffmpeg');
  const jpg = path.join(tmp, 'big.jpg');
  const made = ff(['-f', 'lavfi', '-i', 'testsrc2=size=3000x2000:rate=1:duration=1', '-frames:v', '1', '-q:v', '2', jpg]);
  if (made.status !== 0) throw skip('ffmpeg 生成夹具失败');
  const src = fs.readFileSync(jpg);
  assert.ok(src.length > 200 * 1024, `夹具应当够大（${src.length}）`);

  const out = await normalizeImageForModel(src, 'image/jpeg', { ...MEDIA_DEFAULTS, tmpDir: tmp });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.mimeType, 'image/jpeg');
  const info = sniffImage(out.buffer);
  assert.ok(Math.max(info.width, info.height) <= MEDIA_DEFAULTS.maxLongEdge,
    `长边应 ≤ ${MEDIA_DEFAULTS.maxLongEdge}，实际 ${info.width}×${info.height}`);
  assert.ok(out.buffer.length <= MEDIA_DEFAULTS.maxModelBytes);
  assert.match(out.note, /→/);
});

await test('抽帧失败（ffmpeg 超时/不可用）也不崩：退回首帧 + 说明', async () => {
  // 注意：不能靠「把 ffmpegPath 指到不存在的文件」来模拟不可用 —— resolveFfmpeg 在候选路径
  // 都不存在时会回退到 PATH 里的 ffmpeg（这是语音功能就有的既定行为）。这里用 1ms 硬超时
  // 让调用必然失败，验证的是**失败路径的契约**：不抛异常、小图按原样提供、note 说清原因。
  const out = await normalizeImageForModel(GIF_2, 'image/gif', {
    ...MEDIA_DEFAULTS, tmpDir: tmp, timeoutMs: 1
  });
  assert.equal(out.ok, true);
  assert.equal(out.buffer, GIF_2, '压不动时小图按原样提供（不阻断对话）');
  // 断言按**语义**写，不锁死具体措辞：note 必须交代「只有第一帧」和「为什么降级」。
  // （2026-10-31 改：文案从「只提供首帧」改成「这里只有**第一帧**」，旧断言只认前者就误报了）
  assert.match(out.note, /(第一帧|首帧)/, 'note 必须说清只给了第一帧');
  assert.match(out.note, /抽帧拼图不可用/, 'note 必须说清降级原因');
});

// ── 5. 桥接集成：出图出口会归一化，收藏表情仍拿原始字节 ────────────────────
await test('桥接 fetchMediaData 走归一化，且拿得到 mimeType/data', async () => {
  const h = await bridgeHarness();
  try {
    const out = await h.fetchMediaData([{ kind: 'image', file: 'fixture.png' }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].mimeType, 'image/png');
    assert.ok(out[0].data && out[0].data.length > 0);
  } finally { await h.close(); }
});

// 2026-11-17：resolveMediaList 出口加了「看不见图的档给像素网格/转述」的收口，
// 旧断言「任何档都出 image part」已与现行策略相反（收不下原图的档塞图会被 DSH 拒掉整轮）。
// 现在拆成两条契约：能直读图的档必须拿到原图；看不见的档绝不能拿到 image part。
await test('桥接 resolveMediaList（一代内联）：能直读图的档拿到 image part', async () => {
  const h = await bridgeHarness({
    config: {
      dsh: { authToken: 'fixture-only', provider: 'hfapi', model: 'hy3' },
      socialV2: { media: { imageDescribe: { enabled: true, strategy: 'auto', visionCapable: ['hfapi/hy3'] } } }
    }
  });
  try {
    const parts = await h.resolveMediaList([{ kind: 'image', file: 'fixture.png' }]);
    const image = parts.find((p) => p.type === 'image');
    assert.ok(image, `能直读图的档应当拿到 image part，实际 ${JSON.stringify(parts.map((p) => p.type))}${parts.filter((p) => p.type === 'text').map((p) => p.text).join(' | ')}`);
    assert.equal(image.mediaType, 'image/png');
  } finally { await h.close(); }
});

await test('桥接 resolveMediaList：链档有实测识图入口 → 原图直给，不转述', async () => {
  // 2026-11-29 老大定调「不能让他真看到图嘛」：聊天档自己的 <provider>-vision 孪生
  // （probe-vision 实测 ✅）能收原图时，必须把原图直接给模型，不再先转成文字描述。
  const h = await bridgeHarness({
    config: {
      dsh: { authToken: 'fixture-only', provider: 'our-free-model', model: 'kilo-auto/free' },
      socialV2: {
        media: {
          visionWrapper: { enabled: true, routeSuffix: '-vision' },
          imageDescribe: {
            enabled: true, strategy: 'auto', visionCapable: [],
            visionTwinsProven: ['our-free-model-vision/kilo-auto/free']
          }
        }
      }
    }
  });
  try {
    const parts = await h.resolveMediaList([{ kind: 'image', file: 'fixture.png' }]);
    const image = parts.find((p) => p.type === 'image');
    assert.ok(image, `有实测识图入口应当拿到原图，实际 ${JSON.stringify(parts.map((p) => p.type))}`);
    assert.equal(parts.some((p) => p.type === 'text' && /转述/.test(p.text)), false, '能真看图时不该再给文字转述');
  } finally { await h.close(); }
});

await test('桥接 resolveMediaList：看不见图的档绝不塞 image part，也不静默丢图', async () => {
  // 反向契约（2026-11-17）：默认档 deepseek-flash 不在 visionCapable 白名单、也收不下原图，
  // 一旦产物里带 image part，DSH 会以模态不符拒掉整轮 prompt —— 连文字都回不来。
  const h = await bridgeHarness();
  try {
    const parts = await h.resolveMediaList([{ kind: 'image', file: 'fixture.png' }]);
    assert.equal(parts.some((p) => p.type === 'image'), false, '看不见图的档不应收到 image part');
    assert.ok(parts.some((p) => p.type === 'text' && /图片1/.test(p.text)), `至少要留下这条媒体的说明，不能静默丢图：${JSON.stringify(parts)}`);
  } finally { await h.close(); }
});

await test('fetchOneBotImage 仍返回**原始字节**（收藏表情不能被降采样/拼图）', async () => {
  const h = await bridgeHarness();
  try {
    const raw = await h.fetchOneBotImage({ kind: 'image', file: 'fixture.png' });
    assert.ok(raw?.buffer);
    // FakeBot.getImage 回的 1×1 PNG 原样返回：字节完全一致即证明没经过归一化重编码
    assert.equal(raw.buffer.length, FAKE_GATEWAY_PNG.length);
    assert.deepEqual(raw.buffer, FAKE_GATEWAY_PNG);
  } finally { await h.close(); }
});

// ── 6. 视频通道：动图 → MP4（video_url）、MP4 → GIF（画动图） ────────────────
// 这两条是 2026-11-14 新开的链路，各自有一个吃过大亏的细节，必须锁住：
//   a) 短动图不能按 12fps 抽帧 —— 0.18s/9 帧会被抽成 2 帧，动作直接没了；
//   b) crf 起点不能往回降 —— crf 32 时「猫猫探头」被模型判成「画面基本静止」。
await test('VIDEO_DEFAULTS 不变量：crf 起点不高于 24（画质优先于体积）', async () => {
  assert.ok(Array.isArray(VIDEO_DEFAULTS.crfLadder) && VIDEO_DEFAULTS.crfLadder.length >= 2);
  assert.ok(VIDEO_DEFAULTS.crfLadder[0] <= 24,
    `crf 起点被调糊了（${VIDEO_DEFAULTS.crfLadder[0]}）：实测 crf>28 时小幅动作会被模型看成静止`);
  // 梯度必须单调递增：越小越清楚，下探才有意义
  for (let i = 1; i < VIDEO_DEFAULTS.crfLadder.length; i += 1) {
    assert.ok(VIDEO_DEFAULTS.crfLadder[i] > VIDEO_DEFAULTS.crfLadder[i - 1], 'crf 梯子必须递增');
  }
});

await test('非动图不走视频通道（ok=false，交给静图路径）', async () => {
  const out = await toModelVideo(FAKE_GATEWAY_PNG, sniffImage(FAKE_GATEWAY_PNG), { tmpDir: tmp });
  assert.equal(out.ok, false);
  assert.match(out.error, /不是动图/);
});

await test('短动图（0.18s/9 帧/50fps）按**源帧率**转码，不被 12fps 抽没', async () => {
  if (!hasFfmpeg) throw skip('本机没有 ffmpeg');
  const gif = path.join(tmp, 'short.gif');
  const made = ff(['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=50:duration=0.18', '-vf',
    'split[a][b];[a]palettegen[p];[b][p]paletteuse', gif]);
  if (made.status !== 0) throw skip('ffmpeg 生成夹具失败');
  const src = fs.readFileSync(gif);
  const info = sniffImage(src);
  assert.ok(info.animated && info.frames <= 40, `夹具应是短动图，实际 ${info.frames} 帧`);

  const out = await toModelVideo(src, info, { ...VIDEO_DEFAULTS, tmpDir: tmp });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.mimeType, 'video/mp4');
  // MP4 的 ftyp 盒在第 5~8 字节，能证明这真是一段视频而不是改名的 GIF
  assert.equal(out.buffer.toString('ascii', 4, 8), 'ftyp');
  assert.equal(out.transcoded, true);
  const fps = Number((out.note.match(/(\d+)fps/) || [])[1]);
  assert.ok(fps >= 25, `短动图应保留源帧率（约 50fps），实际 note=${out.note}`);
  assert.ok(out.buffer.length <= MEDIA_DEFAULTS.maxModelBytes, `体积应在上限内：${out.buffer.length}`);
});

await test('长动图（60 帧）按 opts.fps 采，不原样carry全部帧', async () => {
  if (!hasFfmpeg) throw skip('本机没有 ffmpeg');
  const gif = path.join(tmp, 'long.gif');
  const made = ff(['-f', 'lavfi', '-i', 'testsrc2=size=200x150:rate=15:duration=4', '-vf',
    'split[a][b];[a]palettegen[p];[b][p]paletteuse', gif]);
  if (made.status !== 0) throw skip('ffmpeg 生成夹具失败');
  const src = fs.readFileSync(gif);
  const info = sniffImage(src);
  assert.ok(info.frames > 40, `夹具应超过 40 帧，实际 ${info.frames}`);

  const out = await toModelVideo(src, info, { ...VIDEO_DEFAULTS, fps: 8, tmpDir: tmp });
  assert.equal(out.ok, true, out.error);
  const fps = Number((out.note.match(/(\d+)fps/) || [])[1]);
  assert.equal(fps, 8, `长动图应吃 opts.fps=8，实际 ${out.note}`);
});

await test('超过体积上限时沿 crf 梯度下探，最终仍产出可用的 MP4', async () => {
  if (!hasFfmpeg) throw skip('本机没有 ffmpeg');
  // 噪点源最难压：随机噪声几乎不可压缩，最容易把 crf 24 顶到上限之外
  const gif = path.join(tmp, 'noise.gif');
  const made = ff(['-f', 'lavfi', '-i', 'nullsrc=size=640x480:rate=20:duration=2', '-vf',
    'geq=random(1)*255:128:128,split[a][b];[a]palettegen[p];[b][p]paletteuse', gif]);
  if (made.status !== 0) throw skip('ffmpeg 生成噪点夹具失败');
  const src = fs.readFileSync(gif);
  const info = sniffImage(src);
  // 上限取最小值 64KiB：噪点 2 秒必然超，逼它走完梯子
  const out = await toModelVideo(src, info, { ...VIDEO_DEFAULTS, maxModelBytes: 64 * 1024, tmpDir: tmp });
  if (!out.ok) {
    // 走完三档仍超限是合法结论（调用方会退回首帧），但不能是「没试」或崩溃
    assert.match(out.error, /转码不可用/, `失败原因应说清是体积，实际 ${out.error}`);
    return;
  }
  assert.ok(out.buffer.length <= 64 * 1024, `应当压到上限内，实际 ${(out.buffer.length / 1024).toFixed(0)}KB`);
  assert.equal(out.buffer.toString('ascii', 4, 8), 'ftyp');
});

await test('MP4 → GIF：产出真动图（多帧）、可循环、体积在上限内', async () => {
  if (!hasFfmpeg) throw skip('本机没有 ffmpeg');
  const mp4 = path.join(tmp, 'gen.mp4');
  const made = ff(['-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24:duration=5',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p', mp4]);
  if (made.status !== 0) throw skip('ffmpeg 生成 MP4 夹具失败');

  const out = await transcodeVideoToGif(fs.readFileSync(mp4), { maxWidth: 480, fps: 12, maxSeconds: 6, maxBytes: 6 * 1024 * 1024, tmpDir: tmp });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.mimeType, 'image/gif');
  const info = sniffImage(out.buffer);
  assert.equal(info.format, 'gif');
  assert.ok(info.animated, '必须是多帧动图（QQ 才会自动循环播）');
  assert.ok(info.frames >= 40, `5s×12fps 应约 60 帧，实际 ${info.frames}`);
  assert.ok(Math.max(info.width, info.height) <= 480, `宽度应 ≤480，实际 ${info.width}`);
  assert.ok(out.buffer.length <= 6 * 1024 * 1024, `体积应在上限内：${(out.buffer.length / 1024).toFixed(0)}KB`);
  assert.match(out.note, /GIF \d+KB/);
});

await test('MP4 → GIF 遇到垃圾字节不崩，返回可读错误', async () => {
  if (!hasFfmpeg) throw skip('本机没有 ffmpeg');
  const out = await transcodeVideoToGif(Buffer.alloc(4096, 0x42), { tmpDir: tmp });
  assert.equal(out.ok, false);
  assert.match(out.error, /转 GIF 失败/);
});

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${failures ? 'FAILED' : 'ALL PASS'}  failures=${failures} skipped=${skipped}`);
// 【2026-10-31 修】原来只在失败时 process.exit，成功路径靠事件循环自己散场；
// 但 harness 会留下未关闭的句柄（SQLite / 定时器），结果「测试全过但进程不退出」，
// 被外部超时 SIGTERM 掉，看起来像失败。这里显式退出，并把残留句柄打出来便于追。
const leftover = [...new Set(process.getActiveResourcesInfo?.() ?? [])].filter((r) => r !== 'TTYWrap');
if (leftover.length) console.log(`（残留句柄：${leftover.join(', ')} — 显式退出）`);
process.exit(failures > 0 ? 1 : 0);
