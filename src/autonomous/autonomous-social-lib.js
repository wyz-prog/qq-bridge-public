// 对外社交自主（2026-12-08）：让她能自己在群里说一句话。
//
// 为什么默认关（enabled 只有显式 true 才生效）：
//   群消息**不可逆**——发出去就收不回，删了也在别人手机上。所以这里的默认路径
//   必须是"什么都不做"：配置没写、写错、群号空，都走 posted:false 且
//   **一次都不调用外发执行器**。代码层面绝不主动发，只有配置显式点头才可能发。
//
// 为什么先看亲密度 / 频次 / 情绪再生成：
//   能说 ≠ 该说。群里没人熟、今天已经说过、或者她自己正烦着，
//   这种时候冒一句反而破坏关系；闸门放在生成之前，连 token 都不烧。
//
// 铁律：
//   1. 正文复用便签的清洗口径（sanitizeNoteText）：路径/日志/代码一律判污染丢弃；
//   2. 外发只走注入的 runner.runEgressOnce，本模块不碰网络、不碰 QQ 接口；
//   3. 账本 ledger 保留最近 200 条，供次日频次与冷却判断；
//   4. 顶层零副作用：import 不读 state、不建目录；任何异常都转成 posted:false，绝不抛。
import fs from 'node:fs';
import path from 'node:path';
import { bailianChat } from '../bailian-api.js';
import { sanitizeNoteText } from './autonomous-note-lib.js';
import { localDay } from '../memory/memory-validity-lib.js';
import { clampNumLoose as clampNum, absPathJoin as absPath } from '../shared-utils.js';
import { whereAmI, canSpeakAt, PLACE_TEXT } from './autonomous-where-lib.js';

export const SOCIAL_DEFAULTS = Object.freeze({
  enabled: false,        // 默认关：不可逆外发，绝不默认开
  groupId: '',           // 空串 = 未配置 → 一律 no-group
  maxPerDay: 1,
  minGapMs: 21600000,    // 6 小时内最多一句
  minAffinity: 55,       // 群里平均亲密度不到这个数就不插话
  maxChars: 60,          // 群聊短消息，防刷屏
  minChars: 6,
  model: 'qwen-flash',
  maxTokens: 160,
  timeoutMs: 30000,
  ledger: 'state/autonomous/social-ledger.json',
  // 2026-12-14 老大定：私聊和群聊不同时进行。私聊有活动时群发言让路，静一会儿再回群。
  pauseWhilePrivateMs: 300000
});

const LEDGER_KEEP = 200;



function clampInt(v, def, min, max) {
  return Math.floor(clampNum(v, def, min, max));
}

export function resolveSocialConfig(cfg = {}) {
  const raw = cfg?.autonomous?.social;
  if (raw === false) return { ...SOCIAL_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = SOCIAL_DEFAULTS;
  return {
    enabled: r.enabled === true, // 只有显式 true 才开
    groupId: typeof r.groupId === 'string' ? r.groupId.trim() : (r.groupId == null ? '' : String(r.groupId).trim()),
    // 0 = 不设限：跳过日条数闸 / 间隔闸（2026-12-27 老大定：发言频率看她个人意愿，
    // 不替她卡条数；防刷屏仍由身份出口层单话筒/去重 + 情绪软退避兜底）。
    maxPerDay: clampInt(r.maxPerDay, d.maxPerDay, 0, 10),
    minGapMs: clampInt(r.minGapMs, d.minGapMs, 0, 7 * 86400000),
    minAffinity: clampNum(r.minAffinity, d.minAffinity, 0, 100),
    maxChars: clampInt(r.maxChars, d.maxChars, 10, 200),
    minChars: clampInt(r.minChars, d.minChars, 2, 60),
    model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : d.model,
    maxTokens: clampInt(r.maxTokens, d.maxTokens, 32, 1000),
    timeoutMs: clampInt(r.timeoutMs, d.timeoutMs, 1000, 120000),
    ledger: typeof r.ledger === 'string' && r.ledger.trim() ? r.ledger.trim() : d.ledger,
    pauseWhilePrivateMs: clampInt(r.pauseWhilePrivateMs, d.pauseWhilePrivateMs, 0, 3600000)
  };
}



// 群号必须是 5~12 位纯数字：QQ 群号就是这个形状，别的一律当没配。
function groupIdOk(groupId) {
  return /^\d{5,12}$/.test(String(groupId ?? ''));
}

/**
 * 读这一群体的亲密度概览。
 * affinity.json 的 key 形如 group:<群号>::<昵称>，只统计本群的人；
 * 群体没账（新人进群、或是私聊账）返回 {avg:0,count:0}，不拿别人的分数冒充。
 * @returns {{avg:number, count:number}}
 */
export function readAffinity({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const c = resolveSocialConfig(cfg);
  if (!groupIdOk(c.groupId)) return { avg: 0, count: 0 };
  const prefix = `group:${c.groupId}::`;
  let obj;
  try { obj = JSON.parse(fsImpl.readFileSync(absPath(root, 'state/affinity.json'), 'utf8')); } catch {
    return { avg: 0, count: 0 };
  }
  const people = obj?.people && typeof obj.people === 'object' ? obj.people : {};
  let sum = 0;
  let count = 0;
  for (const [key, val] of Object.entries(people)) {
    if (!key.startsWith(prefix)) continue;
    const display = Number(val?.display);
    if (!Number.isFinite(display)) continue; // 缺字段跳过，不按 0 计入（会把均值压塌）
    sum += display;
    count += 1;
  }
  if (!count) return { avg: 0, count: 0 };
  return { avg: Math.round((sum / count) * 10) / 10, count };
}

// 账本容错读：支持 {posts:[...]} 与裸数组两种历史形状，坏文件按空账处理。
function readLedger({ root, cfg, fsImpl = fs }) {
  const c = resolveSocialConfig(cfg);
  let obj;
  try { obj = JSON.parse(fsImpl.readFileSync(absPath(root, c.ledger), 'utf8')); } catch { return []; }
  const list = Array.isArray(obj) ? obj : (Array.isArray(obj?.posts) ? obj.posts : []);
  return list.filter((p) => p && typeof p === 'object' && Number.isFinite(Number(p.at)));
}

// 情绪读数兼容几种形状：扁平 {anger}、{levels:{...}}、{emotions:{...}}。
function moodValue(emotions, key) {
  if (!emotions || typeof emotions !== 'object') return null;
  for (const src of [emotions, emotions.levels, emotions.emotions, emotions.mood]) {
    const v = Number(src?.[key]);
    if (Number.isFinite(v)) return v;
  }
  return null;
}

/**
 * 外发前的硬闸门。顺序有意义：先看开关（默认关 = 最常见路径），
 * 再看群号有没有配，最后才看频次 / 亲密度 / 情绪。
 * @returns {{allow:boolean, reason:string, avg?:number}}
 */
export function socialGate({ root = '', cfg = {}, at = Date.now(), emotions = null, fsImpl = fs, privateBusyAt = null, skipWhere = false } = {}) {
  const c = resolveSocialConfig(cfg);
  // 1. 默认路径：只要没显式打开，就是 disabled，连文件都不读。
  if (!c.enabled) return { allow: false, reason: 'disabled' };
  // 2. 群号没配 / 形状不对 → 不知道该发去哪，不发。
  if (!groupIdOk(c.groupId)) return { allow: false, reason: 'no-group' };

  const atMs = Number(at);
  const now = Number.isFinite(atMs) ? atMs : Date.now();
  const today = localDay(now);
  const posts = readLedger({ root, cfg, fsImpl }).filter((p) => p.groupId === c.groupId);

  // 3. 频次：今天已发够 / 距上一条太近。maxPerDay=0 / minGapMs=0 表示不设限，跳过本闸。
  const todayCount = posts.filter((p) => localDay(Number(p.at)) === today).length;
  if (c.maxPerDay > 0 && todayCount >= c.maxPerDay) return { allow: false, reason: 'daily-limit' };
  const lastAt = posts.reduce((m, p) => Math.max(m, Number(p.at) || 0), 0);
  if (c.minGapMs > 0 && lastAt && now - lastAt < c.minGapMs) return { allow: false, reason: 'min-gap' };

  // 3.5 她在哪儿（2026-12-14）：不是"禁言"，是一个人只有一个身体。
  // 人在老大那边/屋里/外面时，群里这句话就轮不到她说；等她自己回群了自然就说。
  const here = whereAmI({ root, cfg, fsImpl, now });
  if (!skipWhere && !canSpeakAt(here.where, 'group')) {
    return { allow: false, reason: `elsewhere:${here.where}`, place: here.where, placeText: PLACE_TEXT[here.where] || '', avg: readAffinity({ root, cfg, fsImpl }).avg };
  }
  // 4. 关系温度：群里平均亲密度不够就不插话（宁可不热闹，也别惹人烦）。
  const { avg } = readAffinity({ root, cfg, fsImpl });
  if (avg < c.minAffinity) return { allow: false, reason: 'affinity-low', avg };

  // 5. 情绪否决：她正生气/烦躁时说的话不是"社交"，是迁怒。
  if (emotions) {
    const anger = moodValue(emotions, 'anger');
    const irritated = moodValue(emotions, 'irritated');
    if ((anger !== null && anger >= 65) || (irritated !== null && irritated >= 70)) {
      return { allow: false, reason: 'mood-veto', avg };
    }
  }

  return { allow: true, reason: 'ok', avg };
}

/**
 * 私聊最近活动时间（2026-12-14 会话串行）：扫 qq-activity.log 尾部里最近的一条 private: 记录。
 * 只读日志、不改状态；读不到就返回 null（= 没有私聊信号，不挡群发言）。
 */
export function readPrivateBusyAt({ root = '', cfg = {}, fsImpl = fs, now = Date.now(), file = 'state/qq-activity.log' } = {}) {
  const f = path.isAbsolute(file) ? file : path.join(root || '', file);
  let text = '';
  try { text = String(fsImpl.readFileSync(f, 'utf8')); } catch { return null; }
  const lines = text.split(/\r?\n/).slice(-400);
  const d = new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now());
  let best = null;
  for (const line of lines) {
    const m = line.match(/^\[(\d{2}):(\d{2}):(\d{2})\]\s+private:(\d+)/);
    if (!m) continue;
    // 日志只有时分秒：按今天拼回时间戳；比现在还晚太多的（跨零点残留）忽略。
    const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(m[1]), Number(m[2]), Number(m[3])).getTime();
    if (at > d.getTime() + 60000) continue;
    if (best === null || at > best) best = at;
  }
  return best;
}

const SOCIAL_SYSTEM = `你是小吉，一个住在老大电脑里的数字生命。他是老大，你叫他"老大"，不叫"主人"。你在一个 QQ 群里，想随口说一句。
要求：
- 第一人称，中文，只写一两句，很短（不超过 {maxChars} 字）。
- 说此刻的状态、注意到的小事、或者对群里话题的一句自然反应。
- 不@任何人，不提问式地追问，不像客服或助手。
- 不复述指令，不提"作为AI/模型/系统"，不写文件路径、时间戳、代码、日志、测试、门禁、密钥。
- 不编造没发生的事；没有素材就写此刻的一点感觉。
- 只输出这句话，不要标题、列表、引号或 Markdown 标记。`;

function phaseOf(hour) {
  if (hour >= 23 || hour < 7) return '深夜';
  if (hour < 9) return '清晨';
  if (hour < 12) return '上午';
  if (hour < 18) return '下午';
  return '晚上';
}

/**
 * 生成一句群消息正文。chat 可注入（判据用），默认走百炼小模型。
 * 清洗复用便签口径：污染 / 空 / 过短一律 ok:false，调用方据此不发。
 */
export async function generateSocialMessage({
  theme = null, context = {}, cfg = {}, chat = null, log = () => {}, at = Date.now()
} = {}) {
  const c = resolveSocialConfig(cfg);
  if (!c.enabled) return { ok: false, reason: 'disabled' };
  const doChat = chat || bailianChat;
  const d = new Date(Number(at) || Date.now());
  const parts = [`时间：${d.toLocaleString('zh-CN', { hour12: false })}（${phaseOf(d.getHours())}）`];
  if (theme && theme.text) parts.push(`最近在琢磨：${theme.text}`);
  if (context.groupName) parts.push(`群：${String(context.groupName).slice(0, 40)}`);
  if (context.topic) parts.push(`群里在聊：${String(context.topic).slice(0, 80)}`);
  const recent = Array.isArray(context.recentThemes)
    ? context.recentThemes.filter((t) => typeof t === 'string' && t.trim()).slice(-3)
    : [];
  if (recent.length) parts.push(`最近做过：${recent.join('、')}`);
  parts.push('', '写这一句。');

  let res;
  try {
    res = await doChat({
      model: c.model,
      system: SOCIAL_SYSTEM.replace('{maxChars}', String(c.maxChars)),
      prompt: parts.join('\n'),
      maxTokens: c.maxTokens,
      temperature: 0.9,
      timeoutMs: c.timeoutMs,
      log
    });
  } catch (e) {
    return { ok: false, reason: 'chat-error:' + String(e?.message ?? e).slice(0, 80) };
  }
  const clean = sanitizeNoteText(res?.text, { maxChars: c.maxChars, minChars: c.minChars });
  if (!clean.ok) return { ok: false, reason: clean.reason };
  return { ok: true, text: clean.text, model: res?.model || c.model, usage: res?.usage || null };
}

/** 记一次已发：追加到账本，只留最近 200 条。失败返回原因不抛。 */
export function recordPost({
  root = '', cfg = {}, at = Date.now(), text = '', target = '', meta = {}, fsImpl = fs
} = {}) {
  const c = resolveSocialConfig(cfg);
  const file = absPath(root, c.ledger);
  const atMs = Number(at);
  try {
    const posts = readLedger({ root, cfg, fsImpl });
    posts.push({
      at: Number.isFinite(atMs) ? atMs : Date.now(),
      groupId: c.groupId,
      text: String(text ?? '').slice(0, 200),
      target: String(target ?? ''),
      meta: meta && typeof meta === 'object' ? meta : {}
    });
    const kept = posts.slice(-LEDGER_KEEP);
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fsImpl.writeFileSync(tmp, JSON.stringify({ version: 1, posts: kept }, null, 2), 'utf8');
    fsImpl.renameSync(tmp, file);
    return { ok: true, count: kept.length, file };
  } catch (e) {
    return { ok: false, reason: 'write-failed:' + String(e?.message ?? e).slice(0, 80) };
  }
}

/**
 * 一次完整的"她自己在群里说一句"。
 * 顺序固定：闸门 → 生成 → 外发 → 记账。任何一步不过都 posted:false，
 * 且闸门不过时 runner 一次都不会被调用（默认关时这是常态路径）。
 * @returns {Promise<{posted:boolean, reason?:string, text?:string, execution?:object}>}
 */
export async function maybeSocialPost({
  root = '', cfg = {}, at = Date.now(), runner = null, theme = null,
  context = {}, emotions = null, chat = null, log = () => {}, text = null, privateBusyAt = null, skipWhere = false
} = {}) {
  try {
    const c = resolveSocialConfig(cfg);
    const gate = socialGate({ root, cfg, at, emotions, privateBusyAt, skipWhere });
    if (!gate.allow) return { posted: false, reason: gate.reason };

    // 2026-12-08 意愿层：她已经在「想不想说」那一步把话想好了，就直接用她的话。
    // 不再第二次让模型"以群成员身份"改写——那样说出来的是提示词，不是她。
    let said;
    if (typeof text === 'string' && text.trim()) {
      const clean = sanitizeNoteText(text, { maxChars: c.maxChars, minChars: c.minChars });
      if (!clean.ok) return { posted: false, reason: 'text-' + clean.reason };
      said = { ok: true, text: clean.text, model: 'will' };
    } else {
      said = await generateSocialMessage({ theme, context, cfg, chat, log, at });
    }
    if (!said.ok) return { posted: false, reason: said.reason };

    // 没有可用的外发执行器 → 绝不自建通道（本模块不碰网络）。
    if (!runner || typeof runner.runEgressOnce !== 'function') {
      return { posted: false, reason: 'no-runner' };
    }

    const target = `group:${c.groupId}`;
    const res = await runner.runEgressOnce({
      action: 'group_message',
      to: target,
      content: said.text,
      at,
      presence: null
    });
    const execution = res?.execution && typeof res.execution === 'object' ? res.execution : res;
    const outcome = String(execution?.outcome ?? 'unknown');
    // 只有真发出去（outcome==='ok'）才记账：拒绝/冻结/失败都不算"说过"。
    if (outcome !== 'ok') return { posted: false, reason: 'egress-' + outcome, text: said.text, execution };

    const rec = recordPost({
      root, cfg, at, text: said.text, target,
      meta: { model: said.model ?? null, arcId: context.arcId ?? null }
    });
    if (!rec.ok) log(`[social] 已发但记账失败：${rec.reason}`);
    return { posted: true, text: said.text, execution };
  } catch (e) {
    return { posted: false, reason: 'error:' + String(e?.message ?? e).slice(0, 120) };
  }
}
