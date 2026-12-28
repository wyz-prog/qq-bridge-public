// 额度作用域策略（2026-12-01 老大：「不同模型档位采取不同策略」）
//
// 为什么要有这个模块：各 provider 的额度计量口径根本不同，一刀切两头错——
//   · 403 就封厂 → 误伤同厂备胎。11-30 实锤：魔搭 GLM-5.2 撞日限，报错文本带 403，
//     被判成「账号级」→ 整个 modelscope 隔离到次日 00:05；而同时同厂 Qwen3.5-397B
//     探针 PASS、真能出话。整厂连坐把还能用的备胎一起废了 24 小时。
//   · 一律不封厂 → 真·账号耗尽后每分钟重撞。qoder `code 110 Billing daily count exceeded`、
//     果办积分、loomy 每日 5000 分都是账号级，不封厂就会反复撞墙、把额度探测光。
// 所以按 provider 声明「额度作用域」，判定收敛到一个纯函数，bridge.js 与审计脚本共用一份，
// 不再三处各写一段正则（11-30 的误封有一半就是三份判定漂移出来的）。
import { normalizeProviderId } from './bridge-pure-utils-misc.js';
//
// 查证口径（12-01 00:10，留档 config > dsh.modelChainPolicy.quotaScopeNote）：
//   魔搭 ModelScope：单模型独立上限 ≤500 次/日 ＋ 账号总池 2000 次/日 → hybrid
//   智谱 BigModel  ：额度按模型扣减（专属/通用额度不互覆盖），1302/1305 是账号级限速 → hybrid
//   天翼 TeleAI    ：10 亿 token 券绑死 Xing4.1-Preview 单模型，官方写明不可跨模型 → model
//   qoder/果办/loomy/dumate/灵犀：积分或余额按账号算 → account（默认）
//   hfapi          ：铁律保护，永不整厂（只短冷却 + 探针放行）→ protected
//
// 2026-12-02 16:42 老大新口径（收口上面这张表）：
//   「以后除了魔塔那种单独模型限额的，像其他厂家不同模型共享额度限制就按厂家算，不按模型档位算。」
//   → 只有 modelscope / modelscope2 保留 hybrid（单模型限额是例外）；
//     zhipu / bailian / teleai 一律改 account（共享额度 → 撞额度封整厂，同厂档一起歇）。
//   纯限流（1302/1305/429/访问量过大）仍走 rateOnly 分钟级冷却，不进隔离，不受本口径影响；
//   模型下线/付费池没钱（MODEL_SCOPED_QUOTA_RE）仍只封本档——那是「档不存在」不是「额度共享」。

// 日级硬墙：当天不可恢复，只有次日重置（或换 key / 充值）才会好。
// 与「分钟级限流」分开处理是 11-04 最大的省额度改动——旧版把 700/700 也当限流，
// 2 分钟后就放行，一小时撞几十次，一晚上白撞近 600 次。
// 2026-11-20 补 qoder：`429 ... code 110 "Billing daily count exceeded"` 是日计数硬墙
// （不是分钟级限流），但旧判据只认 daily request(s)，被 RATE_ONLY 的 `\b429\b` 拦成
// 60s 短冷却 → 每分钟重撞、探针 ping 通过就解禁回链首 → 群聊整段「本轮运行失败」。
export const DAILY_HARD_RE = /daily[_\s-]?requests?|\d+\s*\/\s*\d+\s*requests\s+today|requests?\s+today|今日请求数|请求数已用|billing\s+daily\s+count|daily\s+count\s+exceeded/i;

// 纯限流/过载：只走分钟级退避，绝不升级成整厂长隔离。
// 1305 = 该模型访问量过大；1302 = 账号并发数过高（2026-12-01 补：它也不该封厂 24h，
// 封了整家等于把同厂所有还能用的档一起停掉，正确动作是冷却 + tightenProviderConcurrency）。
export const RATE_ONLY_RE = /1305|\b1302\b|访问量过大|稍后再试|rate.?limit|too.?many.?requests|\b429\b|频繁|overload/i;

/** 是否属于「分钟级限流/过载」——例外：真·额度与日计数硬墙不算，它们走长隔离/次日重置。 */
export function isRateOnlyFailure(why) {
  const s = String(why || '');
  if (/insufficient.?quota|余额不足|余额已用尽|账户余额|欠费|arrears/i.test(s)) return false;
  if (DAILY_HARD_RE.test(s)) return false;
  // 2026-12-18：带业务码的账号级风控/配额文案即便同时含「429」也不能当纯限流——
  // 现场：Trae 的报错正文是 `429: {"type":"rate_limit_error",…"code=4011, quota"}`，
  // 旧逻辑被 \b429\b 拦成 60s 短冷却 → 每分钟重撞一次配额墙；小浣熊 200108/200109 同理
  // （社区实测：封禁期内每次重试都被记成新的异常调用并延长封禁）。
  if (/配额未恢复|上游配额|\b4011\b|ACCOUNT_RESTRICTED|账号暂时受限|\b200108\b|\b200109\b/i.test(s)) return false;
  return RATE_ONLY_RE.test(s);
}

// 账号级文案（宽松版，account 作用域用）。含 401/403 —— 对账号级 provider，鉴权失败确实全废。
// 2026-12-18 补小浣熊风控码：200108/200109 是「整号定性」的账号级风控（社区口径 magpie-raccoon-auth 0.9.0），
// 命中后必须整厂隔离——只封档时同号其他档继续撞墙，每撞一次都被上游记成新的异常调用、延长封禁。
export const ACCOUNT_LEVEL_RE = /insufficient.?(quota|balance)|balance.?not.?enough|余额不足|余额已用尽|账户余额|欠费|arrears|\b1113\b|invalid.?api.?key|incorrect api key|unauthorized|authentication.?fail|\b(401|403)\b|\b200108\b|\b200109\b|ACCOUNT_RESTRICTED|账号暂时受限|非官方客户端/i;

// hybrid 的「升级整厂」白名单：只认账号级真事实（余额/欠费/密钥/总池）。
// 403/429/单模型额度**不在**这里——那正是 11-30 把整个魔塔误封 24 小时的原凶。
export const ACCOUNT_LEVEL_STRICT_RE = /insufficient.?(quota|balance)|balance.?not.?enough|余额不足|余额已用尽|账户余额|欠费|arrears|invalid.?api.?key|incorrect api key|unauthorized|authentication.?fail|未授权|密钥无效|总池|全局额度|账号.{0,6}(额度|配额).{0,6}(用尽|耗尽|超限)/i;

// 每种作用域对应的封禁动作：
//   model   → 只封这一档，同厂备胎照常；任何 403/429/额度文案都不升级
//   hybrid  → 默认只封档，只有命中 ACCOUNT_LEVEL_STRICT_RE 才封厂
//   account → 命中账号级文案或名单就封厂（旧行为，仍是默认，不擅自放宽）
//   （protected 不写进表，由 protectedProviders 名单决定）
export const QUOTA_SCOPE_TABLE = {
  modelscope: { scope: 'hybrid', note: '单模型≤500次/日 + 账号总池2000次/日' },
  modelscope2: { scope: 'hybrid', note: '魔搭第二号池，同口径' },
  // 2026-12-18：小浣熊（商汤 Raccoon Work）。200108/200109 是账号级风控而非限流，
  // 冷却期内任何重试都被记成新的异常调用并延长封禁 → 必须整厂隔离，且时长按下限单列
  // （200109≈4h、200108≈12h，见 bridge-quota-tier.js 的 raccoonRisk 分支）。
  raccoon: { scope: 'account', note: '200108/200109 整号定性风控，非限流；重试会延长封禁' },
  // 12-02 老大令：除魔搭外，共享额度厂家一律按厂家算（account）——原 hybrid/model 口径作废。
  zhipu: { scope: 'account', note: '12-02 改：不同模型共享额度→按厂家算；1302/1305 纯限流仍只冷却不隔离' },
  bailian: { scope: 'account', note: '12-02 改：共享额度按厂家算（原标「模型级额度」已作废）' },
  teleai: { scope: 'account', note: '12-02 改：共享额度按厂家算（原「10亿券绑死单模型」口径作废）' },
  qoder: { scope: 'account', note: 'code110 日计数按账号，零点重置', providerLevelRe: 'billing\\s+daily\\s+count|daily\\s+count\\s+exceeded' },
  officeace: { scope: 'account', note: '积分按账号（credits-cache）' },
  loomy: { scope: 'account', note: '每号每天 5000 积分' },
  // 百度（2026-12-01 00:22 老大纠正）：我们接的是**百度搭子 DuMate**，不是千帆 API。
  // 搭子是签到积分制（scripts/dumate-checkin.mjs，签到 +200/日，台账见 state/dumate-checkin.json），
  // 积分按账号算、不分模型 → account。千帆那套「17 款模型各 100 万 token」不适用（我们没接千帆）。
  dumate: { scope: 'account', note: '百度搭子：签到积分按账号（+200/日），非千帆 API' },
  'wps-lingxi': { scope: 'account', note: '余额按号' },
  // 2026-12-16 00:2x 根修「免费档被一次 429 连坐 24 小时」：
  // our-free-model 原来不在本表里，scopeOf 默认返回 account → 撞一次额度就按整厂故障处理，
  // kilo-auto/free 与 nvidia/nemotron 一起封 24h（STEPS[0]），而它们是两个独立的免费模型、
  // 各有各的日额度。现场代价：看图白名单里两个快档同时消失，只剩 modelscope 那个 5-7 分钟档，
  // 私聊一有图就 turn 卡 5 分钟、消息堆积。社区口径（Azure 官方 troubleshooting）明确
  // 「capacity-related 429 被误判成 quota 就导致错误处置」，这里按同一思路纠正：
  // 默认只封触发的这一档，只有真正命中账号级文案（余额/密钥/总池，见 ACCOUNT_LEVEL_STRICT_RE）才连坐。
  'our-free-model': { scope: 'hybrid', note: '2026-12-16 改：免费车道多模型，各模型独立免费日额度，撞额度不连坐同厂' },
};

export const QUOTA_SCOPES = ['protected', 'model', 'hybrid', 'account'];

// ── 上游「额度耗尽，引导去充值」的专属报文（2026-12-02）────────────────────────
// 现场：2026-12-01 22:17 qoder 连续 12 次 AUTH 失败，整个 provider 被隔离 3 天。
// 上游真实报文是
//   HTTP 403 {"code":"112","message":"{\"pricingUrl\":\"https://qoder.com.cn/pricing?client=qoder\"}"}
// ＝「这个号没额度了、引导去充值」，**不是凭据失效**。但 112 不在官方码表里（旧实现只认
// HTTP 状态）→ classifyHttpStatus(403) → 'auth' → 桥接判「密钥失效」→ 整厂隔离 3 天。
// 代价：群聊链第 2 档、私聊链第 4 档一起消失（一个号的额度问题连坐全厂）。
//
// 判据必须**同时**看到「引导充值/定价页」与「上游 401/403 或业务码 112」，缺一不认：
//   · 只认 pricingUrl → 真·鉴权失败（凭据失效也可能带链接）会被误吞成额度；
//   · 只认 403 → 全部 403（含排队、限流、内容审核）都变成额度；
//   · 只认 112 → 上游「协议半改」（clienttype 与 version 不配对）也报 403 code 112，
//     那是配置错、不是没额度（插件源码 hb:1226-1229 记录过同一教训）。
export const BILLING_WALL_RE = /pricingUrl|pricing\.qoder|充值|套餐到期/i;

/**
 * 这段文案是不是「上游额度耗尽，引导去充值」。
 * @param {string} text 上游报文全文（可以是外层信封 + 内层业务码）
 */
export function isUpstreamBillingWall(text) {
  const s = String(text ?? '');
  if (!BILLING_WALL_RE.test(s)) return false;
  return /\b40[13]\b/.test(s) || /\b112\b/.test(s) || /quota[._-]?exhausted/i.test(s);
}

/** 取某档的作用域声明。config 覆盖优先级：全档名 > provider 名 > 内置表 > 默认 account。 */
export function scopeOf(provider, tier, policy = {}) {
  const cfg = (policy && typeof policy === 'object') ? policy : {};
  const pv = normalizeProviderId(provider);
  const override = cfg[String(tier || '')] || cfg[String(pv || '')] || {};
  const base = QUOTA_SCOPE_TABLE[String(pv || '')] || {};
  // 合并而不是二选一：config 只写 scope 时，base 里的 providerLevelRe 不能丢。
  const entry = { ...base, ...override };
  const scope = String(entry.scope || 'account').toLowerCase();
  return { provider: String(pv || ''), scope, entry, note: entry.note || '' };
}

/**
 * 唯一判定入口。bridge.js 的三处封禁路径（quarantineTier / quarantineTierUntil / 硬故障）
 * 全部调它，审计脚本也调它，规则只有一份。
 * @returns {{provider:string, scope:string, promote:boolean, by:string}}
 *   promote=是否连坐整厂；by=依据（写进日志，便于事后回答「凭什么封了整家」）。
 */
export function resolveQuarantineScope({
  tier = '',
  provider = '',
  why = '',
  opts = {},
  policy = {},
  protectedProviders = new Set(),
  accountLevelProviders = new Set(),
  isRateOnly = () => false,
  isModelScoped = () => false,
} = {}) {
  const text = String(why || '');
  const pv = normalizeProviderId(String(provider || String(tier || '').split('/')[0] || ''));
  const { scope, entry } = scopeOf(pv, tier, policy);
  if (protectedProviders.has(pv)) {
    return { provider: pv, scope: 'protected', promote: false, by: '保护名单：只冷却不隔离' };
  }
  if (scope === 'model') {
    return { provider: pv, scope, promote: false, by: '模型级额度：同厂不连坐' };
  }
  // 纯限流优先于一切（保持旧行为：rateOnly 时即便显式 accountLevel 也不封厂）
  if (opts.rateOnly === true || isRateOnly(why)) {
    return { provider: pv, scope, promote: false, by: '纯限流：走分钟级冷却' };
  }
  if (isModelScoped(why)) {
    return { provider: pv, scope, promote: false, by: '模型级故障文案（下线/付费池）' };
  }
  if (scope === 'hybrid') {
    const re = entry.providerLevelRe ? new RegExp(String(entry.providerLevelRe), 'i') : ACCOUNT_LEVEL_STRICT_RE;
    const hit = re.test(text);
    return { provider: pv, scope, promote: hit, by: hit ? 'hybrid 命中账号级文案（总池/余额/密钥）' : 'hybrid 默认：仅本档' };
  }
  // account 作用域也允许 provider 自定义「什么文案算账号级」（如 qoder 的 Billing daily count）。
  const custom = entry.providerLevelRe ? new RegExp(String(entry.providerLevelRe), 'i').test(text) : false;
  // ── BILLING_WALL（2026-12-02）─────────────────────────────────────────────────
  // 「上游引导去充值」（403/401 + code 112 + pricingUrl）是**这个号没额度了**，
  // 不是「这家坏了」。qoder 的 scope 是 account，但 account 连坐的前提是
  // 「整家共用一个额度池」；qoder 是**多号同厂、每号各有积分**——
  // 一个号没额度不该把同厂其它号（以及同厂其它档）一起拖下水。
  // 现场代价：2026-12-01 22:17 这一个号的问题，让 qoder 整厂被隔离 3 天，
  // 群聊链第 2 档、私聊链第 4 档一起消失。
  // 所以：billing wall 一律**只封这一档**，不 promote 整厂；
  // 同厂的兄弟号由号池自己换号（插件侧已把 112 翻成 out-of-credit，见 qoder-billing-wall 补丁）。
  // 判据仍要求「引导充值字样 + 401/403 或 112」两条件同时成立，
  // 真·凭据失效（403 + code 105、无 pricingUrl）仍照旧连坐整厂。
  if (isUpstreamBillingWall(text)) {
    return { provider: pv, scope, promote: false, by: '上游引导充值（号级额度）：只封本档，同厂其它号照常可用' };
  }
  const hit = opts.accountLevel === true || custom || accountLevelProviders.has(pv) || ACCOUNT_LEVEL_RE.test(text);
  return { provider: pv, scope, promote: hit, by: hit ? '账号级文案/名单' : '未命中账号级' };
}
