// 百炼（DashScope）统一客户端（2026-11-26）
//
// 为什么要有这个模块：好感度判定升级成「向量打底 + LLM 兜底」后，桥接需要两条
// 百炼通道——embeddings（语义近邻）与 chat（灰区定罪）。项目里 voice-asr.js 已经在
// 用百炼（读 DSH 凭据里的 BAILIAN_API_KEY），但没有可复用的通用客户端，这里补一个，
// 两边共用同一套取 key / 超时 / 降级逻辑。
//
// 硬约束：
//   · key 只在**运行时**从 DSH 凭据读，绝不写进代码、日志、返回值。
//   · 任何异常一律降级（返回 null / 空数组），绝不让外部调用失败连累消息流。
//   · 成本要能算：embeddings 与 chat 分开计，调用方自己记账。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const DEFAULT_CHAT_MODEL = 'qwen-flash';
const DEFAULT_EMBED_MODEL = 'text-embedding-v4';
const DEFAULT_TIMEOUT_MS = 30000;

let _cachedKey = null;

/**
 * 从 DSH 凭据里取百炼 key。
 * 注意：~/.dsh/dashscope-key.txt 里那把 sk-ws-... 对官方 dashscope 返回 401（实测），
 * 真正生效的是 .credentials.yaml 里的 BAILIAN_API_KEY，两者不是同一把 → 只认后者。
 */
export function readBailianKey() {
  if (_cachedKey) return _cachedKey;
  const p = path.join(os.homedir(), '.dsh', '.credentials.yaml');
  let raw = '';
  try { raw = fs.readFileSync(p, 'utf8'); } catch { return ''; }
  const m = /^\s*BAILIAN_API_KEY\s*:\s*['"]?([^'"\s#]+)/m.exec(raw);
  if (!m) return '';
  _cachedKey = m[1].trim();
  return _cachedKey;
}

/** 通用 JSON POST（带超时与降级）。 */
async function postJson(pathname, body, { timeoutMs = DEFAULT_TIMEOUT_MS, log = () => {} } = {}) {
  const key = readBailianKey();
  if (!key) { log('[百炼] 没有可用凭据（BAILIAN_API_KEY），跳过'); return null; }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(BASE + pathname, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body)
    });
    const text = await res.text();
    if (!res.ok) {
      log(`[百炼] HTTP ${res.status}: ${String(text).slice(0, 200)}`);
      return null;
    }
    try { return JSON.parse(text); } catch { return null; }
  } catch (e) {
    log(`[百炼] 调用失败：${e?.message ?? e}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 对话补全（OpenAI 兼容格式）。
 * @returns {Promise<{text:string, usage:object}|null>}
 */
export async function bailianChat({
  model = DEFAULT_CHAT_MODEL,
  system = '',
  prompt = '',
  messages = null,
  maxTokens = 1024,
  temperature = 0,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  log = () => {}
} = {}) {
  const msgs = messages || [
    ...(system ? [{ role: 'system', content: system }] : []),
    { role: 'user', content: prompt }
  ];
  const data = await postJson('/chat/completions', {
    model,
    messages: msgs,
    max_tokens: maxTokens,
    temperature
  }, { timeoutMs, log });
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string') { if (data) log('[百炼] 返回里没有正文'); return null; }
  return { text, usage: data.usage || {}, model: data.model || model };
}

/**
 * 文本向量化（OpenAI 兼容格式）。
 * @param {string|string[]} input
 * @returns {Promise<{vectors:number[][], usage:object}|null>}
 */
export async function bailianEmbed({
  model = DEFAULT_EMBED_MODEL,
  input,
  dimensions = 1024,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  log = () => {}
} = {}) {
  const arr = Array.isArray(input) ? input : [input];
  if (!arr.length || !arr[0]) return null;
  const data = await postJson('/embeddings', {
    model,
    input: arr,
    dimensions
  }, { timeoutMs, log });
  const vectors = (data?.data || []).map((d) => d.embedding).filter((v) => Array.isArray(v));
  if (!vectors.length) { if (data) log('[百炼] embedding 返回为空'); return null; }
  return { vectors, usage: data.usage || {}, model: data.model || model };
}

/** 余弦相似度（向量已归一化时等价于点积）。 */
export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export const BAILIAN_DEFAULTS = Object.freeze({
  chatModel: DEFAULT_CHAT_MODEL,
  embedModel: DEFAULT_EMBED_MODEL,
  dimensions: 1024
});

// ── 判官档位链（2026-12-13）─────────────────────────────────────────────
//
// 为什么不再只打百炼：判官是高频活（情感独立判定 500/天 + 亲和自评 60/天），
// 全压百炼烧券太快。本地网关的链能免费兜住，但网关降级只看 HTTP 成败——推理型
// 首档会「200 + 空正文」把整条链焊死。所以档位选择放在应用层：按能力从强到弱
// 依次试，空正文 / 非 JSON / 429 都算这一档不合格，换下一档；最后一档是百炼
// 的便宜档保底，保证判官不会整轮缺席。
//
// 硬约束：
//   · key 只在运行时从 DSH 凭据读，绝不进日志、返回值。
//   · 所有非百炼档必须显式关思考（否则推理模型吃掉 token 只回空正文）。
//   · 任何异常一律降级到下一档，全部失败返回 null，绝不抛。

/** 凭据缓存（按 key 名）。 */
const _credCache = new Map();

/** 从 DSH 凭据里取任意一把 key（只认 .credentials.yaml）。 */
export function readCredential(name) {
  const keyName = String(name || '').trim();
  if (!keyName) return '';
  if (_credCache.has(keyName)) return _credCache.get(keyName);
  const p = path.join(os.homedir(), '.dsh', '.credentials.yaml');
  let raw = '';
  try { raw = fs.readFileSync(p, 'utf8'); } catch { _credCache.set(keyName, ''); return ''; }
  const re = new RegExp('^\\s*' + keyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:\\s*[\'"]?([^\'"\\s#]+)', 'm');
  const m = re.exec(raw);
  const value = m ? m[1].trim() : '';
  _credCache.set(keyName, value);
  return value;
}

/**
 * 判官档位表。模型名带的能力差异靠 extraBody 抹平：
 *   · GLM 系 → thinking:{type:'disabled'}
 *   · Qwen / 天翼 → enable_thinking:false
 *   · 百炼官方 → 无需特殊字段
 */
const TIER_PROVIDERS = Object.freeze({
  modelscope: {
    url: 'https://api-inference.modelscope.cn/v1/chat/completions',
    keyEnv: 'MODELSCOPE_ACCESS_TOKEN',
    extraBody: (model) => (/glm/i.test(model) ? { thinking: { type: 'disabled' } } : { enable_thinking: false })
  },
  teleai: {
    url: 'https://api-maas.teleai.com.cn/v1/chat/completions',
    keyEnv: 'TELEAI_API_KEY',
    extraBody: () => ({ enable_thinking: false })
  },
  zhipu: {
    url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    keyEnv: 'ZHIPU_API_KEY',
    extraBody: () => ({ thinking: { type: 'disabled' } })
  },
  // WorkBuddy（腾讯 CodeBuddy）→ 本地 workbuddy2api 双号池（/srv/WorkBuddy2API）。
  // 2026-12-17 收成两个号：老大只给了 acc1(8787)、acc3(8789) 两份凭据，
  // acc2(8788)/acc4(8790) 是旧四号池的空壳、上游稳定 401，留在池子里每轮白跑一次往返。
  // 每个端口一个号、各自独立 session；这里不读 key（keyless），由 rotateWorkbuddyUrls 轮转起点。
  workbuddy: {
    urls: [
      'http://127.0.0.1:8787/v1/chat/completions',
      'http://127.0.0.1:8789/v1/chat/completions'
    ],
    keyEnv: '',
    keyless: true,
    extraBody: () => ({})
  },
  bailian: {
    url: BASE + '/chat/completions',
    keyEnv: 'BAILIAN_API_KEY',
    extraBody: () => ({})
  }
});

/**
 * 默认档位链：实测 2026-12-13（关思考后，同一组判官输入）
 *   teleai/xing4.1-preview    0.7–1.2s  JSON OK（冷启动 12s），免费券，最稳 → 打头
 *   zhipu/glm-4.5-flash       1.4–4.5s  JSON OK，免费档，独立额度
 *   workbuddy/deepseek-v4.1-flash 0.9s JSON OK，0 积分，四号池共用额度 → 只占一档
 *   modelscope/ZhipuAI/GLM-5.2 1.0–1.9s JSON OK，但渠道常 429（靠 90s 冷却吸收）
 *   modelscope/Qwen3.5-397B   2.3s，偶发 429
 *   bailian/qwen-flash        付费但最便宜，兜底
 * 实测被淘汰的：zhipu/glm-4.7-flash（8.3s 且 429）、deepseek-chat（0.4s 但比 qwen-flash 贵）。
 * ⚠️ 同厂商的多个模型不要拆成多档：workbuddy 下的 deepseek-v4.1-flash 与 hy4-flash 共用
 *    同一组号、同一套积分和同一个限频闸，拆两档不会多出额度，只会白耗判官 8 秒预算。
 *    模型级下线时才换：hy4-flash（1.99–2.44s，105–132 token）、hy4（1.80s，71 token）。
 */
export const JUDGE_TIER_DEFAULTS = Object.freeze([
  { provider: 'teleai', model: 'xing4.1-preview' },
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'workbuddy', model: 'deepseek-v4.1-flash' },
  { provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' },
  { provider: 'modelscope', model: 'Qwen/Qwen3.5-397B-A17B' },
  { provider: 'bailian', model: DEFAULT_CHAT_MODEL }
]);

/** 从模型输出里抠出第一个 JSON 对象；抠不到返回 null。 */
export function extractJsonObject(text) {
  const s = String(text || '');
  for (let i = s.indexOf('{'); i >= 0; i = s.indexOf('{', i + 1)) {
    // 括号配平（跳过字符串内的括号）
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < s.length; j += 1) {
      const ch = s[j];
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try { return JSON.parse(s.slice(i, j + 1)); } catch { break; }
        }
      }
    }
  }
  return null;
}

export const TIER_COOLDOWN_MS = 90 * 1000;

/** 429 短冷却表：provider/model → 解禁时间。模块级，进程内有效。 */
const _tierCooldown = new Map();

// ── WorkBuddy 号池轮转（2026-12-14）────────────────────────────────────
// 四个号各一个本地端口。判官量小（几百次/天），但要防"总打一个号"：
//   · 每次调用换起点（round-robin），四个号均摊；
//   · 同一档内最多再试一个号，避免单档吃掉整链预算；
//   · 某号 429 或连不上 → 该号冷却 60s，下一轮优先挑别的号。
// 社区口径（buddy-proxy / workbuddy2api-hub）：限频按账号隔离冷却、不在途并发，
// 所以这里是"号级冷却 + 串行"，不是并发抢。
const WB_TIER_COOLDOWN_MS = 60 * 1000;
// 2026-12-16：401/403 与 429 不是一类事。401 是「这个号的 session 掉了」（token 被上游拒），
// 60 秒后再打一百次也还是 401，只会每轮白耗一次尝试预算（四号池一轮最多试 2 个号，
// 全耗在坏号上等于这一档直接不可用）。故掉线号冷却 30 分钟，等人工重新登录。
const WB_DEAD_COOLDOWN_MS = 30 * 60 * 1000;
const _wbCool = new Map();
let _wbTurn = 0;

// 限频 / 限并发（2026-12-14，老大要求"别引发风控"）。
// 风控按账号 + 频率算，在途并发高是首要诱因。四道闸：
//   ① 整池并发 1：同一时刻只允许一条打到 WorkBuddy 池；
//   ② 整池滑动窗口 16 次/60s（实测情感判官单分钟峰值 7 次，留 2 倍余量）；
//   ③ 单号滑动窗口 8 次/60s（单号自己能扛住峰值，4 个号坏 3 个也不断炊）；
//   ④ 单号 429 / 连不上 → 冷却 60s（上面已有的 WB_TIER_COOLDOWN_MS）。
// 任一闸触发都只跳过这一档（不排队），判官会直接走下一档，不拖 8 秒预算。
// 注：限频按"分钟"算，不是按天；500 次/天只相当于 0.35 次/分，够用。
// 实测（12-14）：acc1 单号 10 秒间隔 ×6 + 3 秒间隔 ×20，26 次全 200、0 个 429；
// 但 3 秒间隔时延迟从 ~1.6s 上浮到 2.1-4.1s，说明已接近上游排队点，故取 20 次/分的一半作安全上限。
const WB_LIMITS = Object.freeze({
  maxInflight: Math.max(1, Number(process.env.WB_MAX_INFLIGHT) || 1),
  poolPerMin: Math.max(1, Number(process.env.WB_POOL_PER_MIN) || 16),
  perAccPerMin: Math.max(1, Number(process.env.WB_ACC_PER_MIN) || 8),
  windowMs: 60 * 1000
});
let _wbInflight = 0;
let _wbPoolHits = [];
const _wbAccHits = new Map();

function pruneWindow(arr, now) {
  const cut = now - WB_LIMITS.windowMs;
  while (arr.length && arr[0] <= cut) arr.shift();
  return arr;
}

/** 整池闸：返回 'busy' | 'rate-limited' | ''（空串=放行）。 */
function wbPoolGate(now = Date.now()) {
  if (_wbInflight >= WB_LIMITS.maxInflight) return 'busy';
  _wbPoolHits = pruneWindow(_wbPoolHits, now);
  if (_wbPoolHits.length >= WB_LIMITS.poolPerMin) return 'rate-limited';
  return '';
}

/** 单号闸：该号窗口内已满则返回 true。 */
function wbAccLimited(url, now = Date.now()) {
  const hits = pruneWindow(_wbAccHits.get(url) || [], now);
  _wbAccHits.set(url, hits);
  return hits.length >= WB_LIMITS.perAccPerMin;
}

function rotateWorkbuddyUrls(urls) {
  const now = Date.now();
  const alive = urls.filter((u) => (_wbCool.get(u) || 0) <= now);
  const pool = alive.length ? alive : urls.slice();
  const start = _wbTurn++ % pool.length;
  return pool.slice(start).concat(pool.slice(0, start));
}

/** 测试用：清空 WorkBuddy 号冷却、轮转指针、限频窗口与在途计数。 */
export function resetWorkbuddyPool() {
  _wbCool.clear();
  _wbTurn = 0;
  _wbInflight = 0;
  _wbPoolHits = [];
  _wbAccHits.clear();
  for (const u of TIER_PROVIDERS.workbuddy.urls) _wbAccHits.set(u, []);
}

/** 测试用：清空冷却表。 */
export function resetTierCooldown() { _tierCooldown.clear(); }

/** 诊断用：WorkBuddy 号池当前冷却状态（端口 → 剩余秒数；0 表示可用）。 */
export function workbuddyCooldowns(now = Date.now()) {
  const out = {};
  for (const u of TIER_PROVIDERS.workbuddy.urls) {
    const until = _wbCool.get(u) || 0;
    out[u.replace(/^.*?:(\d+)\/.*$/, '$1')] = until > now ? Math.ceil((until - now) / 1000) : 0;
  }
  return out;
}

const cooldownKeyOf = (provider, model) => `${provider}/${model}`;

/**
 * 按能力顺序逐个试档，第一档合格即返回。
 * 合格 = HTTP 2xx + 有正文 +（requireJson 时）能抠出 JSON。
 *
 * 两道刹车（2026-12-13）：
 *   · 每档独立上限 tierTimeoutMs，整链共享总预算 totalBudgetMs，预算用完直接跳兜底档——
 *     不然链一长，最坏延迟就是「档数 × 单档超时」，能把判官拖到几十秒。
 *   · 429 记 90 秒冷却：配额问题不是这条请求的问题，反复撞只会每轮白等一次；
 *     冷却只跳过非兜底档，保证最后那条兜底始终有机会。
 *
 * @returns {Promise<{text:string, provider:string, model:string, tried:Array}|null>}
 */
export async function tierChat({
  tiers = JUDGE_TIER_DEFAULTS,
  system = '',
  prompt = '',
  messages = null,
  maxTokens = 800,
  temperature = 0,
  timeoutMs = 30000,
  tierTimeoutMs = 4000,
  totalBudgetMs = 8000,
  requireJson = false,
  resolveKey = readCredential,
  log = () => {}
} = {}) {
  const msgs = messages || [
    ...(system ? [{ role: 'system', content: system }] : []),
    { role: 'user', content: prompt }
  ];
  const list = Array.isArray(tiers) && tiers.length ? tiers : JUDGE_TIER_DEFAULTS;
  const tried = [];
  const budget = Math.max(2000, Math.min(Number(totalBudgetMs) || 8000, timeoutMs));
  const deadline = Date.now() + budget;

  for (let i = 0; i < list.length; i += 1) {
    const tier = list[i];
    const last = i === list.length - 1;
    const provider = String(tier?.provider || '');
    const model = String(tier?.model || '');
    const cfg = TIER_PROVIDERS[provider];
    if (!cfg) { tried.push({ provider, model, ok: false, why: 'unknown-provider' }); continue; }
    const key = cfg.keyless ? 'local' : resolveKey(cfg.keyEnv);
    if (!key && !cfg.keyless) { tried.push({ provider, model, ok: false, why: 'no-key' }); continue; }

    const ck = cooldownKeyOf(provider, model);
    const coolUntil = _tierCooldown.get(ck) || 0;
    if (!last && coolUntil > Date.now()) {
      tried.push({ provider, model, ok: false, why: 'cooldown' });
      log(`[判官档] ${provider}/${model} 冷却中（剩 ${Math.ceil((coolUntil - Date.now()) / 1000)}s），跳过`);
      continue;
    }

    const remain = deadline - Date.now();
    if (!last && remain < 600) {
      tried.push({ provider, model, ok: false, why: 'budget-out' });
      log(`[判官档] ${provider}/${model} 总预算用完，跳过`);
      continue;
    }
    // 兜底档总留 3 秒机会：宁可超一点点预算，也别让判官整轮缺席。
    const perTier = last
      ? Math.max(tierTimeoutMs, Math.min(timeoutMs, Math.max(remain, 0) + 3000))
      : Math.max(800, Math.min(tierTimeoutMs, remain));

    const t0 = Date.now();
    let http = 0, content = '', why = '';
    const isPool = Array.isArray(cfg.urls) && cfg.urls.length > 0;
    // 整池闸：并发 1 + 整池限频。触发就整档跳过，不排队（判官走下一档更快）。
    if (isPool) {
      const gate = wbPoolGate();
      if (gate) {
        tried.push({ provider, model, ok: false, why: gate });
        log(`[判官档] ${provider}/${model} ${gate === 'busy' ? '已有请求在途（并发上限）' : '整池触到限频'}，本档跳过`);
        continue;
      }
      _wbPoolHits.push(Date.now());
      _wbInflight += 1;
    }
    try {
    // 普通档只有 1 个 url；WorkBuddy 是四号池，按轮转起点取，单档最多再试 1 个号。
    const urlList = Array.isArray(cfg.urls) && cfg.urls.length
      ? rotateWorkbuddyUrls(cfg.urls).slice(0, 2)
      : [cfg.url];
    for (let ui = 0; ui < urlList.length; ui += 1) {
      const target = urlList[ui];
      // 单号闸：该号 60s 内已经打满，直接跳过它（换下一个号或下一档）。
      if (isPool) {
        if (wbAccLimited(target)) {
          log(`[判官档] ${provider}/${model} 号 ${ui + 1}/${urlList.length} 单号限频，跳过`);
          why = why || 'acc-rate-limited';
          continue;
        }
        const hits = _wbAccHits.get(target) || [];
        hits.push(Date.now());
        _wbAccHits.set(target, hits);
      }
      const sliceMs = Math.max(600, Math.floor(perTier / urlList.length));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), sliceMs);
      let h = 0, c = '', w = '';
      try {
        const res = await fetch(target, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          body: JSON.stringify({
            model,
            messages: msgs,
            max_tokens: maxTokens,
            temperature,
            ...cfg.extraBody(model)
          })
        });
        h = res.status;
        const raw = await res.text();
        let data = null;
        try { data = JSON.parse(raw); } catch { w = 'bad-body'; }
        if (!res.ok) w = 'http-' + res.status;
        const cc = data?.choices?.[0]?.message?.content;
        if (typeof cc === 'string') c = cc;
      } catch (e) {
        w = e?.name === 'AbortError' ? 'timeout' : 'fetch-fail';
      } finally {
        clearTimeout(timer);
      }
      http = h;
      if (cfg.urls && (h === 429 || w === 'fetch-fail')) {
        _wbCool.set(target, Date.now() + WB_TIER_COOLDOWN_MS);
      }
      // 2026-12-16：401/403 = 该号 session 掉线（上游拒 token），不是限频。
      // 冷却 30 分钟并明确点名端口，让人一眼知道该去重登哪个号。
      if (cfg.urls && (h === 401 || h === 403)) {
        _wbCool.set(target, Date.now() + WB_DEAD_COOLDOWN_MS);
        log(`[WorkBuddy 号池] ${target} 掉线（http-${h}：session 被上游拒），冷却 30 分钟；该号需重新登录`);
      }
      if (!w && !c.trim()) w = 'empty-content';
      if (!w && requireJson && !extractJsonObject(c)) w = 'not-json';
      if (!w) { content = c; why = ''; break; }
      why = w;
      if (urlList.length > 1) log(`[判官档] ${provider}/${model} 号 ${ui + 1}/${urlList.length} 不合格(${w})，换下一个号`);
    }

    if (http === 429) _tierCooldown.set(ck, Date.now() + TIER_COOLDOWN_MS);
    if (!why && !content.trim()) why = 'empty-content';
    if (!why && requireJson && !extractJsonObject(content)) why = 'not-json';
    const ms = Date.now() - t0;
    tried.push({ provider, model, ok: !why, http, ms, why });

    if (!why) {
      log(`[判官档] ${provider}/${model} 命中 ${ms}ms`);
      return { text: content, provider, model, tried };
    }
    log(`[判官档] ${provider}/${model} 不合格(${why}) ${ms}ms，换下一档`);
    } finally {
      if (isPool) _wbInflight = Math.max(0, _wbInflight - 1);
    }
  }
  log('[判官档] 全档不可用：' + tried.map((t) => `${t.provider}/${t.model}:${t.why || 'ok'}`).join(', '));
  return null;
}
