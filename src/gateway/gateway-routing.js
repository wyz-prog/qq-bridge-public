// 网关路由的规则：鉴权 / 模型链选择 / 会话键 / 视觉档白名单 / 窗口估算（2026-12-12 从 bridge.js 的 startConsoleServer 里搬出来）
//
// 为什么搬：这几段一共 110 行，却决定了四件"错了很难当场看出来"的事——
//   ① 谁能调网关（用途 key 与 housekeeping key 的边界）
//   ② 某个别名走哪条模型链（视觉档为什么只放两家）
//   ③ 两次请求算不算同一个会话（粘性钉档能不能命中）
//   ④ 一次请求算多少 token、哪个档算"能读图"（估错就 413，或把图片档全过滤掉）
// 它们原来是 10564 行匿名处理器肚子里的闭包，只能靠起整个 bridge 才能碰，等于测不到。
// 现在依赖全部由调用方注入（credential / keysDoc / cfg / resolveModelChain / crypto），
// 测试可以直接喂假配置，不需要真 key、不碰真实 state。
//
// 行为与搬出来之前逐字一致；注释里的日期与判断保留，那是当时的取舍记录。

import cryptoDefault from 'node:crypto';

/**
 * 网关鉴权：先认 housekeeping key，再认用途 key（gateway-keys.json）。
 *
 * @param {object} req  http.IncomingMessage（只读 headers.authorization）
 * @param {object} opts
 * @param {(name: string) => string} opts.credential 读凭据，如读 HOUSEKEEPING_API_KEY
 * @param {() => {keys: Record<string, object>}} opts.keysDoc 取用途 key 文档
 * @returns {{ok: true, keyName: string, aliases: string[], dailyRequestLimit?: number, dailyTokenLimit?: number}
 *          | {ok: false, status: number, message: string}}
 */
export function gatewayAuth(req, { credential, keysDoc }) {
  const header = String(req?.headers?.authorization ?? '');
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!given) return { ok: false, status: 401, message: 'missing api key' };
  let hk = '';
  try { hk = String(credential('HOUSEKEEPING_API_KEY') ?? ''); } catch { hk = ''; }
  if (hk && given === hk) {
    // 2026-12-10（A 方案）：这把 key 原来只放行 auto/housekeeping/vision。
    // 聊天改走网关后，DSH 侧同一个 provider 凭据也要能调 private/group 别名——
    // 不另发新 key 的原因：DSH 的凭据索引只认它自己那套登记（新加的 env 名会被静默忽略，
    // 表现为 session/model-unavailable），而这把 key 本来就是「本机 DSH ↔ 本地网关」专用，
    // 网关只听回环，权限面没有扩大。
    return { ok: true, keyName: 'housekeeping', aliases: ['auto', 'housekeeping', 'vision', 'private', 'group'] };
  }
  const doc = keysDoc();
  const rec = doc.keys[given];
  if (!rec) return { ok: false, status: 401, message: 'invalid api key' };
  return {
    ok: true,
    keyName: String(rec.name || 'key'),
    // vision 对所有用途 key 开放：它只是一条「直连视觉档」的路由，不改变用途归属。
    aliases: [...(Array.isArray(rec.aliases) ? rec.aliases.map(String) : []), 'vision'],
    dailyRequestLimit: Number(rec.dailyRequestLimit) || 0,
    dailyTokenLimit: Number(rec.dailyTokenLimit) || 0,
  };
}

/**
 * 别名 → 模型链。auto/housekeeping 用 housekeepingChain；group/private/scripts 走 resolveModelChain；
 * vision 优先读 cfg.dsh.gateway.visionChain，没有就用实测能读图的两档兜底。
 *
 * @param {string} alias
 * @param {object} opts
 * @param {object} opts.cfg  运行配置（只读 dsh.housekeepingChain / dsh.gateway）
 * @param {(key: string) => Array} opts.resolveModelChain
 * @returns {Array<{provider: string, model: string}>}
 */
export function gatewayChainOf(alias, { cfg, resolveModelChain }) {
  if (alias === 'auto' || alias === 'housekeeping') {
    return (Array.isArray(cfg.dsh?.housekeepingChain) ? cfg.dsh.housekeepingChain : [])
      .filter((e) => e && e.provider && e.model);
  }
  if (alias === 'group') {
    try { return resolveModelChain('group:__gateway__') || []; } catch { return []; }
  }
  if (alias === 'private' || alias === 'scripts') {
    try { return resolveModelChain('private:__gateway__') || []; } catch { return []; }
  }
  if (alias === 'vision') {
    const g = (cfg.dsh && cfg.dsh.gateway && typeof cfg.dsh.gateway === 'object') ? cfg.dsh.gateway : {};
    if (Array.isArray(g.visionChain)) {
      return g.visionChain
        .filter((e) => e && e.provider && e.model)
        .map((e) => ({ provider: String(e.provider), model: String(e.model) }));
    }
    // 只放「网关直连实测能读图」的档：1M 免费档优先，百炼付费兜底。
    // zhipu 直连端点只吃 text（实测 400：content.type 仅允许 text），不放进链里。
    return [
      { provider: 'our-free-model', model: 'nvidia/nemotron-3.5-super-vl:free' },
      { provider: 'bailian', model: 'deepseek-v4.1-flash' },
    ];
  }
  return [];
}

/**
 * 会话键：显式头 > OpenAI 的 user 字段 > 内容指纹。
 * 指纹取「model + 首条 user 前 200 字」（2026-12-10 起不再掺 system，理由见下）。
 *
 * @param {object} payload  请求体
 * @param {object} req      http.IncomingMessage
 * @param {object} [opts]
 * @param {object} [opts.crypto] 注入 crypto，默认 node:crypto
 * @returns {{key: string, kind: 'header'|'user'|'fingerprint'}}
 */
export function gatewaySessionKeyOf(payload, req, { crypto = cryptoDefault } = {}) {
  const hdr = ['x-bridge-session', 'x-session-id', 'x-conversation-id', 'x-request-session']
    .map((h) => String(req?.headers?.[h] || '').trim())
    .find(Boolean);
  if (hdr) return { key: `h:${hdr}`, kind: 'header' };
  const user = String(payload?.user || '').trim();
  if (user && user !== 'anonymous') return { key: `u:${user}`, kind: 'user' };
  const msgs = Array.isArray(payload?.messages) ? payload.messages : [];
  const firstOf = (role) => {
    const m = msgs.find((x) => String(x?.role || '') === role);
    const c = m?.content;
    if (typeof c === 'string') return c.slice(0, 200);
    if (Array.isArray(c)) {
      return c.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('').slice(0, 200);
    }
    return '';
  };
  // 2026-12-10：指纹**只取 model + 首条 user**，不再掺 system。
  // 原因：DSH 的 qq-chat 预设会在 system 里带上「现在几点」这类每轮都变的行，
  // 掺进去等于每轮换一个新会话键 → 粘性钉档永远命中不了（实测同一轮 agent 两次请求
  // 拿到两个不同的 f: 键，pin 全空）。首条 user 在本会话里是稳定的（历史只追加），
  // 且桥接自造的 prompt 首行带【会话令牌】，不同会话天然不会撞键。
  // 代价：上下文压缩后首条 user 变成摘要 → 键会换新（可接受：新键从链头重新评估）。
  const raw = `${String(payload?.model || '')}\u0000${firstOf('user')}`;
  const h = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  return { key: `f:${h}`, kind: 'fingerprint' };
}
/**
 * 视觉档白名单：哪些「provider/model」算作能读图。
 * 配置里给 gatewayVisionCapable 就用它（逐项 trim，空串丢弃），否则用网关直连实测能读图的两档。
 * 为什么要有白名单：图片请求被塞进不能读图的档，上游会静默忽略图片或 400，
 * 表现成「她看不见图」，而不是报错。
 *
 * @param {object} cfg 运行配置（只读 socialV2.media.imageDescribe.gatewayVisionCapable）
 * @returns {Set<string>} 形如 'provider/model'
 */
export function gatewayVisionTiers(cfg) {
  const m = cfg.socialV2?.media?.imageDescribe || {};
  const override = Array.isArray(m.gatewayVisionCapable) ? m.gatewayVisionCapable : null;
  if (override) {
    const set = new Set();
    for (const s of override) {
      const t = String(s || '').trim();
      if (t) set.add(t);
    }
    return set;
  }
  return new Set([
    'our-free-model/nvidia/nemotron-3.5-super-vl:free',
    'bailian/deepseek-v4.1-flash',
  ]);
}

/**
 * 请求前估算 token（窗口过滤用）。
 * 口径：字符数 / 2 + 1024 余量；图片只给 1024 固定预算——
 * 别把 base64 长度当 token：1MB 图能虚报 50 万 token，结果所有档都被窗口过滤掉，图片请求永远 413。
 *
 * @param {object} payload 请求体
 * @returns {number} 估算值；payload 结构异常时返回 0（宁可放行，也别把所有档都过滤掉）
 */
export function gatewayEstimateTokens(payload) {
  try {
    const msgs = Array.isArray(payload?.messages) ? payload.messages : [];
    let chars = 0;
    for (const m of msgs) {
      if (typeof m?.content === 'string') { chars += m.content.length; continue; }
      if (!Array.isArray(m?.content)) continue;
      for (const p of m.content) {
        if (typeof p?.text === 'string') chars += p.text.length;
        else if (p?.type === 'image_url' || p?.type === 'image') chars += 1024;
        else chars += JSON.stringify(p ?? '').length;
      }
    }
    return Math.ceil(chars / 2) + 1024;
  } catch { return 0; }
}

/**
 * 网关健康排序（smartOrder）：在候选链里按「近窗失败数」把更稳的档往前排。
 *
 * 2026-12-20 补一条硬约束：纯文本通道档（noToolTiers，只回正文、不产结构化 tool_calls）
 * 已经在 resolveModelChain 里沉到链尾兜底；健康排序**不能**再按健康分把它捞回队首——
 * 否则一个零失败、只会说话的档会被顶成聊天主档，模型在正文抱怨「工具没挂上」，
 * 而工具其实早已挂进会话 schema。促销段（promoHead 之前）原样不动，排序只作用于其后。
 *
 * @param {Array<{provider: string, model: string}>} chain 前置过滤后的候选链
 * @param {object} opts
 * @param {number} [opts.promoHead=0] 促销段长度（前 promoHead 档不参与重排）
 * @param {(e: object) => number} [opts.badOf] 取一档的近窗失败数
 * @param {Set<string>} [opts.noToolTiers] 纯文本通道档集合（'provider/model'，静态名单）
 * @param {Set<string>} [opts.noToolProviders] 纯文本通道 provider 集合（直连旁路，provider 级）
 * @returns {Array<object>} 新链：促销段 + usable 段（按 bad 升序、原序兜底）+ parked 段（原序沉尾）
 */
export function rankGatewayChain(chain, { promoHead = 0, badOf = () => 0, noToolTiers = new Set(), noToolProviders = new Set() } = {}) {
  const src = Array.isArray(chain) ? chain : [];
  const head = src.slice(0, promoHead);
  const rest = src.slice(promoHead);
  const usable = [];
  const parked = [];
  rest.forEach((e, i) => {
    const tier = `${e.provider}/${e.model}`;
    const isParked = noToolProviders.has(String(e.provider)) || noToolTiers.has(tier);
    (isParked ? parked : usable).push({ e, i });
  });
  usable.sort((a, b) => (badOf(a.e) - badOf(b.e)) || (a.i - b.i));
  return head.concat(usable.map((x) => x.e), parked.map((x) => x.e));
}

