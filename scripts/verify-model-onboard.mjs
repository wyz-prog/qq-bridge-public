#!/usr/bin/env node
/**
 * verify-model-onboard.mjs —— 新增模型「接入体检」
 *
 * 2026-11-09 接 hfapi 三档（hy4 / qwen3.8-flash / deepseek-v4-pro）时踩到的坑：
 * 加进 modelChain、加计价、加 provider 定义，看起来齐了，实际漏了三处，
 * 而且三处都**不报错**，只在几天后以 429 / 上下文爆窗口的形式出现。
 *
 * 本脚本把「接一档新模型必须同时改的地方」一次查完：
 *   ① modelWindows：普通侧 + hfapi-vision 侧都要登记（只补一边 → 私聊压缩配置用例红）
 *   ② compaction modelPolicies：每档要有独立策略，否则吃全局 0.8 兜底
 *      （1M 窗口要 800K 才压缩，单次摘要吃满 TPM 80% → 必撞 429003）
 *   ③ paidTiers 与计价表一致：付费档漏登记 → 群聊 before-paid 过滤放行
 *      免费档误登记 → 群聊白丢一个可用档
 *
 * 用法：
 *   node scripts/verify-model-onboard.mjs
 *   node scripts/verify-model-onboard.mjs --json
 *   node scripts/verify-model-onboard.mjs --provider hfapi
 *
 * 退出码 0 = 全部一致；1 = 有缺口（逐条列出该怎么补）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'js-yaml';
// 2026-11-24：patch 含 DSH 写的 `!!js` 行，原生 js-yaml 抛 unknown tag。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const optOf = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const ONLY = optOf('--provider', '');
const JSON_OUT = argv.includes('--json');

const CFG_PATH = path.join(ROOT, 'config.json');
const PATCH_PATH =
  optOf('--patch', '') ||
  process.env.DSH_PATCH ||
  path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');

if (!fs.existsSync(CFG_PATH)) {
  console.error(`找不到 config.json：${CFG_PATH}`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
const dsh = cfg.dsh || {};
const windows = dsh.modelWindows || {};
const policy = dsh.modelChainPolicy || {};
const paidTiers = new Set(policy.paidTiers || []);
const paidProviders = new Set(policy.paidProviders || []);

// 2026-11-20：以下 provider 由「已装插件」在运行期注册，cordis.patch.yml 的 providers 段里查不到，
// 静态体检必然误报「selectModel 会失败」。判据 = 插件目录在不在：插件一卸载，这条自动恢复成红。
//   wps-lingxi ← dsh-connect-lingxi（11-14 接入，凭据在 ~/.dsh/lingxi-vault，私聊链头 deepseek-v4.1-flash）
//
// 2026-12-01 补四家：G4 一直在报「cordis 里没有 provider 定义」，但逐个查过，它们都不是缺口，
// 是「插件运行期注册 provider」这条同一机制（cordis 的 providers 段是 llm-pi-ai 的静态目录，
// 插件自带路由的 provider 永远不在里面）。四家各自的反证：
//   · qoder     ← @dmh2002/dsh-connect-qoder。cordis 第 1285 行就有 `- id: dsh-connect-qoder`；
//                 ~/.dsh/.dshw-usage.json 里 qfmodel 记录了 634 次真实计费条目；
//                 bridge-stdout 20:08 还有「看图档自检 private → qoder/qfmodel」。
//   · raccoon   ← dsh-our-free-model 插件自带（src/plugins.js 第 560 行 `{ id: 'raccoon',
//                 providerId: 'llm-raccoon' }`）；sn-sensenova-6-8-flash 有 9 次用量、
//                 sn-glm-5-3-flash 有 3 次。
//   · teleagent ← dsh-connect-teleagent（lib 里注册 'teleagent'）；chat-lite 有 4 次用量。
//   · dumate    ← dsh-dumate-provider（其 cordis.patch.yml 注释：「registers the `dumate`
//                 provider route」，且带每日签到计时器）。
// 判据仍是「插件目录在不在」：卸载插件，这几条立刻退回红，不会被这张表长期糊住。
const PLUGIN_PROVIDER_PLUGINS = {
  'wps-lingxi': 'dsh-connect-lingxi',
  qoder: '@dmh2002/dsh-connect-qoder',
  raccoon: 'dsh-our-free-model',
  teleagent: 'dsh-connect-teleagent',
  dumate: 'dsh-dumate-provider',
};
const PROFILES_DIR = path.join(os.homedir(), '.dsh', 'profiles');
function pluginProviderInstalled(provider) {
  const pkg = PLUGIN_PROVIDER_PLUGINS[provider];
  if (!pkg) return false;
  try {
    return fs.readdirSync(PROFILES_DIR)
      .some((prof) => fs.existsSync(path.join(PROFILES_DIR, prof, 'node_modules', pkg, 'package.json')));
  } catch { return false; }
}

// ── 虚拟 provider 名单 ────────────────────────────────────────────
// 为什么需要这张表：本检查器靠「cordis.patch.yml 的 llm-pi-ai.providers 里有没有该 provider」
// 来判断 DSH 能否 selectModel。但有一类 provider 根本没有独立地址与密钥——请求由桥接转发回
// DSH 自身 baseUrl（见 bridge.js 的 router 分支），cordis 里自然不会注册它，于是永远误报
// 「cordis 里没有 provider 定义」。实测反证：router/loomy-glm 近 24h 83 步 0 重试。
// 新增同类 provider 时把名字加到这里即可，别去 cordis 里硬塞假 provider。
// 2026-12-16 补两家（同一机制，桥接自己就是那个"地址"）：
//   · gwchat    ← 本地网关别名（gwchat/group、gwchat/private），由 bridge 按 dsh.gateway 多档轮换，
//                 DSH 侧只有一个别名，cordis 的 providers 段永远查不到。
//   · workbuddy ← 本地 WorkBuddy2API 反代池（127.0.0.1:8787-8790，见 src/bailian-api.js 192 行），
//                 2026-12-15 接入 comment 已写明"上游只认 deepseek-v4.1-flash 这个名字"。
//                 它同样不是 cordis 静态 provider，而是桥接转发。
const VIRTUAL_PROVIDERS = new Set(['router', 'our-free-model', 'gwchat', 'workbuddy',
  // 2026-12-19 补：loomy-direct ← 讯飞 loomy 直连池（src/loomy-direct.js 内部直接 POST
  // https://loomyad.xunfei.cn/api/v1/chat/completions，三把 key 池内轮换），与 workbuddy 同机制：
  // 桥接自己就是那个「地址」，cordis 的 llm-pi-ai.providers 永远查不到它。
  // 但压缩策略仍必须登记 —— 2026-12-19 已补 cordis.patch.yml 的 modelPolicies
  // （thresholdRatio 0.0937 / defaultContextWindow 1048576）。
  'loomy-direct']);
// 2026-11-18 补 our-free-model：它是 dsh-our-free-model 插件自带 provider
// （@ebony-vinyl/dsh-our-free-model v2.8.3，插件自带 cordis.patch.yml 与 src/catalog.js），
// 与 dsh-router 的 router 完全同类 —— 不在 llm-pi-ai.providers 里注册，
// 所以 llm-pi-ai.providers 里永远查不到它，这不等于「selectModel 会失败」。
// 实测反证（2026-11-18）：state/bridge-stdout.log 里当天 14:28 / 14:35 / 14:49
// 三次真的选中 our-free-model/particle-ai/particle-1:free（识图档与限流降级档），
// 说明 DSH 能正常 selectModel 这一档。压缩策略仍必须登记（缺了会掉全局 0.8 → 撞 1261），
// 对方 2026-11-17 23:05 已登记（thresholdRatio 0.09375），故只跳过「provider 定义」这一项。

// ── 按「积分」计费、故意不登记 ¥/token 的档 ─────────────────────────
// 为什么不住价目表里写 0：Loomy 扣的是积分，不是 token。登记成 ¥0 会让
// 「before-paid 预算闸门」和「日预算闸门」同时失守（真花钱却不报警）。
// 宁可让 estimator 走兜底价保守高估（控制台会标 estimated），也别把闸门弄哑。
// 所以下面这条提示只是提醒「这里有个已知的估算项」，不是待修的缺口。
//
// 2026-11-16 补：华为云两档（码道 codearts / 果办 officeace）同样是积分制——
//   ~/.dsh/.huawei-connect/{codearts,officeace}-credits-cache.json 里记的是
//   remain/burnPerDay（分），不是 ¥；真实闸门是 credit-guard（按分配额与过期时间算），
//   不是 ¥ 预算。所以它们也属于「故意不登记」，别当缺口去补价目表。
const CREDIT_BASED_TIERS = new Set([
  'router/loomy-glm',
  'router/loomy-spark',
  'codearts/openpangu-2.0-pro',
  'codearts/deepseek-v4.1-flash',
  'officeace/openpangu-2.1-pro',
  // 2026-12-01 新上链的四档，逐个核对过计费方式，都不是「按 ¥/token 结算」：
  //   officeace/glm-5.3       华为云果办池积分（与 openpangu 同池、同本台账）
  //   qoder/qfmodel           Qoder 积分（插件带每日签到与积分读数）
  //   teleagent/chat-lite     电信星辰预览档（插件按签到额度限流）
  //   dumate/qwen38-flash      dumate 签到额度（插件带每日签到计时器）
  // 故意不登记 ¥0：它们真会扣额度，登记成 0 会让 before-paid 与日预算两道闸同时失守。
  'officeace/glm-5.3',
  'qoder/qfmodel',
  'teleagent/chat-lite',
  'dumate/qwen38-flash',
]);

// ── 收集「在用的档位」：两条链合并去重，顺序保持第一次出现的次序 ──
const chainTiers = [];
const seen = new Set();
// 哪些档真的在群聊链里（before-paid 过滤只作用于它），用于收紧「未登记付费档」提示
const groupChainKeys = new Set(
  (dsh.modelChain || []).filter((e) => e?.provider && e?.model).map((e) => `${e.provider}/${e.model}`)
);
const inGroupChain = (k) => groupChainKeys.has(k);
for (const item of [...(dsh.modelChain || []), ...(dsh.privateChain || [])]) {
  const p = item?.provider;
  const m = item?.model;
  if (!p || !m) continue;
  const key = `${p}/${m}`;
  if (seen.has(key)) continue;
  seen.add(key);
  chainTiers.push({ provider: p, model: m, key });
}

// ── --all：扫全量档位，堵住「新接入档没进链就漏检」的缝 ──────────────
// 2026-11-30：Intern-S2-Preview 只在 vision 白名单里、不在任何链，于是默认模式扫不到；
// 它静默吃全局 0.0983、触发点只有窗口的 10%。社区 dsh-compaction-basic 文档确认
// modelPolicies 是精确 provider+model 匹配（无通配），所以新档必须逐个登记。
// 本模式把 cordis 定义的全部档 + config.json modelWindows 的全部档纳入检查，
// 只报「缺独立策略」这一项（其余检查如计价/付费名单对未在用档无意义，会刷噪声）。
const ALL = argv.includes('--all');
if (ALL) {
  const seenAll = new Set(chainTiers.map((t) => t.key));
  for (const [key] of Object.entries(windows)) {
    if (seenAll.has(key) || key.startsWith('router/') || key.startsWith('our-free-model/')) continue;
    const slash = key.indexOf('/');
    if (slash <= 0) continue;
    const provider = key.slice(0, slash);
    seenAll.add(key);
    chainTiers.push({ provider, model: key.slice(slash + 1), key, allOnly: true });
  }
}

// ── 运行期注册的 provider：连接器插件 ──────────────────────────────
// 为什么需要这一层：codearts / officeace（华为云码道 / 果办）不是 cordis 里的静态 provider，
// 它们由华为云连接器插件在运行期注册，模型清单落在 ~/.dsh/.huawei-connect/。
// 旧逻辑只查 cordis 的 llm-pi-ai.providers，于是稳定误报「cordis 里没有 provider 定义」，
// 而同一时刻桥接日志里 officeace/openpangu-2.1-pro 正在正常接诊（chain[0]）。
// 这里把插件目录当第二真源读进来，并且能顺带验证「链上档是否真的在 enabled-models 里启用」。
const HC_DIR = process.env.DSH_HUAWEI_CONNECT || path.join(os.homedir(), '.dsh', '.huawei-connect');
const runtimeWindows = {};        // 'provider/model' -> contextWindow（来自 catalog.json）
const runtimeEnabled = new Set(); // 'provider/model'（来自 enabled-models.json）
const runtimeProviders = new Set();
let runtimeEnabledKnown = false;
try {
  const cat = JSON.parse(fs.readFileSync(path.join(HC_DIR, 'catalog.json'), 'utf8'));
  for (const [pid, v] of Object.entries(cat)) {
    if (pid === 'version') continue;
    if (!Array.isArray(v?.models)) continue;
    runtimeProviders.add(pid);
    for (const m of v.models) {
      if (!m?.id) continue;
      runtimeWindows[`${pid}/${m.id}`] = Number(m.contextWindow) || 0;
    }
  }
} catch { /* 没装连接器插件就是空表，不影响纯 cordis 的 provider */ }
try {
  const en = JSON.parse(fs.readFileSync(path.join(HC_DIR, 'enabled-models.json'), 'utf8'));
  for (const [pid, list] of Object.entries(en)) {
    for (const m of Array.isArray(list) ? list : []) runtimeEnabled.add(`${pid}/${m}`);
  }
  runtimeEnabledKnown = true;
} catch { /* 同上 */ }

// ── 视觉孪生的唯一真源：vision-router.wrappedProviders ─────────────
// 旧逻辑用「该 provider 名下只要出现过任何 -vision 键，就要求它的每个 model 都有孪生」，
// 于是 router/loomy-spark（spark-x2.6 只收文本、cordis 里明确「故意不补孪生」）被误判缺项。
// 真正决定 DSH 会不会把 provider 改写成 `<provider>-vision` 的，是 wrappedProviders 这张白名单。
const wrappedVisionModels = new Set();  // 'provider/model'
const wrappedVisionProviders = new Set(); // 整厂都包（未写 models 的条目）
let visionRouterFound = false;

// ── cordis：provider 定义 + 压缩策略 + vision-router 白名单 ──
let patchOk = false;
let windowsInDsh = {};
let modelPolicies = [];
let globalRatio = 0.8;
try {
  const parsed = loadCordisYaml(fs.readFileSync(PATCH_PATH, 'utf8'));
  const flat = Array.isArray(parsed) ? parsed : [];
  const llm = flat.find((x) => x && x.id === 'llm-pi-ai');
  const comp = flat.find((x) => x && x.id === 'compaction-basic');
  const vr = flat.find((x) => x && x.id === 'vision-router');
  const provs = llm?.config?.providers || {};
  for (const [pid, p] of Object.entries(provs)) {
    for (const m of Array.isArray(p?.models) ? p.models : []) {
      if (m?.id) windowsInDsh[`${pid}/${m.id}`] = Number(m.contextWindow) || 0;
    }
  }
  if (vr) {
    visionRouterFound = true;
    for (const wp of vr?.config?.wrappedProviders || []) {
      const pid = String(wp?.provider || '').trim();
      if (!pid) continue;
      const models = Array.isArray(wp?.models) ? wp.models.map(String) : [];
      if (!models.length) { wrappedVisionProviders.add(pid); continue; }
      for (const m of models) wrappedVisionModels.add(`${pid}/${m}`);
    }
  }
  modelPolicies = Array.isArray(comp?.config?.modelPolicies) ? comp.config.modelPolicies : [];
  globalRatio = Number(comp?.config?.thresholdRatio) || 0.8;
  patchOk = !!llm && !!comp;
} catch (e) {
  console.error(`cordis.patch.yml 读取失败：${e.message}`);
}

// ── 计价表：免费档必须显式 0，否则走兜底价虚报成本 ──
let priceTable = {};
let priceErr = '';
try {
  // --prices 用于反例自检（传入挖掉某条的副本，验证本脚本确实会报错）。
  // Windows 下 import() 只认 file:// URL，直接传盘符路径会抛 ERR_UNSUPPORTED_ESM_URL_SCHEME，
  // 被 catch 吞掉后表现为「全表都没计价」——这个坑本轮踩过一次，这里用 pathToFileURL 兜住。
  const pricePath = optOf('--prices', '') || path.join(ROOT, 'src', 'model-prices.js');
  const mod = await import(pathToFileURL(pricePath).href);
  priceTable = mod.DEFAULT_PRICE_TABLE?.models || {};
} catch (e) {
  priceErr = e.message;
}

const rows = [];
const problems = [];

for (const t of chainTiers) {
  if (ONLY && t.provider !== ONLY) continue;
  const errs = [];
  const notes = [];

  // --all 扩进来的档：已经用 config.json modelWindows / cordis 定义声明过窗口，
  // 只需确认它有独立压缩策略；计价表 / vision 孪生 / 付费名单对未在用档无意义。
  if (t.allOnly) {
    if (patchOk) {
      const pol = modelPolicies.find((x) => `${x?.provider}/${x?.model}` === t.key);
      if (!pol) {
        const w = Number(windows[t.key]) || 0;
        errs.push(`compaction 缺独立策略，吃全局 ${globalRatio} 兜底 → ${Math.round(w * globalRatio / 1000)}K 才触发压缩（建议按固定值 98304 折算 ratio）`);
      }
    }
    rows.push({ tier: t.key, win: Number(windows[t.key]) || 0, visWin: null, errs, notes });
    if (errs.length) problems.push({ tier: t.key, errs });
    continue;
  }

  // ① 窗口登记：普通侧
  const w = Number(windows[t.key]) || 0;
  if (!w) errs.push(`modelWindows 缺 ${t.key}（缺失时 modelWindowOf() 返回 0＝不看窗口，长会话会直接撞 1261）`);

  // vision 侧：只有被 vision-router 白名单包住的档才会有孪生
  const visKey = `${t.provider}-vision/${t.model}`;
  const hasVisProvider = visionRouterFound
    ? (wrappedVisionModels.has(t.key) || wrappedVisionProviders.has(t.provider))
    : Object.keys(windows).some((k) => k.startsWith(`${t.provider}-vision/`));
  if (hasVisProvider) {
    const vw = Number(windows[visKey]) || 0;
    if (!vw) errs.push(`modelWindows 缺 ${visKey}（vision 侧与普通侧要各登记一次，只补一边会让私聊压缩配置用例红）`);
  }

  // ② 压缩策略独立项
  if (patchOk) {
    const pol = modelPolicies.find((x) => `${x?.provider}/${x?.model}` === t.key);
    // 窗口来源两处：cordis 静态定义优先，其次连接器插件的运行期目录（codearts / officeace）。
    // 运行期那份必须过 enabled-models 这道门 —— DSH 只注册 enabled 的模型，
    // 只看 catalog 会把「catalog 有但没启用」当成「窗口在手」，缺口就被静默吞掉（本轮踩过）。
    const runtimeWin = runtimeEnabled.has(t.key) ? (runtimeWindows[t.key] || 0) : 0;
    const dshWin = windowsInDsh[t.key] || runtimeWin || 0;
    if (!windowsInDsh[t.key] && runtimeWin) {
      notes.push(`窗口 ${runtimeWin} 取自华为云连接器 catalog（不在 cordis 静态定义里，属正常）`);
    }
    const notEnabled = runtimeEnabledKnown && !!runtimeWindows[t.key] && !runtimeEnabled.has(t.key);
    if (notEnabled) {
      errs.push(`${t.key} 在华为云连接器 catalog 里存在，但 enabled-models.json 未启用 → DSH 不认识这档，selectModel 会失败`);
    } else if (!dshWin && VIRTUAL_PROVIDERS.has(t.provider)) {
      // 虚拟 provider（dsh-router 的 router / router-vision）：没有独立厂商地址与密钥，
      // 桥接把请求转发到 DSH 自身的 baseUrl（见 config.json 的 modelAllocationNote），
      // 所以 llm-pi-ai.providers 里永远查不到它 —— 这不等于「selectModel 会失败」。
      // 2026-11-13 实测：router/loomy-glm 近 24h 83 步、0 次重试，私聊链首正常工作。
      // 只跳过「provider 定义」这一项，压缩策略仍必须登记（缺了会掉全局 0.8 → 撞 1261）。
      if (!pol) {
        errs.push(`${t.key} 是虚拟 provider，但 compaction 缺独立策略 → 会吃全局 ${globalRatio} 兜底`);
      } else {
        const ratio = Number(pol.thresholdRatio) || globalRatio;
        const win = Number(windows[t.key]) || 0;
        const trig = Math.round(win * ratio);
        const need = trig + (Number(pol.maxTokens) || 0);
        if (win && need > 1_000_000 * 0.8) {
          errs.push(`压缩触发点 ${(trig / 1000).toFixed(0)}K + 输出 ${(Number(pol.maxTokens) / 1000).toFixed(0)}K 超过 TPM 80%，并发会撞 429003`);
        }
      }
    } else if (!dshWin && pluginProviderInstalled(t.provider)) {
      notes.push(`${t.key} 的 provider 由插件 ${PLUGIN_PROVIDER_PLUGINS[t.provider]} 运行期注册（cordis 静态段里没有，属正常）`);
    } else if (!dshWin && runtimeProviders.has(t.provider)) {
      // 连接器插件认识这个 provider，但 catalog 里压根没有这个 model。
      // 「catalog 有但没启用」由上面那条独立断言负责，这里不要重复报（否则一次缺口报两遍）。
      errs.push(
        `华为云连接器 catalog 里没有 ${t.key}（provider 已接，但模型不在清单）→ DSH 不认识这档，selectModel 会失败`
      );
    } else if (!dshWin) {
      errs.push(`cordis 里没有 provider=${t.provider} model=${t.model} 的定义（DSH 下发 selectModel 会失败）`);
    } else if (!pol) {
      const trig = Math.round(dshWin * globalRatio);
      errs.push(
        `compaction 缺独立策略，吃全局 ${globalRatio} 兜底 → ${(trig / 1000).toFixed(0)}K 才触发压缩，` +
        `单次摘要约占 TPM ${Math.round((trig + 16384) / 1_000_000 * 100)}%（建议 thresholdRatio: 0.08）`
      );
    } else {
      const ratio = Number(pol.thresholdRatio) || globalRatio;
      const trig = Math.round(dshWin * ratio);
      const need = trig + (Number(pol.maxTokens) || 0);
      if (need > 1_000_000 * 0.8) {
        errs.push(`压缩触发点 ${(trig / 1000).toFixed(0)}K + 输出 ${(Number(pol.maxTokens) / 1000).toFixed(0)}K 超过 TPM 80%，并发会撞 429003`);
      }
    }
  }

  // ③ 付费档名单一致性
  const isPaidInPolicy = paidTiers.has(t.key) || paidProviders.has(t.provider);
  const priceEntry = priceTable[t.model] || priceTable[t.key];
  if (priceEntry) {
    const off = priceEntry.off || priceEntry;
    const allZero = ['cacheHit', 'cacheMiss', 'cacheWrite', 'output'].every((k) => Number(off[k]) === 0);
    // 2026-12-16：ADR-0032 起「积分/配额档」显式登记为四价全 0 + billing:'quota'（见
    // src/model-prices.js 上方注释）。这类档不花人民币、但要消耗额度，所以**必须**留在
    // paidTiers 里让 before-paid 把群聊链上的它剔除；此前只看 allZero 就把这种情况判成
    // 「免费档误登记」，dumate/deepseek-v41-flash 一直假红。看 billing 字段即可区分。
    const quotaBilling = (priceEntry.billing || off.billing) === 'quota';
    if (allZero && isPaidInPolicy && !quotaBilling) {
      errs.push(`计价表标免费（全 0）但 paidTiers 里登记了 —— 群聊会白丢这一档`);
    }
    if (!allZero && !isPaidInPolicy && t.provider.startsWith('hfapi') && inGroupChain(t.key)) {
      // hfapi 之外的 provider 不一定走 before-paid 过滤，只提示。
      // 且只在它真出现在群聊链里时才值得提 —— 只用私聊的档不经过 before-paid，
      // 老版本对私聊专属档也喊「需要补登记」，纯噪音（2026-11-13 收窄）。
      notes.push(`计价表非 0 但未登记 paidTiers —— 它已在群聊链里，需要补登记或确认免费`);
    }
  } else if (t.provider.startsWith('hfapi') || t.provider === 'bailian' || t.provider === 'siliconflow') {
    // 这几个 provider 的免费档最多：漏登计价会被兜底价 ¥1/¥4 虚报成真钱，
    // 直接算错误（G4 靠这条拦住「接了模型忘了登记价格」）。
    errs.push(`计价表没有 ${t.model}，会走兜底价 ¥1/¥4（免费档被虚报成真钱）`);
  } else if (CREDIT_BASED_TIERS.has(t.key)) {
    // 已知的估算项，不是缺口：见 CREDIT_BASED_TIERS 上方注释。
    notes.push(`计价表故意不登记（积分制计费）→ 控制台按兜底价估算并标 estimated，属保守高估，勿改 ¥0`);
  } else {
    notes.push(`计价表没有 ${t.model}，会走兜底价（免费档会被虚报成真钱）`);
  }

  rows.push({ tier: t.key, win: w, visWin: hasVisProvider ? Number(windows[visKey]) || 0 : null, errs, notes });
  if (errs.length) problems.push({ tier: t.key, errs });
}

if (JSON_OUT) {
  console.log(JSON.stringify({ patch: PATCH_PATH, patchOk, globalRatio, rows, problems }, null, 2));
} else {
  const pad = (s, n) => String(s).padEnd(n);
  const k = (v) => (v >= 1024 ? `${Math.round(v / 1024)}K` : String(v));
  console.log('');
  console.log('══ 新增模型接入体检 ════════════════════════════════════════════════');
  console.log(`   config : ${CFG_PATH}`);
  console.log(`   cordis : ${PATCH_PATH}${patchOk ? '' : '  ✗ 解析失败'}`);
  if (priceErr) console.log(`   prices : ✗ 读不到 model-prices.js（${priceErr}）`);
  console.log(`   链上档位: ${rows.length} 个${ONLY ? `（只看 ${ONLY}）` : ''}`);
  console.log('');
  console.log(pad('档位', 34) + pad('窗口', 8) + pad('vision窗口', 12) + '状态');
  console.log('─'.repeat(76));
  for (const r of rows) {
    console.log(
      pad(r.tier, 34) + pad(r.win ? k(r.win) : '—', 8) +
      pad(r.visWin === null ? '（无vision侧）' : r.visWin ? k(r.visWin) : '—', 12) +
      (r.errs.length ? '✗ ' + r.errs[0].slice(0, 60) : '✓')
    );
  }
  console.log('─'.repeat(76));
  if (problems.length) {
    console.log('');
    console.log(`✗ ${problems.length} 个档位有缺口：`);
    for (const p of problems) for (const e of p.errs) console.log(`   · ${p.tier}：${e}`);
  } else {
    console.log('✓ 三处全部对齐：窗口（含 vision）、压缩策略、付费档名单。');
  }
  const allNotes = rows.flatMap((r) => r.notes.map((n) => `   · ${r.tier}：${n}`));
  if (allNotes.length) {
    console.log('');
    console.log(`· ${allNotes.length} 条提示：`);
    for (const n of allNotes) console.log(n);
  }
  console.log('');
}

process.exit(problems.length ? 1 : 0);
