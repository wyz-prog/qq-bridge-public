#!/usr/bin/env node
/**
 * bridge-pure 的边界与图片格式补测（2026-12-12，为变异测试补的）。
 *
 * 为什么要有这个文件：`test-bridge-pure-split.mjs` 有 18 条断言，看着不少，
 * 但拿变异冒烟一量，12 个变异体里只杀死 2 个（16.7%）——说明它验的是"搬完没搬坏"，
 * 不是"这段逻辑对不对"。具体漏在三类地方：
 *   1) 越界边界：cur === chain.length、cur < 0、chain 为空；
 *   2) 阈值边界：健康分正好等于 recoverAbove、额度正好等于 quotaGuardRatio；
 *   3) 图片格式：只测了 PNG/GIF，JPEG 与 WebP（VP8X/VP8L/VP8）一行没测。
 * 这三类恰好是"运算符差一个等号"会改变行为的全部位置，也就是变异体最爱存活的地方。
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pure = await import(pathToFileURL(path.join(ROOT, 'src', 'bridge-pure.js')).href);
const { decideSmartSwitch, getImageDimensions, SMART_REGULATE_DEFAULTS } = pure;

let pass = 0;
const ok = (label, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`  ok   ${label}`); return; }
  console.error(`  FAIL ${label}${detail ? `　${detail}` : ''}`);
  process.exitCode = 1;
};

// ── 图片：JPEG ───────────────────────────────────────────────────────────
// 结构：[FFD8] [FFE0 len=16 + 12 字节填充] [FFC0 len=17 精度+高+宽 …]
const jpeg = (() => {
  const b = Buffer.alloc(48, 0);
  b[0] = 0xff; b[1] = 0xd8;                     // SOI
  b[2] = 0xff; b[3] = 0xe0;                     // APP0
  b.writeUInt16BE(16, 4);                       // 段长 16（含这两个字节）
  b[20] = 0xff; b[21] = 0xc0;                   // SOF0
  b.writeUInt16BE(17, 22);
  b[24] = 0x08;                                 // 精度
  b.writeUInt16BE(720, 25);                     // 高
  b.writeUInt16BE(1280, 27);                    // 宽
  return b;
})();
const jd = getImageDimensions(jpeg);
ok('JPEG 读出宽高', jd && jd.width === 1280 && jd.height === 720, JSON.stringify(jd));

// APP0 段必须按"段长"整段跳过（不是跳 2 字节）：把段长改大、SOF0 往后挪，仍要读对。
const jpegLongApp = (() => {
  const b = Buffer.alloc(64, 0);
  b[0] = 0xff; b[1] = 0xd8;
  b[2] = 0xff; b[3] = 0xe0;
  b.writeUInt16BE(32, 4);
  b[36] = 0xff; b[37] = 0xc0;
  b.writeUInt16BE(17, 38);
  b[40] = 0x08;
  b.writeUInt16BE(480, 41);
  b.writeUInt16BE(640, 43);
  return b;
})();
const jl = getImageDimensions(jpegLongApp);
ok('JPEG 按段长跳过 APP0（不是跳 2 字节）', jl && jl.width === 640 && jl.height === 480, JSON.stringify(jl));

// 段长 < 2 是坏文件：必须停手返回 null，不能继续按坏长度往后爬。
const jpegBadLen = (() => {
  const b = Buffer.alloc(48, 0);
  b[0] = 0xff; b[1] = 0xd8;
  b[2] = 0xff; b[3] = 0xe0;
  b.writeUInt16BE(1, 4);                        // 非法段长
  b[20] = 0xff; b[21] = 0xc0;
  b.writeUInt16BE(17, 22);
  b.writeUInt16BE(720, 25); b.writeUInt16BE(1280, 27);
  return b;
})();
ok('JPEG 段长非法 → null', getImageDimensions(jpegBadLen) === null);

// 首字节不是 FF 时不能当 JPEG 解析：否则一段二进制垃圾会被"猜"出宽高。
const notJpeg = Buffer.from(jpeg);
notJpeg[0] = 0x00;
ok('非 JPEG（首字节不是 FF）→ null', getImageDimensions(notJpeg) === null);
const notJpeg2 = Buffer.from(jpeg);
notJpeg2[1] = 0x00;
ok('非 JPEG（第二字节不是 D8）→ null', getImageDimensions(notJpeg2) === null);

// ── 图片：WebP 三种容器 ──────────────────────────────────────────────────
const riffHead = (fourcc, size = 40) => {
  const b = Buffer.alloc(size, 0);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(size - 8, 4);
  b.write('WEBP', 8, 'ascii');
  b.write(fourcc, 12, 'ascii');
  return b;
};
const vp8x = riffHead('VP8X', 40);
vp8x[24] = 0x03; vp8x[25] = 0x02; vp8x[26] = 0x01; // 宽 = 1+3+512+65536
vp8x[27] = 0x05; vp8x[28] = 0x00; vp8x[29] = 0x00; // 高 = 1+5
const vx = getImageDimensions(vp8x);
ok('WebP VP8X 读宽高', vx && vx.width === 1 + 3 + (2 << 8) + (1 << 16) && vx.height === 6, JSON.stringify(vx));

const vp8l = riffHead('VP8L', 40);
vp8l[20] = 0x2f;                                    // VP8L 签名
vp8l[21] = 0x34; vp8l[22] = 0x02;                   // 宽 = 1 + ((2&0x3f)<<8 | 0x34)
vp8l[23] = 0x10; vp8l[24] = 0x00;                   // 高 = 1 + ((0&0x0f)<<10 | 0x10<<2 | (2&0xc0)>>6)
const vl = getImageDimensions(vp8l);
ok('WebP VP8L 读宽高', vl && vl.width === 1 + ((2 << 8) | 0x34) && vl.height === 1 + (0x10 << 2), JSON.stringify(vl));

const vp8 = riffHead('VP8 ', 40);
vp8.writeUInt16LE(1000, 26);
vp8.writeUInt16LE(600, 28);
const v8 = getImageDimensions(vp8);
ok('WebP VP8 读宽高', v8 && v8.width === 1000 && v8.height === 600, JSON.stringify(v8));

// 只有 RIFF 没有 WEBP：不是 WebP，别硬解析。
const riffOnly = riffHead('VP8X', 40);
riffOnly.write('WAVE', 8, 'ascii');
ok('RIFF 但不是 WEBP → null', getImageDimensions(riffOnly) === null);
ok('太短的 buffer → null', getImageDimensions(Buffer.from([0xff, 0xd8, 0xff])) === null);

// ── decideSmartSwitch 的边界 ─────────────────────────────────────────────
const SC = { ...SMART_REGULATE_DEFAULTS, neverPaid: false, respectProtected: false };
const chain = [{ provider: 'a', model: 'm' }, { provider: 'b', model: 'n' }];

// cur === chain.length：越界，必须 null。注意当前档分要低于 avoidBelow，
// 否则"越界"和"当前档健康"两条路都会返回 null，差一个等号的变异体就杀不死。
ok('cur === chain.length → null', decideSmartSwitch({ chain, cur: chain.length, scoreOf: (i) => (i === 1 ? 90 : 50), cfg: SC }) === null);
ok('cur === -1 → null', decideSmartSwitch({ chain, cur: -1, scoreOf: (i) => (i === 1 ? 90 : 50), cfg: SC }) === null);
ok('空链 → null', decideSmartSwitch({ chain: [], cur: 0, scoreOf: () => 80, cfg: SC }) === null);
ok('enabled=false → null', decideSmartSwitch({ chain, cur: 0, scoreOf: () => 40, cfg: { ...SC, enabled: false } }) === null);
ok('mode=off → null', decideSmartSwitch({ chain, cur: 0, scoreOf: () => 40, cfg: { ...SC, mode: 'off' } }) === null);

// 当前档还健康（≥ avoidBelow）→ 不动
ok('当前档 ≥ avoidBelow 不跳', decideSmartSwitch({ chain, cur: 0, scoreOf: () => SC.avoidBelow, cfg: SC }) === null);

// 窗口未知（windowOf 返回 0）不能被当成"超窗"：0 表示没有数据，不是"窗口为 0ms"
const win0 = decideSmartSwitch({
  chain, cur: 0, need: 100, windowOf: () => 0,
  scoreOf: (i) => (i === 0 ? 50 : 90), cfg: SC,
});
ok('窗口无数据（0）不算超窗', win0 && win0.index === 1, JSON.stringify(win0));

// 窗口有数据但不够 → 跳过
ok('窗口不足 → 跳过', decideSmartSwitch({
  chain, cur: 0, need: 100, windowOf: () => 60,
  scoreOf: (i) => (i === 0 ? 50 : 90), cfg: SC,
}) === null);

// 阈值边界：候选分正好等于 recoverAbove → 允许（是 < 才拦，不是 <=）
const atRecover = decideSmartSwitch({
  chain, cur: 0, need: 0,
  scoreOf: (i) => (i === 0 ? 50 : SC.recoverAbove), cfg: SC,
});
ok('候选分 === recoverAbove 允许', atRecover && atRecover.index === 1, JSON.stringify(atRecover));

// 额度边界：正好等于 quotaGuardRatio 要按"打满"处理（≥）
const atGuard = decideSmartSwitch({
  chain, cur: 0, need: 0,
  scoreOf: (i) => (i === 0 ? 50 : 80), quotaOf: () => SC.quotaGuardRatio, cfg: SC,
});
ok('额度 === quotaGuardRatio 按打满扣分', atGuard === null, JSON.stringify(atGuard));

// 未观测档 + 额度用了一半 → 加分优先用，不是扣分
const exploreHalf = decideSmartSwitch({
  chain, cur: 0, need: 0, seenOf: () => false, quotaOf: () => 0.5,
  scoreOf: () => 50, cfg: SC,
});
ok('未观测档额度半用 → 探索分 + 加分', exploreHalf && exploreHalf.explored && exploreHalf.index === 1, JSON.stringify(exploreHalf));

// 额度"未知"（null）不能当成 0%：null 会被 JS 当 0 参与 <= 0.5 比较，
// 一旦少一个 && 判断，未观测档会凭空吃 5 分加分。所以要钉住分数本身，不只钉"选没选中"。
const exploreUnknownQuota = decideSmartSwitch({
  chain, cur: 0, need: 0, seenOf: () => false, quotaOf: () => null,
  scoreOf: () => 50, cfg: SC,
});
ok('额度未知不加分（分 = exploreScore）', exploreUnknownQuota && exploreUnknownQuota.to === SC.exploreScore, JSON.stringify(exploreUnknownQuota));

// quotaGuardRatio 配成 0（假值）时必须回退到 0.9，而不是"0 = 任何额度都算打满"。
// `(Number(x) || 0.9)` 这种写法就是为了兜这个；写错成 && 会把每个档都按打满扣 24 分。
const zeroRatio = decideSmartSwitch({
  chain, cur: 0, need: 0, quotaOf: () => 0.5, scoreOf: (i) => (i === 0 ? 50 : 80),
  cfg: { ...SC, quotaGuardRatio: 0 },
});
ok('quotaGuardRatio=0 回退 0.9（0.5 不算打满）', zeroRatio && zeroRatio.to === 85, JSON.stringify(zeroRatio));

// 探索分支（未观测档）也要吃额度罚分：代码里"已观测/未观测"两个分支各写了一份同样的额度判断，
// 只测其中一个分支，另一个分支的变异体就永远杀不死（126 行 vs 137 行就是这么漏的）。
ok('未观测档额度打满 → 罚分后不入选', decideSmartSwitch({
  chain, cur: 0, need: 0, seenOf: () => false, quotaOf: () => 0.95,
  scoreOf: () => 50, cfg: SC,
}) === null);

// 同上：ratio=0 的兜底在两个分支各有一份，探索分支也要单独测一遍。
ok('未观测档 quotaGuardRatio=0 也回退 0.9', (() => {
  const r = decideSmartSwitch({
    chain, cur: 0, need: 0, seenOf: () => false, quotaOf: () => 0.5,
    scoreOf: () => 50, cfg: { ...SC, quotaGuardRatio: 0 },
  });
  return r && r.explored && r.to === SC.exploreScore + 5;
})());

// ── 2026-12-14 变异补钉：stable 口径 5/11 剩下的五个运算符边界 ───────────────
// 共同点：正常路径完全一样，只有在「边界值 / 畸形输入」上才分得出真假。

ok('PNG 魔数必须四字节全对，不能只看前两个', getImageDimensions((() => {
  const b = Buffer.alloc(30); b[0] = 0x89; b[1] = 0x50; return b; // 后两字节是 0
})()) === null);

ok('JPEG：offset+9 正好等于长度时不进循环（否则会读出不存在的段）', getImageDimensions((() => {
  // 注意 <24 字节会被函数开头的守卫直接挡掉，所以这里必须凑够 24 字节：
  // 第一段 APP0 len=11 把 offset 推到 15，此时 15+9 正好等于 24 —— 原版退出循环。
  const b = Buffer.alloc(24);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; b[5] = 11;
  b[15] = 0xff; b[16] = 0xc0; b[18] = 2; // 末尾藏一个 SOF0，只有多跑一轮才读得到
  return b;
})()) === null);

ok('链里有 null 档不崩（跳过，而不是去读 null.provider）', (() => {
  try {
    const r = decideSmartSwitch({ chain: [{ provider: 'a', model: 'x' }, null], cur: 0, scoreOf: () => 40 });
    return r === null;
  } catch { return false; }
})());

ok('窗口正好等于 need 时不跳过（只有 w < need 才跳过）', (() => {
  const r = decideSmartSwitch({
    chain: [{ provider: 'a', model: 'x' }, { provider: 'b', model: 'y' }], cur: 0,
    scoreOf: (i) => (i === 0 ? 40 : 90), windowOf: () => 1000, need: 1000,
  });
  return r && r.index === 1;
})());

ok('低于 recoverAbove 就跳过，哪怕分差已经够（两个条件是"或"）', (() => {
  const r = decideSmartSwitch({
    chain: [{ provider: 'a', model: 'x' }, { provider: 'b', model: 'y' }], cur: 0,
    scoreOf: (i) => (i === 0 ? 40 : 70),
  });
  return r === null;
})());

console.log(`\n共 ${pass} 条通过${process.exitCode ? '（有失败）' : ''}`);