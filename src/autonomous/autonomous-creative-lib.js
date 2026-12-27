// 创作回路（2026-12-10）：让「画画 / 唱歌」进自主动作池，产出落 playground，走同一套审计链。
//
// 为什么这样设计：
//   本机创作能力齐备——pollinations 免费出图（make-avatar.mjs 有现成 URL 构造）、
//   RVC 点歌（D:/RVC/sing_on_demand.py）。但 autonomy 侧只放行 write_playground，
//   创作能力没接进决策池。这一层把 draw/sing 变成两类一等动作：
//     · 素材来自 pickTheme 的真实主题（无源诚实留空，绝不编造）
//     · 执行器可注入（fetch / runCmd），默认 dryRun 只写创作委托单，不烧 GPU/token
//     · 默认 enabled=false：显式开才进池，沙箱先验
//
// 铁律：
//   1. 顶层零副作用、零网络：import 不读盘、不跑模型；所有动作走可注入执行器。
//   2. 主题不编造：creativeTheme 只转发 pickTheme 的真实源，无源返回 null。
//   3. 默认 dryRun：真出图/真点歌必须显式关掉 dryRun，且执行器由调用方注入。
//   4. 产出目标一律在 playground 内（相对路径拼接），不碰受保护目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { absPathJoin as absPath, clampNumLoose as clampNum } from '../shared-utils.js';
import { pickTheme, renderNoteBody as _renderNoteBody } from './autonomous-interest-lib.js';
import { localDay } from '../memory/memory-validity-lib.js';

export const CREATIVE_ACTIONS = Object.freeze(['draw', 'sing']);

export const CREATIVE_DEFAULTS = Object.freeze({
  enabled: false,            // 默认关：沙箱先验
  dryRun: true,              // 默认只写委托单，不真烧资源
  maxPerDay: 2,
  file: 'state/autonomous/creative-ledger.json',
  draw: Object.freeze({
    enabled: false,
    // 2026-12-10：pollinations 免费额度耗尽（402 FREE_LIMIT），切回本机 Agnes 账号池。
    // endpoint 仅作展示/判据锚点，真跑走注入的 imageGenImpl（POST 账号池），不再是 GET 拼 prompt。
    endpoint: 'https://api.agnes-ai.cn/v1',
    maxChars: 80,
    agnes: Object.freeze({ model: 'agnes-image-2.5-flash', size: '1K' })
  }),
  sing: Object.freeze({
    enabled: false,
    library: 'D:/RVC/songs/library.json',
    script: 'D:/RVC/sing_on_demand.py'
  })
});

function clampInt(v, def, min, max) {
  return Math.floor(clampNum(v, def, min, max));
}

export function resolveCreativeConfig(cfg = {}) {
  const raw = cfg?.autonomous?.creative;
  if (raw === false) return { ...CREATIVE_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = CREATIVE_DEFAULTS;
  const draw = r.draw && typeof r.draw === 'object' ? r.draw : {};
  const sing = r.sing && typeof r.sing === 'object' ? r.sing : {};
  const agnes = draw.agnes && typeof draw.agnes === 'object' ? draw.agnes : {};
  return {
    enabled: r.enabled === true,
    dryRun: r.dryRun !== false,
    maxPerDay: clampInt(r.maxPerDay, d.maxPerDay, 1, 20),
    file: typeof r.file === 'string' && r.file.trim() ? r.file.trim() : d.file,
    draw: {
      enabled: draw.enabled === true,
      endpoint: typeof draw.endpoint === 'string' && draw.endpoint.trim() ? draw.endpoint.trim() : d.draw.endpoint,
      maxChars: clampInt(draw.maxChars, d.draw.maxChars, 10, 300),
      agnes: {
        model: typeof agnes.model === 'string' && agnes.model.trim() ? agnes.model.trim() : d.draw.agnes.model,
        size: ['1K', '2K', '3K', '4K'].includes(agnes.size) ? agnes.size : d.draw.agnes.size
      }
    },
    sing: {
      enabled: sing.enabled === true,
      library: typeof sing.library === 'string' && sing.library.trim() ? sing.library.trim() : d.sing.library,
      script: typeof sing.script === 'string' && sing.script.trim() ? sing.script.trim() : d.sing.script
    }
  };
}

/** 创作素材：只转发 pickTheme 的真实主题；无源返回 null，绝不现场编主题。 */
export function creativeTheme({ root = '', cfg = {}, at = Date.now(), fsImpl = fs } = {}) {
  const t = pickTheme(root, cfg, fsImpl, { at });
  if (!t || !t.text) return null;
  return { text: t.text, source: t.source, hits: t.hits };
}

/** 可用创作动作：默认空（没显式开 creative 就一个都不派）。 */
export function creativeActions(cfg = {}) {
  const c = resolveCreativeConfig(cfg);
  if (!c.enabled) return [];
  const list = [];
  if (c.draw.enabled) list.push('draw');
  if (c.sing.enabled) list.push('sing');
  return list;
}

function readLedger({ root, cfg, fsImpl }) {
  let obj;
  try { obj = JSON.parse(fsImpl.readFileSync(absPath(root, resolveCreativeConfig(cfg).file), 'utf8')); } catch { return []; }
  const list = Array.isArray(obj) ? obj : (Array.isArray(obj?.items) ? obj.items : []);
  return list.filter((x) => x && typeof x === 'object' && Number.isFinite(Number(x.at)));
}

function writeLedger(items, { root, cfg, fsImpl }) {
  const file = absPath(root, resolveCreativeConfig(cfg).file);
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fsImpl.writeFileSync(tmp, JSON.stringify({ version: 1, items: items.slice(-200) }, null, 2), 'utf8');
    fsImpl.renameSync(tmp, file);
    return { ok: true, file };
  } catch (e) {
    return { ok: false, reason: 'write-failed:' + String(e?.message ?? e).slice(0, 80) };
  }
}

/** 创作频次闸门：每天最多 maxPerDay 次，两个动作合并计数。 */
export function creativeGate({ root = '', cfg = {}, at = Date.now(), fsImpl = fs } = {}) {
  const c = resolveCreativeConfig(cfg);
  if (!c.enabled) return { allow: false, reason: 'disabled' };
  if (!creativeActions(cfg).length) return { allow: false, reason: 'no-creative-action' };
  const now = Number(at);
  const atMs = Number.isFinite(now) ? now : Date.now();
  const today = localDay(atMs);
  const n = readLedger({ root, cfg, fsImpl }).filter((x) => localDay(Number(x.at)) === today).length;
  if (n >= c.maxPerDay) return { allow: false, reason: 'daily-limit', count: n };
  return { allow: true, reason: 'ok', count: n };
}

/** 读真实歌库（存在才读，坏文件返回空，绝不编造曲目）。 */
export function readSongLibrary({ cfg = {}, fsImpl = fs } = {}) {
  const c = resolveCreativeConfig(cfg);
  try {
    const j = JSON.parse(fsImpl.readFileSync(c.sing.library, 'utf8'));
    const arr = Array.isArray(j) ? j : (Array.isArray(j?.songs) ? j.songs : []);
    return arr.filter((s) => s && typeof s === 'object' && String(s.title ?? s.name ?? '').trim())
      .map((s) => ({ title: String(s.name ?? s.title ?? '').trim(), file: String(s.file ?? s.path ?? '') }));
  } catch { return []; }
}

/**
 * 生成创作意图：目标一律落 playground 内；draw 带 prompt，sing 带曲目。
 * 主题无源时 prompt/曲目留空，由 executor 写「诚实留空」的委托单。
 */
export function planCreative({
  action = 'draw', theme = null, at = Date.now(), cfg = {}, root = '',
  playground = null, fsImpl = fs
} = {}) {
  const c = resolveCreativeConfig(cfg);
  const a = String(action ?? '');
  if (!CREATIVE_ACTIONS.includes(a)) return { ok: false, reason: 'action-not-creative:' + a };
  if (!c.enabled) return { ok: false, reason: 'disabled' };
  const base = playground ? absPath(root, playground) : absPath(root, 'playground');
  const ts = Number(at) || Date.now();
  const text = String(theme?.text ?? '').trim();
  if (a === 'draw') {
    return {
      ok: true,
      action: 'draw',
      target: path.join(base, `draw-${ts}.png`),
      prompt: text.slice(0, c.draw.maxChars),
      theme: text || null,
      // Agnes 走 POST 账号池：这里只给端点锚点，不再把 prompt 拼进 GET URL。
      requestUrl: text ? c.draw.endpoint : null,
      dryRun: c.dryRun
    };
  }
  const songs = readSongLibrary({ cfg, fsImpl });
  const song = songs.length ? songs[Math.abs(ts) % songs.length] : null;
  return {
    ok: true,
    action: 'sing',
    // 目标是音频不是便签：执行器真跑完会把 mp3/wav 写到这个路径（扩展名按实际产物再对齐）。
    target: path.join(base, `sing-${ts}.mp3`),
    song: song ? song.title : null,
    theme: text || null,
    script: c.sing.script,
    dryRun: c.dryRun
  };
}

/**
 * 创作委托单正文：dryRun 时落这个，等她/老大点头再真跑。
 * 用 renderNoteBody 的诚实口径——无主题就写「无兴趣源」，不编造。
 */
export function renderCreativeOrder(plan = {}, { at = Date.now() } = {}) {
  const lines = [
    '# 创作委托单',
    '',
    `- 时间：${new Date(at).toISOString()}`,
    `- 类型：${plan.action === 'sing' ? '唱歌' : '画画'}`,
    `- 模式：${plan.dryRun ? '沙箱草稿（未真跑）' : '实跑'}`,
    `- 素材主题：${plan.theme || '无兴趣源（诚实留空，不编造主题）'}`
  ];
  if (plan.action === 'draw') lines.push(`- 出图提示词：${plan.prompt || '(无)'}`);
  if (plan.action === 'sing') lines.push(`- 曲目：${plan.song || '(歌库为空，未点歌)'}`);
  lines.push('', '> 这是自主决策池产出的创作意图，产出物与本单同目录；实跑需显式关掉 dryRun。');
  return lines.join('\n') + '\n';
}

/** 按 magic bytes 识别图片真实格式，返回小写扩展名（不含点）；认不出返回 null。 */
export function sniffImageFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  const head6 = buf.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** 只替换路径末尾的扩展名；没有扩展名则追加。 */
function withImageExt(target, ext) {
  return target.replace(/\.[^./\\]+$/, '') + '.' + ext;
}

/**
 * 执行器工厂：draw/sing 各一个，形状与 DEFAULT_EXECUTORS 对齐，交给 executeAction 走审计链。
 * fetchImpl / runCmd 可注入；默认实现只在非 dryRun 且注入了能力时才真跑。
 */
export function createCreativeExecutors({
  cfg = {}, root = '', playground = null, fetchImpl = null, runCmd = null,
  imageGenImpl = null, fsImpl = fs, writeBytes = null, log = () => {}
} = {}) {
  const c = resolveCreativeConfig(cfg);
  const base = playground ? absPath(root, playground) : absPath(root, 'playground');
  // 2026-12-14：playground 的 ACL 是「DSH-Away 全控、主账户只读」，主进程直接 writeFileSync
  // 一律 EPERM。调用方（a2-exec 隔离模式）可以注入一个走 DSH-Away 的写盘钩子；
  // 没注入就退回本地直写（非隔离部署、单测环境）。
  const writeBin = typeof writeBytes === 'function'
    ? (target, buf) => writeBytes(target, buf)
    : (target, buf) => {
      fsImpl.mkdirSync(path.dirname(target), { recursive: true });
      fsImpl.writeFileSync(target, buf);
      return { ok: true };
    };
  const writeText = (target, body) => {
    fsImpl.mkdirSync(path.dirname(target), { recursive: true });
    fsImpl.writeFileSync(target, body, 'utf8');
    return { target, meta: { bytes: Buffer.byteLength(body, 'utf8'), dryRun: true } };
  };
  return {
    async draw({ intent = {}, at = Date.now() } = {}) {
      const text = String(intent.content ?? intent.prompt ?? '').trim();
      const rawTarget = String(intent.target ?? path.join(base, `draw-${at}.png`));
      const hasGen = typeof imageGenImpl === 'function' || typeof fetchImpl === 'function';
      if (c.dryRun || !hasGen || !text) {
        return writeText(rawTarget.replace(/\.(png|jpe?g|gif|webp)$/i, '.md'), renderCreativeOrder({
          action: 'draw', theme: text || null, prompt: text, dryRun: true
        }, { at }));
      }
      let buf;
      let extraMeta = {};
      if (typeof imageGenImpl === 'function') {
        // 主路径：Agnes 账号池 POST（与 QQ 生图同源），密钥不出桥接侧 lib。
        const made = await imageGenImpl(text.slice(0, c.draw.maxChars), { at, cfg: c });
        if (!made || !Buffer.isBuffer(made.buffer) || !made.buffer.length) throw new Error('Agnes 出图未返回图片字节');
        buf = made.buffer;
        extraMeta = made.meta && typeof made.meta === 'object' ? made.meta : {};
      } else {
        // 兼容回退：老的 GET 端点（仅在调用方只注入了 fetchImpl 时走，不新增第三方免费额度依赖）。
        const url = c.draw.endpoint + encodeURIComponent(text.slice(0, c.draw.maxChars));
        const res = await fetchImpl(url);
        if (!res || res.ok === false) throw new Error('出图请求失败');
        buf = Buffer.from(await res.arrayBuffer());
        extraMeta = { url };
      }
      // 按真实字节流修正扩展名：provider 的 meta.format 只作兜底，magic bytes 为准。
      // 智谱返回 JPEG（ffd8ff）→ .jpg；Agnes/魔搭返回 PNG → .png；认不出则保留原扩展名。
      const declared = String(extraMeta.format ?? '').toLowerCase();
      const fmt = sniffImageFormat(buf) || (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(declared) ? declared : null);
      const ext = fmt === 'jpeg' ? 'jpg' : fmt;
      const target = ext ? withImageExt(rawTarget, ext) : rawTarget;
      writeBin(target, buf);
      return { target, meta: { bytes: buf.length, dryRun: false, ...extraMeta, format: ext ?? 'unknown' } };
    },
    async sing({ intent = {}, at = Date.now() } = {}) {
      const target = String(intent.target ?? path.join(base, `sing-${at}.mp3`));
      const song = String(intent.song ?? intent.content ?? '').trim();
      if (c.dryRun || typeof runCmd !== 'function' || !song) {
        return writeText(target.replace(/\.(mp3|wav|m4a|flac)$/i, '.md'), renderCreativeOrder({
          action: 'sing', theme: null, song: song || null, dryRun: true
        }, { at }));
      }
      // 2026-12-14：唱歌脚本要 GPU，只能在主进程跑；它的输出目录也必须主进程可写，
      // 而 playground 对主账户只读。所以先唱进系统临时目录，产出音频再交给写盘钩子搬走。
      //
      // 2026-12-14 下午：这台机终于能上卡了。真凶不是显卡/驱动/CUDA，是 cuFFT 坏了
      // （RTX 4050 + 驱动 621.47 + torch 2.7.1+cu118，任何尺寸的 torch.fft 都直接
      // 0xC0000005 访问冲突，卷积/矩阵乘全正常）。RVC 的 RMVPE 音高提取内部走
      // torch.stft，所以把音高放回 CPU 算（D:/RVC/infer/vc/pipeline.py），UVR 分离
      // 按 cuda+half 跑——实测 30 秒歌 GPU 峰值利用率 100%、整条 76 秒（纯 CPU 105 秒）。
      // RVC、UVR 都是独立进程，跑完即退、显存自动归还，不常驻占卡。
      const outDir = fsImpl.mkdtempSync(path.join(os.tmpdir(), 'a2-sing-'));
      let out;
      try {
        out = await runCmd(c.sing.script, ['--song', song, '--seconds', '60', '--out-dir', outDir, '--gpu']);
      } finally {
        // 失败也要清临时目录，别把几 MB 的中间音频留在 C 盘
        setTimeout(() => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ } }, 0);
      }
      const made = (fsImpl.readdirSync(outDir) || []).find((f) => /\.(mp3|wav|m4a|flac)$/i.test(f));
      if (!made) throw new Error('唱歌脚本跑完但没有产出音频文件');
      const buf = fsImpl.readFileSync(path.join(outDir, made));
      // 目标扩展名跟实际产物对齐：计划里写的是 .mp3，脚本给的是 .wav 就改成 .wav
      const realTarget = withImageExt(target, path.extname(made).slice(1).toLowerCase());
      writeBin(realTarget, buf);
      return { target: realTarget, meta: { dryRun: false, bytes: buf.length, file: made, output: String(out ?? '').slice(0, 160) } };
    }
  };
}

export function recordCreative({ root = '', cfg = {}, plan = {}, at = Date.now(), fsImpl = fs } = {}) {
  try {
    const items = readLedger({ root, cfg, fsImpl });
    items.push({ at: Number(at) || Date.now(), action: plan.action ?? '', target: plan.target ?? '', dryRun: plan.dryRun !== false });
    const w = writeLedger(items, { root, cfg, fsImpl });
    return w.ok ? { ok: true, count: items.length } : w;
  } catch (e) {
    return { ok: false, reason: 'error:' + String(e?.message ?? e).slice(0, 100) };
  }
}

/**
 * 执行成功后把账本里本次创作的 target 改成实际落盘路径。
 * 计划阶段按默认 provider 生成 .png；若实际走智谱并降级为 .jpg，账本需跟着修订，
 * 否则历史里会出现「记录 .png、磁盘只有 .jpg」的错位。按 at 精确匹配当轮条目。
 */
export function patchCreativeTarget({ root = '', cfg = {}, target = '', at = Date.now(), fsImpl = fs } = {}) {
  try {
    const items = readLedger({ root, cfg, fsImpl });
    const ts = Number(at) || Date.now();
    let patched = 0;
    for (let i = items.length - 1; i >= 0; i--) {
      if (Number(items[i].at) === ts) { items[i].target = target; patched++; break; }
    }
    if (!patched) return { ok: false, reason: 'no-matching-entry' };
    const w = writeLedger(items, { root, cfg, fsImpl });
    return w.ok ? { ok: true, patched } : w;
  } catch (e) {
    return { ok: false, reason: 'error:' + String(e?.message ?? e).slice(0, 100) };
  }
}

export const DEFAULTS = CREATIVE_DEFAULTS;
