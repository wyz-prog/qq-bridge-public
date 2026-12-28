#!/usr/bin/env node
/**
 * 模型分配总览（只读）
 *
 * 为什么有它（2026-11-11）：
 *   老大定的分配是「杂活→魔搭(不够才 hf) / 群聊+黑话→智谱 / 私聊→hf+百炼」。
 *   这条规则只有在**每个厂商的每个模型都能说清归属**时才成立。一旦有新模型上线
 *   （或某个档被撤下），它就会变成"谁都没管"的灰档：不扣钱、不干活、也没人知道它在。
 *   于是每个链故障时都会冒出同一个问题——「这个模型怎么没进链？」。
 *
 * 本脚本回答三件事，全都从磁盘现状算，不看注释：
 *   1. 每条链到底挂了哪些档（顺序即降级顺序）
 *   2. 哪些已注册模型没进任何链（附探针/额度痕迹，便于判断能不能用）
 *   3. 链里的档有没有缺凭证 / 没在 DSH 注册（配了也跑不起来）
 *
 * 用法：
 *   node scripts/model-allocation-status.mjs
 *   node scripts/model-allocation-status.mjs --json
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
// 2026-11-24：patch 含 `!!js` 行（credentials 仍是普通 YAML，继续用原生 yaml.load）。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();
const AS_JSON = process.argv.includes('--json');

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const dsh = cfg.dsh || {};
const tierOf = (t) => (typeof t === 'string' ? t : `${t.provider}/${t.model}`);

let patch = [];
try {
  patch = loadCordisYaml(fs.readFileSync(path.join(HOME, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')) || [];
} catch { /* 没 DSH 也照样能看桥侧分配 */ }
const llm = (Array.isArray(patch) ? patch : []).find((x) => x && x.id === 'llm-pi-ai');
const providers = llm?.config?.providers || {};

let creds = {};
try { creds = yaml.load(fs.readFileSync(path.join(HOME, '.dsh', '.credentials.yaml'), 'utf8')) || {}; } catch { /* 无凭证文件 */ }
const refs = creds.refs || {};
const KEYMAP = {
  hfapi: 'HFAPI_API_KEY', bailian: 'BAILIAN_API_KEY', zhipu: 'ZHIPU_API_KEY',
  modelscope: 'MODELSCOPE_ACCESS_TOKEN', longcat: 'LONGCAT_API_KEY',
  tokenhub: 'TOKENHUB_API_KEY', siliconflow: 'SILICONFLOW_API_KEY',
  housekeeping: 'HOUSEKEEPING_API_KEY',
  // 2026-12-10 A方案：gwchat 是聊天链式本地网关（cordis.patch.yml 指向 127.0.0.1:3100，
  // 与 housekeeping 同类、复用 HOUSEKEEPING_API_KEY、只听回环），不是厂商。漏登记 →
  // hasKey('gwchat') 恒 false → doctor 每次启动报「gwchat/private（缺 凭证）」假红。
  gwchat: 'HOUSEKEEPING_API_KEY',
  // 2026-12-05：teleai（天翼星辰 10 亿券）是直连端点（bridge.js QUOTA_PING_ENDPOINTS 有
  // api-maas.teleai.com.cn），key 走 ~/.dsh/.credentials.yaml refs.TELEAI_API_KEY，
  // cordis.patch.yml providers.teleai 用 apiKeyEnv: TELEAI_API_KEY 注入。此前 KEYMAP 漏了
  // 这一项 → hasKey('teleai') 恒 false → doctor 每次启动报「缺 凭证」，是判据漏项非真缺 key。
  teleai: 'TELEAI_API_KEY',
};
const hasKey = (p) => Boolean(String(refs[KEYMAP[p]] || '').trim());
// 2026-11-30 老大纠偏：hfapi 早在 11-19 就从 DSH 三链全部摘除，config 里只剩
// modelWindows / tierConcurrency / paidTiers / protectedProviders 的历史登记留痕
// （删了会破坏体检口径），并不代表它还活着。旧版把这种「有凭证 + 陈旧的 ok 探针」
// 列进【未分配】当备用池，结果被反复当成可上链选项推荐——这是误导源。
// 显式打「已退役」标记，让"有凭证"不再是可用信号（探针 19 天前的 ok 更不能信）。
const RETIRED_PROVIDERS = new Set(['hfapi']);

let probes = {};
try { probes = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'quota-monitor.json'), 'utf8')).tiers || {}; } catch { /* 还没探过 */ }

const chains = [
  ['群聊/黑话', dsh.modelChain],
  ['私聊', dsh.privateChain],
  ['杂活(探针+压缩)', dsh.housekeepingChain],
  ...Object.entries(dsh.modelChainByKey || {}).map(([k, v]) => [`按key:${k}`, v]),
].filter(([, v]) => Array.isArray(v) && v.length);

const allocated = new Set();
for (const [, arr] of chains) for (const t of arr) allocated.add(tierOf(t));

// 已注册模型 = DSH provider 里登记的（含未进链的灰档）
// housekeeping 是桥接自建的网关、不是厂商，算进「已注册」会造成永远有一档未分配，故跳过。
const registered = [];
for (const [p, v] of Object.entries(providers)) {
  if (p === 'housekeeping') continue;
  for (const m of v?.models || []) {
    const id = typeof m === 'string' ? m : (m.id || m.name);
    if (id) registered.push(`${p}/${id}`);
  }
}

// 探针痕迹只作参考：**灰档（不在任何链里）不会被定期刷新**，一条 2 小时前的 ok
// 完全可能对应此刻的 404（hfapi 的 qwen 别名就是这样漂的：qfmodel / lmodel 轮着坏）。
// 所以一律报「上次探针 Xh前 结果」，带上时间让读的人自己掂量新鲜度，不给 ✓ 假信号。
const ago = (ms) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${Math.max(m, 1)}分钟前` : m < 1440 ? `${(m / 60).toFixed(1)}h前` : `${(m / 1440).toFixed(1)}天前`;
};
const probeHint = (t) => {
  const p = probes[t];
  if (!p) return '';
  const at = Number(p.at || 0);
  const when = at ? ago(Date.now() - at) : '时间未知';
  const kind = String(p.kind || p.status || '');
  let label = 'ok';
  if (kind === 'throttle' || kind === 'rate') label = '限流';
  else if (kind && kind !== 'ok') {
    const code = /\b(\d{3})\b/.exec(String(p.detail || ''));
    label = kind + (code ? `(${code[1]})` : '');
  }
  return `上次探针 ${when} ${label}`;
};

const unallocated = registered
  .filter((t) => !allocated.has(t))
  .map((t) => {
    const prov = String(t).split('/')[0];
    const retired = RETIRED_PROVIDERS.has(prov);
    return {
      tier: t,
      key: retired ? '已退役(勿上链)' : (hasKey(prov) ? '有凭证' : '缺凭证'),
      win: cfg.dsh?.modelWindows?.[t] || null,
      probe: retired ? '' : probeHint(t),
      retired,
    };
  });

const brokenInChain = [];
for (const [name, arr] of chains) {
  for (const t of arr) {
    const tier = tierOf(t);
    const prov = String(tier).split('/')[0];
    if (prov === 'housekeeping') continue; // 网关不是厂商
    // 2026-12-10 A方案：gwchat 聊天链式本地网关（127.0.0.1:3100，复用 HOUSEKEEPING_API_KEY），
    // 与 housekeeping 一样是桥接自建网关、不吃厂商 key，按「未注册/缺凭证」判坏档是假警报。
    if (prov === 'gwchat') continue;
    // 2026-11-13：router/* 是 dsh-router 的动态组合（/v1/models 可见、由 DSH 自己转发），
    // 既没有静态 provider 声明，也不吃厂商 apiKey，按「未注册/缺凭证」判坏档是假警报。
    if (prov === 'router') continue;
    // 2026-11-13：our-free-model 是 dsh-our-free-model 插件在 DSH 网关里动态注册的命名空间
    // （模型清单一律以 ~/.dsh/our-free-model/catalog.json 为准，凭据是网关 api-key 而非
    // 厂商 key），它不出现在静态 providers 表里属正常，按「未注册/缺凭证」判坏档是假警报。
    if (prov === 'our-free-model') continue;
    // 2026-11-15：codearts（华为云码道）同样是**运行期注册**——由 dsh-huawei-connect
    // 插件在启动时注册 provider，既不在 cordis.patch.yml 的 llm-pi-ai.providers 里，
    // 也不吃 KEYMAP 那套厂商 key（凭证由插件自己管）。按「未注册/缺凭证」判坏档是假警报。
    // 现场代价：doctor 报「[私聊] codearts/openpangu-2.0-pro（DSH 未注册该 provider / 缺 凭证）」，
    // 看着像该档不能用，实际它 01:21:18 的探针就是 ok（当时它只是被内容拒答误隔离了一天）。
    // 判据：profiles/desktop/package.json 的插件清单里列了 dsh-huawei-connect。
    if (prov === 'codearts') continue;
    // 2026-11-15：officeace（果办）与 codearts 同一个插件运行期注册，凭证由插件从
    // Windows 凭据管理器读出后落到 ~/.dsh/.huawei-connect/accounts.json，
    // 同样不在静态 providers 表里、也不吃厂商 key。实测杂活链第 1 档已跑通
    // （bridge.log「[housekeeping] 杂活走 officeace/openpangu-2.1-pro」）。
    if (prov === 'officeace') continue;
    // 2026-11-15：qoder 走的是「会话代理」通道（bridge.js pluginSessionChat），
    // 上游不是 OpenAI 兼容、也没有 key 环境变量，按老规则会误报「DSH 未注册 / 缺凭证」。
    if (prov === 'qoder') continue;
    // 2026-11-22：wps-lingxi（WPS 灵犀）同样是**运行期注册**——由 dsh-connect-lingxi
    // 插件启动时注册 provider，凭证不落 config.json 也不吃 KEYMAP 的厂商 key，而是
    // 走插件自己的账号池（~/.dsh/lingxi-vault/accounts/*.json，cookie 形式）。
    // 现场代价：doctor 每次启动都报「[私聊] wps-lingxi/deepseek-v4.1-flash（DSH 未注册
    // 该 provider / 缺 凭证）」，但它 17:36 的探针就是 ok，实属假警报。
    // 判据：profiles/desktop/package.json 的插件清单里列了 dsh-connect-lingxi。
    if (prov === 'wps-lingxi') continue;
    // 2026-11-28：raccoon（商汤小浣熊 SenseNova）与 teleagent（天翼 AI 星辰）都是
    // **运行期插件注册**，不在 cordis.patch.yml 的 llm-pi-ai.providers 静态表里，
    // 凭证也由插件自己管（raccoon 在 ~/.dsh/channel-pack/state.json 的账号池、
    // teleagent 在 ~/.dsh/.credentials.yaml 的 TELEAGENT_* 引用）。
    // 证据：dsh-pet 日志 2026-11-24 已真实回落到 raccoon/sn-sensenova-6-8-flash 并成功；
    // teleagent 三档 2026-11-28 用开头暗号 + 3.1MB 请求体实测约 103 万中文 token 不截断。
    if (prov === 'raccoon') continue;
    if (prov === 'teleagent') continue;
    // 2026-12-05：dumate（百度搭子）同属运行期插件注册——dsh-dumate-provider 用
    // ctx.inject(['llm']) + scoped.llm.registerAdapter([ROUTE]) 动态注册 ROUTE/ROUTE_API，
    // 不在 cordis.patch.yml 的静态 providers 表里，凭证由插件自己的账号池管。
    // 现场代价：doctor 每次启动报「[私聊] dumate/deepseek-v41-flash（DSH 未注册该
    // provider / 缺 凭证）」，但 session.modelCatalog RPC 实测该档已注册、走会话代理通道，
    // 实属假警报。判据：profiles/desktop/package.json 插件清单里有 dsh-dumate-provider。
    if (prov === 'dumate') continue;
    // 2026-12-15：workbuddy（腾讯 CodeBuddy）走本地 workbuddy2api 四号代理池
    // （/srv/WorkBuddy2API，8787-8790，keyless、按端口轮转账号），请求由桥接 bailian-api
    // 直接构造，既不在 cordis.patch.yml 的静态 providers 表里，也没有厂商 key。
    // 现场代价：doctor 每次启动报「[私聊] workbuddy/deepseek-v4.1-flash（DSH 未注册该
    // provider / 缺 凭证）」，该档被判 cannot-call → 轮换永不顶它 → 永远没有真实调用
    // → 永远证明不了可用（与 dumate 当初同一个死循环）。
    // 判据：src/bailian-api.js L188-224 的 workbuddy 适配；8787-8790 四端口实测可连。
    if (prov === 'workbuddy') continue;
    // 2026-12-18：loomy-direct（Loomy/讯飞星火）由桥接自己直连官方端点
    // （src/loomy-direct.js），既不注册进 DSH，也不吃厂商 key —— 三号凭据来自
    // credentials.sqlite 的 supplier='loomy'（key-1/2/3）。
    // 现场代价：doctor 每次启动报「[群聊/黑话] loomy-direct/...（DSH 未注册该
    // provider / 缺 凭证）」，而 14:16:56 真实跑过一发（key-1，3673ms）——假警报。
    if (prov === 'loomy-direct') continue;
    // 2026-12-18：trae-local 的凭证也不在 .env/config.json 里，而在 /srv/…\
    // accounts.json（152/192/131 三号，keepalive 每 4h 续期），hasKey 看不到它。
    // 老 doctor 因此长期报「[私聊] trae-local/...（缺 凭证）」，跟 dumate 当初一个死循环。
    if (prov === 'trae-local') continue;
    // 2026-12-20：trae / trae-global / qqbridge-lingxi / qqbridge-qoder 是新名字，
    // 对应原来豁免过的 WPS 灵犀、Qoder 那批「运行期注册 + 投影改名」的 provider。
    // 现场代价（12-20 01:45）：doctor 启动补检报
    //   「[私聊] trae/glm-5.3（DSH 未注册该 provider / 缺 凭证）」等 3 条红字，
    // 但 probe-chain-tiers.mjs 用 session/selectModel 逐档真调，全部 ok:true —— 又是假红。
    // 判据（这次不靠名单靠实测）：scripts/probe-chain-tiers.mjs 能把这些档真正选上。
    if (prov === 'trae' || prov === 'trae-global') continue;
    if (prov === 'qqbridge-lingxi' || prov === 'qqbridge-qoder') continue;
    // 2026-12-20：deepai 也是本机网关（DeepAI Code·免费，glm-5.3-flash / deepseek-v4.1-flash
    // 等），没有厂商 key；同一天 probe-chain-tiers.mjs 用 selectModel 实测可选中。
    if (prov === 'deepai') continue;
    const why = [];
    if (!providers[prov]) why.push('DSH 未注册该 provider');
    if (!hasKey(prov)) why.push(`缺 ${KEYMAP[prov] || '凭证'}`);
    if (why.length) brokenInChain.push({ chain: name, tier, why: why.join(' / ') });
  }
}

if (AS_JSON) {
  console.log(JSON.stringify({
    chains: chains.map(([name, arr]) => ({ name, tiers: arr.map(tierOf) })),
    unallocated, brokenInChain,
    counts: {
      registered: registered.length,
      allocated: allocated.size,
      // 2026-11-13 修恒等式：链上档位不一定都在「已注册」名单里 ——
      // router/*（dsh-router 动态组合）、our-free-model/*（插件动态命名空间）
      // 都不出现在静态 providers 表里，却真在链上跑。
      // 所以「已注册 = 已分配 + 未分配」只有在 allocated 收窄到 registered 内才成立。
      // allocated 保留原义（链上档位数），另给 allocatedInRegistered 让等式可验。
      allocatedInRegistered: registered.filter((t) => allocated.has(t)).length,
      allocatedNotRegistered: allocated.size - registered.filter((t) => allocated.has(t)).length,
      unallocated: unallocated.length,
    },
  }, null, 2));
} else {
  console.log('══ 模型分配总览 ══');
  for (const [name, arr] of chains) {
    console.log(`\n【${name}】${arr.length} 档`);
    arr.map(tierOf).forEach((t, i) => {
      // 2026-12-18：直连/自带账号池的档（loomy-direct 读 credentials.sqlite、trae-local
      // 读 <本机盘>\…\accounts.json）不吃厂商 key，别按 hasKey 报假红。
      const SELF_CRED = /^(housekeeping|our-free-model|loomy-direct|trae-local)\//;
      const h = probeHint(t) || (hasKey(String(t).split('/')[0]) || SELF_CRED.test(String(t)) ? '' : '⚠️缺凭证');
      console.log(`  ${i + 1}. ${t}${h ? '  · ' + h : ''}`);
    });
  }
  console.log(`\n【未分配】${unallocated.length} 档（已注册但不在任何链里；标「已退役」的是历史留痕，勿上链）`);
  if (!unallocated.length) console.log('  无 ✓ 每个已注册模型都有归属');
  for (const u of unallocated) {
    console.log(`  · ${u.tier}  ${u.key}${u.win ? ` · ${(u.win / 1000).toFixed(0)}K` : ''}${u.probe ? ' · ' + u.probe : ''}`);
  }
  console.log(`\n【链内不可用配置】${brokenInChain.length} 项`);
  if (!brokenInChain.length) console.log('  无 ✓ 链里的档都能真跑');
  for (const b of brokenInChain) console.log(`  · [${b.chain}] ${b.tier} → ${b.why}`);
  console.log('\n（只读脚本；改分配请改 config.json > dsh.modelChain / privateChain / housekeepingChain）');
}
process.exit(0);
