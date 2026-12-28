/**
 * 语音消息理解（收到别人发的语音 → 文字 + 听感）
 *
 * 【为什么需要】
 * QQ 语音是 SILK 编码。bridge.js 的 segmentsToText 原来把它压成字面量 `[语音]`
 * （2026-10-28 之前），模型只看到这两个字，完全不知道对方说了什么 —— 表现为
 * 「发了语音她像没听见」。
 *
 * 【2026-11-25 扩展：从「听见字」到「听见人」】
 * 10-28 只做到转写：拿到的是干净文字，但语音里**语气、笑意、语速、背景笑声**全丢了。
 * 现实里「行吧」三个字，笑着说是答应，冷着说是翻脸 —— 只给文字，小吉会把调侃听成认真。
 * 现在同一条语音再并行问一次 `qwen3-omni-flash`（它直接听音频），只取它的「听感」判断，
 * 与专用 ASR 的文字拼成 `（语音·俏皮带笑）「行吧」`。
 *
 * 为什么不用 omni 一路包办（既转写又听感）？
 * 2026-11-25 实测对照 3 条真实语音：omni 会把「林南逸」写成「林南一」、会丢标点，
 * 人名和断句靠不住；而专用 ASR 的文字几乎无误。所以分工：ASR 负责**说什么**，
 * omni 负责**怎么说**。两路并行，总延迟≈较慢那条（约 1.2s），不是相加。
 *
 * 【实测打通的两段链路（2026-10-28 验证）】
 *   1) SnowLuma `get_record({ file, out_format: 'mp3' })` 自带 SILK 解码器，
 *      返回标准 MP3 的 base64（头 3 字节 ID3）。因此本机**不需要**装 ffmpeg。
 *   2) 百炼 `qwen3-asr-flash` 支持 base64 data URI 形式的 input_audio，
 *      音频不需要公网可达，也不需要先上传到对象存储。
 *   3) `qwen3-omni-flash` 同一端点同样吃 data URI（2026-11-25 实测：
 *      78~199 音频 token/条，843~1171ms）。
 *
 * 【为什么不用 fetch_ptt_text】
 * 它是 QQ 服务端的转写结果，对机器人账号实测返回
 * `ptt translate failed: error=<qq-id>` —— 服务端根本没给这些语音做转写。
 * 所以必须走「自己转码 + 自己 ASR」这条路。
 *
 * 【设计约束】
 * - 任何失败都不抛异常，只返回 { ok: false, error }，由调用方降级成 `[语音]`，
 *   绝不能让一条语音把整轮消息处理打断。
 * - 听感是**可选增强**：tone 失败只丢听感，文字照给；两路都失败才回 `[语音]`。
 * - 结果按 file 去重缓存：同一条语音被引用/重复解析时不重复花钱。
 * - 只依赖 Node 内置能力（fetch / fs / os / path），不引第三方包。
 * - 开关热读 config.json 的 `voice.tone`（按 mtime 判失效），改完不必重启桥接。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRawConfig } from './raw-config.js';
import { readCredential } from './lib/credentials.js';

const DEFAULT_ASR_ENDPOINT = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const DEFAULT_ASR_MODEL = 'qwen3-asr-flash';
const DEFAULT_TONE_MODEL = 'qwen3-omni-flash';

// get_record 要转码 SILK，比普通读接口慢，给足时间
const TRANSCODE_TIMEOUT_MS = 30_000;
// ASR 是长请求（音频上传 + 推理）
const ASR_TIMEOUT_MS = 60_000;
// omni 要听完整段再下判断，给得比 ASR 略宽
const TONE_TIMEOUT_MS = 60_000;
// 请求体保护：base64 超过这个长度就别发了（正常 QQ 语音远小于此）
const MAX_BASE64_CHARS = 8 * 1024 * 1024;
// 同时最多几条语音在飞 —— 群聊连发语音时别把百炼打到 429
const MAX_CONCURRENT = 2;

// ── 音色档案（2026-11-25）────────────────────────────────────────────────
// 音色与语气不同：语气每条都变，音色对同一个人**恒定**。所以不该每条都问模型，
// 问一次存起来、以后直接查表 —— 既不抖动，也不重复花钱。
//
// 为什么只记「性别/年龄段/音区」这三层，不记「软糯/清亮/沙哑」：
// 实测同一人 3 条语音，前三层 3/3 完全一致；第 4 层（音质形容词）三选三，
// 是随这句话的语调在变，不是随嗓子变。宁可只给稳的那部分 —— 少一个形容词，
// 换来「她眼里的你永远是同一个声音」。要不要第 4 层由 samples 投票决定，
// 见 buildTimbre()。
// 允许测试/演练改落盘位置（默认 state/voice-timbre.json）。
// 存在意义：验证脚本不该把「测试出来的嗓子」写进她真正的档案里。
const TIMBRE_STORE_PATH = process.env.VOICE_TIMBRE_STORE
  ? path.resolve(process.env.VOICE_TIMBRE_STORE)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'state', 'voice-timbre.json');
// 同一个人攒满这么多条样本就冻结，之后不再问（成本上界：每人 samples 次）
const TIMBRE_DEFAULT_SAMPLES = 3;
const TIMBRE_MAX_SPEAKERS = 300;

// file -> { text, tone, at }：同一条语音不重复转写
const _cache = new Map();
const CACHE_MAX = 200;
const CACHE_TTL_MS = 60 * 60 * 1000;

let _cachedKey = null;
// speaker(qq) -> { samples: ['女|青年|偏高|软糯', ...], at }
let _timbreStore = null;

// config.json 热读缓存（mtime 变了就重读，避免「改了配置要重启」）
let _cfgCache = { mtimeMs: -1, value: null };
const CONFIG_PATH = fileURLToPath(new URL('../config.json', import.meta.url));

function logDefault(...args) {
  // 与 bridge 日志风格保持一致，便于在 state/bridge.log 里 grep
  console.log('[VoiceASR]', ...args);
}

/**
 * 读 `voice` 配置节点。缺省全开（听感默认开：成本每条约 0.002 元，可忽略）。
 * 结构（都可省）：
 *   voice: { tone: { enabled: true, model: 'qwen3-omni-flash', maxChars: 20, maxConcurrent: 2 } }
 * 按 mtime 热读 —— 改完 config 不必重启桥接（治「配置写了≠生效」）。
 */
function readVoiceConfig() {
  try {
    const st = fs.statSync(CONFIG_PATH);
    if (st.mtimeMs === _cfgCache.mtimeMs && _cfgCache.value) return _cfgCache.value;
    const raw = readRawConfig(CONFIG_PATH);
    if (!raw) throw new Error('config.json 不可读');
    const tone = raw?.voice?.tone ?? {};
    const timbre = raw?.voice?.timbre ?? {};
    const timbreSamples = Number(timbre.samples);
    const value = {
      toneEnabled: tone.enabled !== false,
      toneModel: typeof tone.model === 'string' && tone.model.trim() ? tone.model.trim() : DEFAULT_TONE_MODEL,
      toneMaxChars: Number(tone.maxChars) > 0 ? Number(tone.maxChars) : 20,
      maxConcurrent: Number(tone.maxConcurrent) > 0 ? Math.min(Number(tone.maxConcurrent), 6) : MAX_CONCURRENT,
      timbreEnabled: timbre.enabled !== false,
      timbreSamples: timbreSamples > 0 ? Math.min(timbreSamples, 5) : TIMBRE_DEFAULT_SAMPLES
    };
    _cfgCache = { mtimeMs: st.mtimeMs, value };
    return value;
  } catch {
    // 读不到配置也不能让语音流程挂：按缺省开听感
    return {
      toneEnabled: true,
      toneModel: DEFAULT_TONE_MODEL,
      toneMaxChars: 20,
      maxConcurrent: MAX_CONCURRENT,
      timbreEnabled: true,
      timbreSamples: TIMBRE_DEFAULT_SAMPLES
    };
  }
}

/** 极简信号量：只在进程内限流，防群聊语音连发打爆配额 */
function makeLimiter(max) {
  let active = 0;
  const waiters = [];
  const next = () => {
    if (active < max && waiters.length) {
      active++;
      waiters.shift()();
    }
  };
  return async function run(fn) {
    if (active >= max) await new Promise((resolve) => waiters.push(resolve));
    else active++;
    try {
      return await fn();
    } finally {
      active--;
      next();
    }
  };
}

/**
 * 从 DSH 凭据里取百炼 key。
 *
 * 注意：`~/.dsh/dashscope-key.txt` 里那把 `sk-ws-...` 对官方 dashscope 返回 401
 * （实测），真正生效的是 `.credentials.yaml` 里的 BAILIAN_API_KEY，两者不是同一把。
 * 所以这里**只认** BAILIAN_API_KEY。
 */
function readBailianKey() {
  if (_cachedKey) return _cachedKey;
  // 2026-12-28：原来这里手写正则取 `BAILIAN_API_KEY: ...`，遇到 YAML 折叠块
  // （`>-` + 缩进下一行）会取到标记本身 `>-`，拿它当 key 发出去 → 阿里 401。
  // 统一走 credentials.js（认 refs 布局 + 折叠块）。
  _cachedKey = readCredential('BAILIAN_API_KEY');
  if (!_cachedKey) throw new Error('BAILIAN_API_KEY 未在 .credentials.yaml 中找到');
  return _cachedKey;
}

function cacheGet(file) {
  const hit = _cache.get(file);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    _cache.delete(file);
    return null;
  }
  return hit;
}

function cachePut(file, text, tone) {
  if (_cache.size >= CACHE_MAX) {
    // 简单淘汰：删最早插入的一批
    const drop = Math.ceil(CACHE_MAX / 10);
    let i = 0;
    for (const k of _cache.keys()) {
      _cache.delete(k);
      if (++i >= drop) break;
    }
  }
  _cache.set(file, { text, tone: tone || '', at: Date.now() });
}

/**
 * 取语音段里的候选标识。
 *
 * record 段的 data 里实测有两个字段：`file`（fileName ?? fileId）和 `url`。
 * `get_record` 只认 `file`，所以优先用 file；没有 file 时无法转码。
 */
function pickFile(segOrData) {
  const d = segOrData?.data ?? segOrData ?? {};
  const f = d.file ?? d.fileName ?? d.file_id ?? d.fileId;
  return typeof f === 'string' && f.trim() ? f.trim() : '';
}

/**
 * 走 OneBot get_record 把 SILK/AMR 转成 MP3 base64。
 * @returns {Promise<{ok: boolean, b64?: string, error?: string}>}
 */
async function fetchAudioB64(callAction, file) {
  try {
    const body = await callAction(
      'get_record',
      { file, out_format: 'mp3' },
      { timeoutMs: TRANSCODE_TIMEOUT_MS }
    );
    const rawB64 = body?.data?.base64;
    if (!rawB64 || typeof rawB64 !== 'string') {
      return { ok: false, error: `get_record 未返回 base64（${body?.wording || body?.message || '未知原因'}）` };
    }
    const b64 = rawB64.replace(/^data:[^;]+;base64,/, '');
    if (b64.length > MAX_BASE64_CHARS) {
      return { ok: false, error: `音频过大（base64 ${b64.length} 字符），跳过转写` };
    }
    return { ok: true, b64 };
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? '转码超时' : (err?.message || String(err));
    return { ok: false, error: msg };
  }
}

/** 专用 ASR：只要文字 */
async function runAsr(b64, { endpoint, model, key, say }) {
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content: [{ type: 'input_audio', input_audio: { data: `data:audio/mpeg;base64,${b64}` } }]
          }
        ],
        stream: false,
        asr_options: { language: 'zh', enable_itn: false }
      }),
      signal: AbortSignal.timeout(ASR_TIMEOUT_MS)
    });

    const payloadText = await res.text();
    if (!res.ok) {
      // 429 / 401 这类要显式暴露，便于排查配额和 key
      return { ok: false, error: `ASR HTTP ${res.status}: ${payloadText.slice(0, 200)}` };
    }

    let payload;
    try {
      payload = JSON.parse(payloadText);
    } catch {
      return { ok: false, error: `ASR 返回非 JSON: ${payloadText.slice(0, 200)}` };
    }

    const text = String(payload?.choices?.[0]?.message?.content ?? '').trim();
    if (!text) return { ok: false, error: 'ASR 返回空文本' };
    return { ok: true, text };
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? '识别超时' : (err?.message || String(err));
    say(`ASR 失败: ${msg}`);
    return { ok: false, error: msg };
  }
}

/**
 * 听感：让 omni 只听声音、不转写，给一句情绪/语气判断。
 *
 * 关键在 prompt：**明确禁止转写**（否则它会连文字一起吐，多花输出 token 且容易串味），
 * 限制字数（渲染进 `（语音·…）` 前缀，太长会顶掉原话的注意力），
 * 并明说「听不出就说听不出、没背景声就写没」——不加这两句它会编出「背景有笑声」。
 */
async function runTone(b64, { endpoint, model, key, maxChars, say }) {
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'input_audio', input_audio: { data: `data:audio/mpeg;base64,${b64}`, format: 'mp3' } },
              {
                type: 'text',
                text:
                  `只听这段语音的声音，不要转写、不要复述内容。用不超过${maxChars}个字说出她/他此刻是怎么说的：` +
                  `情绪（开心/烦躁/委屈/撒娇/调侃…）、语速快慢、是否带笑或带哭腔。` +
                  `用口语短语，逗号分隔 2~3 项，例如"笑着调侃，语速偏快"。` +
                  `只在**真的听到**背景音乐、电视声、其他人在说话、街上噪音时才补一句"背景有…"；` +
                  `背景安静就**不要提**，不要写"安静""无背景声"这类废话。` +
                  `情绪实在判断不了就整句只写"听不出"，不要既写"听不出"又猜一个情绪（自相矛盾）。` +
                  `只输出这一句，不要引号、不要"语气："之类前缀、不要解释。`
              }
            ]
          }
        ],
        modalities: ['text'],
        stream: false
      }),
      signal: AbortSignal.timeout(TONE_TIMEOUT_MS)
    });

    const payloadText = await res.text();
    if (!res.ok) return { ok: false, error: `TONE HTTP ${res.status}: ${payloadText.slice(0, 160)}` };
    let payload;
    try {
      payload = JSON.parse(payloadText);
    } catch {
      return { ok: false, error: `TONE 返回非 JSON: ${payloadText.slice(0, 160)}` };
    }
    const c = payload?.choices?.[0]?.message?.content;
    let tone = Array.isArray(c) ? c.map((x) => x?.text || '').join('') : String(c ?? '');
    tone = tone.trim()
      .replace(/^语气[:：]\s*/, '')
      .replace(/^["'「『]|["'」』]$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!tone) return { ok: false, error: 'TONE 返回空' };
    // 超出上限直接截断：宁可少半句，也别让前缀压过原话
    if (tone.length > maxChars + 6) tone = tone.slice(0, maxChars + 6);
    const audioTokens = payload?.usage?.prompt_tokens_details?.audio_tokens;
    return { ok: true, tone, audioTokens };
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? '听感超时' : (err?.message || String(err));
    say(`听感失败: ${msg}`);
    return { ok: false, error: msg };
  }
}

/**
 * 音色档案：按说话人存「性别/年龄段/音区」，攒够样本取众数后冻结。
 *
 * 为什么按人存而不是按条算：语气按条变，音色按人不变。按条算的结果就是
 * 同一个女生这条「软糯」下条「清亮」，小吉会以为换人了。
 */
function loadTimbreStore() {
  if (_timbreStore) return _timbreStore;
  try {
    const raw = JSON.parse(fs.readFileSync(TIMBRE_STORE_PATH, 'utf8'));
    _timbreStore = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    _timbreStore = {};
  }
  return _timbreStore;
}

function saveTimbreStore() {
  try {
    fs.mkdirSync(path.dirname(TIMBRE_STORE_PATH), { recursive: true });
    // 原子写：先 tmp 再 rename，避免进程被杀时留下半个 JSON
    const tmp = `${TIMBRE_STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(_timbreStore, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, TIMBRE_STORE_PATH);
  } catch (err) {
    // 存不下来只是「下次再问一遍」，不能让语音流程挂
    logDefault(`音色档案写盘失败: ${err?.message ?? err}`);
  }
}

const TIMBRE_GENDERS = ['男', '女'];
const TIMBRE_AGES = ['少年', '青年', '中年', '老年'];
const TIMBRE_REGISTERS = ['偏低', '中等', '偏高'];

/** 把模型返回的 `女|青年|偏高|软糯` 解析成受控四元组；不合规范就返回 null */
function parseTimbreTag(raw) {
  const s = String(raw ?? '').replace(/[`"'「」\s]/g, '');
  const parts = s.split('|').map((x) => x.trim());
  if (parts.length < 3) return null;
  const [g, age, reg] = parts;
  if (!TIMBRE_GENDERS.includes(g)) return null;
  if (!TIMBRE_AGES.includes(age)) return null;
  if (!TIMBRE_REGISTERS.includes(reg)) return null;
  return { g, age, reg };
}

/** 多份样本取众数（平票取最先出现的那个，保证输出稳定不抖） */
function modeOf(list) {
  const count = new Map();
  for (const v of list) if (v != null) count.set(v, (count.get(v) ?? 0) + 1);
  let best = null;
  let bestN = 0;
  for (const v of list) {
    if (v == null) continue;
    const n = count.get(v);
    if (n > bestN) {
      best = v;
      bestN = n;
    }
  }
  return best;
}

/**
 * 把样本列表折成一句可读音色，如 `女声·青年·偏高`。
 *
 * 「中等」音区不写进描述：它等于没说，留着只是占字。
 * 四层里只取前十进（前三层稳定），第 4 层「音质形容词」故意丢弃 ——
 * 实测同一人三条语音给出软糯/清亮/甜三种，写进档案等于给她一个错误印象。
 */
function buildTimbre(samples) {
  const parsed = (Array.isArray(samples) ? samples : []).map(parseTimbreTag).filter(Boolean);
  if (!parsed.length) return '';
  const g = modeOf(parsed.map((p) => p.g));
  const age = modeOf(parsed.map((p) => p.age));
  const reg = modeOf(parsed.map((p) => p.reg));
  const bits = [`${g}声`];
  if (age) bits.push(age);
  if (reg && reg !== '中等') bits.push(reg);
  return bits.join('·');
}

/**
 * 问一次音色。封闭词表 + temperature 0：不让它自由发挥形容词，
 * 只在有限选项里选 —— 这是让标签稳定的关键手段。
 */
async function runTimbre(b64, { endpoint, model, key, say }) {
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'input_audio', input_audio: { data: `data:audio/mpeg;base64,${b64}`, format: 'mp3' } },
              {
                type: 'text',
                text:
                  '只听这段语音的嗓音本身，不要转写内容、不要判断情绪。' +
                  '四项各从候选里选一个，用竖线 | 分隔，严格按顺序，不输出任何其他字：\n' +
                  '1 性别：男 或 女\n' +
                  '2 年龄段：少年 或 青年 或 中年 或 老年\n' +
                  '3 音区：偏低 或 中等 或 偏高\n' +
                  '4 音质：清亮 或 软糯 或 沙哑 或 厚实 或 甜 或 中性\n' +
                  '输出示例：女|青年|偏高|软糯'
              }
            ]
          }
        ],
        modalities: ['text'],
        stream: false
      }),
      signal: AbortSignal.timeout(TONE_TIMEOUT_MS)
    });

    const payloadText = await res.text();
    if (!res.ok) return { ok: false, error: `TIMBRE HTTP ${res.status}: ${payloadText.slice(0, 160)}` };
    let payload;
    try {
      payload = JSON.parse(payloadText);
    } catch {
      return { ok: false, error: `TIMBRE 返回非 JSON: ${payloadText.slice(0, 160)}` };
    }
    const c = payload?.choices?.[0]?.message?.content;
    const raw = (Array.isArray(c) ? c.map((x) => x?.text || '').join('') : String(c ?? '')).trim();
    if (!parseTimbreTag(raw)) return { ok: false, error: `TIMBRE 不合词表: ${raw.slice(0, 60)}` };
    return { ok: true, raw: raw.replace(/\s/g, '') };
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? '音色超时' : (err?.message || String(err));
    say(`音色失败: ${msg}`);
    return { ok: false, error: msg };
  }
}

/**
 * 查询/累积某人的音色。
 * @returns {Promise<{desc: string, sampled: boolean}>} desc 为空表示还没有可用档案
 */
async function resolveTimbre(speaker, b64, { endpoint, model, key, samples, say }) {
  const store = loadTimbreStore();
  const key_ = String(speaker);
  let rec = store[key_];
  if (!rec || !Array.isArray(rec.samples)) rec = { samples: [], at: 0 };

  const desc0 = buildTimbre(rec.samples);
  // 样本够了就冻结：不再为这个人花任何钱
  if (desc0 && rec.samples.length >= samples && rec.samples.some((x) => parseTimbreTag(x))) {
    return { desc: desc0, sampled: false };
  }
  // 已经冻结过（人工改过 desc）也直接用
  if (rec.frozen && rec.desc) return { desc: rec.desc, sampled: false };

  const r = await runTimbre(b64, { endpoint, model, key, say });
  if (!r.ok) return { desc: desc0, sampled: false };

  rec.samples.push(r.raw);
  if (rec.samples.length > samples) rec.samples = rec.samples.slice(-samples);
  rec.desc = buildTimbre(rec.samples) || '';
  rec.frozen = rec.samples.length >= samples && !!rec.desc;
  rec.at = Date.now();

  store[key_] = rec;
  // 上限保护：只留最近活跃的，别让档案文件无限长
  const keys = Object.keys(store);
  if (keys.length > TIMBRE_MAX_SPEAKERS) {
    keys
      .sort((a, b) => (store[a]?.at ?? 0) - (store[b]?.at ?? 0))
      .slice(0, keys.length - TIMBRE_MAX_SPEAKERS)
      .forEach((k) => delete store[k]);
  }
  saveTimbreStore();
  return { desc: rec.desc, sampled: true };
}

/**
 * 转写并（可选）听语气。
 *
 * 一次 get_record 拿 b64，然后 ASR 与 omni **并行**：
 * 总延迟取两者较慢的那条（实测 0.9~1.4s），不会因为多一路而翻倍。
 * 任一路失败都不影响另一路：文字优先，听感可缺。
 *
 * @param {object}   opts
 * @param {string}   opts.file          record 段的 file 字段（必填）
 * @param {Function} opts.callAction    注入的 onebotHttpAction(action, params, {timeoutMs})
 *                                      必须是**当前 OneBot 账号**对应的通道 —— get_record
 *                                      按账号查 media.db，跨账号会报 record not found。
 * @param {string}   [opts.endpoint]    端点覆盖
 * @param {string}   [opts.model]       ASR 模型覆盖
 * @param {string}   [opts.toneModel]   听感模型覆盖
 * @param {boolean}  [opts.tone]        false = 本次不要听感（覆盖 config）
 * @param {string}   [opts.apiKey]      key 覆盖（默认读 .credentials.yaml）
 * @param {Function} [opts.log]         日志函数
 * @returns {Promise<{ok: boolean, text?: string, tone?: string, error?: string, toneError?: string, cached?: boolean, ms?: number}>}
 */
export async function transcribeVoiceRich(opts = {}) {
  const t0 = Date.now();
  const say = typeof opts.log === 'function' ? opts.log : logDefault;
  const file = pickFile({ data: { file: opts.file } });

  if (!file) return { ok: false, error: '语音段缺少 file 字段，无法转码' };
  if (typeof opts.callAction !== 'function') return { ok: false, error: '缺少 callAction（OneBot 通道）' };

  const cached = cacheGet(file);
  if (cached) {
    const sp = opts.speaker != null ? String(opts.speaker).trim() : '';
    const desc = sp && opts.timbre !== false ? buildTimbre(loadTimbreStore()[sp]?.samples) : '';
    return { ok: true, text: cached.text, tone: cached.tone, timbre: desc, cached: true, ms: Date.now() - t0 };
  }

  const vcfg = readVoiceConfig();
  const wantTone = opts.tone !== false && vcfg.toneEnabled;

  const audio = await fetchAudioB64(opts.callAction, file);
  if (!audio.ok) {
    say(`转写失败 file=${file}: ${audio.error}`);
    return { ok: false, error: audio.error, ms: Date.now() - t0 };
  }
  const { b64 } = audio;

  let key;
  try {
    key = opts.apiKey || readBailianKey();
  } catch (err) {
    return { ok: false, error: err?.message || '缺少百炼 key', ms: Date.now() - t0 };
  }

  const endpoint = opts.endpoint || DEFAULT_ASR_ENDPOINT;
  const limiter = makeLimiter(vcfg.maxConcurrent);

  const asrP = limiter(() => runAsr(b64, { endpoint, model: opts.model || DEFAULT_ASR_MODEL, key, say }));
  const toneP = wantTone
    ? limiter(() =>
        runTone(b64, {
          endpoint,
          model: opts.toneModel || vcfg.toneModel,
          key,
          maxChars: vcfg.toneMaxChars,
          say
        })
      )
    : Promise.resolve({ ok: false, error: '未开启听感' });

  // 音色只在「这个人还没有档案」时才真的发请求；已有档案立即返回，不占延迟也不花钱。
  const speaker = opts.speaker != null ? String(opts.speaker).trim() : '';
  const wantTimbre = !!speaker && opts.timbre !== false && vcfg.timbreEnabled;
  const timbreP = wantTimbre
    ? limiter(() =>
        resolveTimbre(speaker, b64, {
          endpoint,
          model: opts.timbreModel || vcfg.toneModel,
          key,
          samples: vcfg.timbreSamples,
          say
        })
      )
    : Promise.resolve({ desc: '', sampled: false });

  const [asr, tone, timbre] = await Promise.all([asrP, toneP, timbreP]);

  if (!asr.ok && !tone.ok) {
    say(`转写失败 file=${file}: ${asr.error}`);
    return { ok: false, error: asr.error, toneError: tone.error, ms: Date.now() - t0 };
  }

  // 注意：听感模型被 prompt 明确禁止转写，所以它**不提供文字**。
  // ASR 挂了而听感成功时，本条只有 `（语音·听感）[没听清说的字]` —— 故意不拿 omni
  // 冒充转写：实测它写错人名、丢标点，宁可如实说「没听清」，也不给她一份错原文。
  const text = asr.ok ? asr.text : '';
  const finalTone = tone.ok ? tone.tone : '';
  const finalTimbre = timbre?.desc || '';
  cachePut(file, text, finalTone);

  const ms = Date.now() - t0;
  if (text) {
    say(
      `转写成功 file=${file} 长度=${text.length} 听感=${finalTone ? `「${finalTone}」` : '无'} ` +
        `音色=${finalTimbre || '无'}${timbre?.sampled ? '(新采样)' : ''} ` +
        `音频token=${tone.ok ? (tone.audioTokens ?? '?') : '-'} 耗时=${ms}ms`
    );
  } else {
    say(`ASR 失败、听感成功 file=${file} 耗时=${ms}ms（本条只有听感，无文字）`);
  }
  return {
    ok: !!text || !!finalTone,
    text,
    tone: finalTone,
    timbre: finalTimbre,
    error: asr.ok ? undefined : asr.error,
    toneError: tone.ok ? undefined : tone.error,
    ms
  };
}

/**
 * 兼容旧签名：只要文字。内部走 rich 流程（顺手拿到听感但只返回 text）。
 * @returns {Promise<{ok: boolean, text?: string, error?: string, cached?: boolean, ms?: number}>}
 */
export async function transcribeVoice(opts = {}) {
  const r = await transcribeVoiceRich(opts);
  return { ok: r.ok, text: r.text, error: r.error, cached: r.cached, ms: r.ms };
}

/**
 * 本地音频字节 → 文字（2026-11-26 视频理解三路证据包用）。
 * 与 transcribeVoice 的区别：那条走 OneBot file（语音消息专用），这条直接吃本地抽出的
 * 音频 Buffer（视频音轨），不碰 OneBot、不碰 key 文件——key 沿用本模块已有的 readBailianKey。
 * 失败只返回 {ok:false,error}，由调用方降级，绝不抛断视频主链路。
 * @param {Buffer} audioBuffer mp3/aac 字节
 */
export async function transcribeAudioBuffer(audioBuffer, opts = {}) {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    return { ok: false, error: '音频字节为空' };
  }
  const say = typeof opts.log === 'function' ? opts.log : logDefault;
  try {
    let key;
    try { key = opts.apiKey || readBailianKey(); }
    catch (err) { return { ok: false, error: err?.message || '缺少百炼 key' }; }
    const endpoint = opts.endpoint || DEFAULT_ASR_ENDPOINT;
    const r = await runAsr(audioBuffer.toString('base64'), {
      endpoint, model: opts.model || DEFAULT_ASR_MODEL, key, say
    });
    return { ok: !!r.ok, text: r.text || '', error: r.error || '' };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * 只听声音、不转写：给"这段音频是怎么说出来的"一句判断（情绪/语速/是否带笑/有无背景声）。
 *
 * 为什么单独导出（2026-11-26）：视频音轨原来只走 ASR，拿到的永远只是**说了什么**，
 * 拿不到**怎么说的**——而抖音/口播视频里"语气"往往和字面同等重要（喊麦、哭腔、BGM 一响）。
 * 视频链路复用语音链路已有的 omni 能力，不另起一套 prompt、不另配 key。
 *
 * 与 ASR 的差别（决定何时该用哪条）：
 *   ASR  → 说了什么，允许长、允许抄原话；
 *   tone → 怎么说，硬性禁止转写内容，只给一句短判断。
 *
 * @param {Buffer} audioBuffer mp3/aac 字节
 * @returns {{ok:boolean, tone?:string, error?:string}} 永不抛，失败由调用方静默降级
 */
export async function describeAudioTone(audioBuffer, opts = {}) {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    return { ok: false, error: '音频字节为空' };
  }
  const say = typeof opts.log === 'function' ? opts.log : logDefault;
  try {
    let key;
    try { key = opts.apiKey || readBailianKey(); }
    catch (err) { return { ok: false, error: err?.message || '缺少百炼 key' }; }
    const vcfg = readVoiceConfig();
    const r = await runTone(audioBuffer.toString('base64'), {
      endpoint: opts.endpoint || DEFAULT_ASR_ENDPOINT,
      model: opts.model || vcfg.toneModel || DEFAULT_TONE_MODEL,
      key,
      maxChars: opts.maxChars || vcfg.toneMaxChars || 24,
      say,
    });
    if (!r || !r.ok) return { ok: false, error: r?.error || 'omni 未返回判断' };
    return { ok: true, tone: String(r.text || r.tone || '').trim() };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * 给 segmentsToText 用的便捷封装：把一条 record 段渲染成模型看得懂的文本。
 *
 * 四态：
 *   音色 + 听感 → `（语音·女声·青年·偏高｜俏皮带笑）「识别出的内容」`
 *   只有文字    → `（语音）「识别出的内容」`
 *   只有听感    → `（语音·<听感>）[没听清说的字]`
 *   全失败      → `[语音]`
 *
 * ## 为什么成功时不带方括号（2026-10-30 修正）
 * 原先成功也渲染成 `[语音:内容]`。问题是 `[图片]` `[表情]` `[视频]` 这一族方括号
 * 在系统里统一表示「**你看不到/听不到，只剩一个标记**」，模型早就学会了这个约定；
 * 转写文本塞进同一副括号里，它照惯例把它读成「一条我听不到的语音」，于是明明拿到了
 * 文字却对对方说「我听不到语音」——线上就是这样表现的，转写日志一片成功。
 * 现在成功态刻意**不用方括号**，且把内容放进「」里：一眼就是「这是他说的话」，
 * 与真正的不可见媒体在视觉上彻底分开。失败态仍保持 `[语音]`，让她如实知道这条没听清。
 *
 * ## 为什么听感写在**前缀**括号里（2026-11-25）
 * 写成后缀 `「内容」〔听起来：…〕` 会把 `」` 从结尾挤走，`verify-voice-fn` 的
 * `endsWith('」')` 断言直接红。放前缀既不动原话的结构，读起来也更像人转述：
 * 「她是笑着说这句的：行吧」。
 *
 * ## 音色与听感的先后（2026-11-25）
 * 音色是人身上的常量（谁在说），听感是这一条的状态（怎么说）。
 * 顺序固定「音色｜听感」，人类转述时也是先说人再说语气。
 * 不传 speaker（如回归测试、单条调试）时不出音色，输出与旧版完全一致。
 */
export async function describeVoiceSegment(seg, { callAction, log, tone, speaker, timbre } = {}) {
  const file = pickFile(seg);
  const r = await transcribeVoiceRich({ file, callAction, log, tone, speaker, timbre });
  if (r.ok && r.text) {
    const tag = [r.timbre, r.tone].filter(Boolean).join('｜');
    return tag ? `（语音·${tag}）「${r.text}」` : `（语音）「${r.text}」`;
  }
  if (r.ok && r.tone) return `（语音·${r.tone}）[没听清说的字]`;
  return '[语音]';
}

/** 仅供测试：清空缓存 */
export function __clearVoiceCache() {
  _cache.clear();
  _cachedKey = null;
  _cfgCache = { mtimeMs: -1, value: null };
  _timbreStore = null;
}
