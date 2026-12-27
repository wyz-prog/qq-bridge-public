#!/usr/bin/env node
/**
 * verify-dsh-default-model.mjs —— DSH 默认模型体检（护住「小吉的家」）
 *
 * 2026-11-10 事故：DSH home session（小吉的家）天天报错，排查发现
 *   cordis.patch.yml 的 agent-default-model 被写成 `zhipu-vision/glm-4.5-flash`：
 *   · llm-pi-ai.providers 里根本没有 zhipu-vision（*-vision 是 vision-router 运行期改写出来的别名）
 *   · 该账号 key 已报 401 invalid_api_key disabled
 *   · 且它是 131K 档，装不下 world.json memoryTurns=300 的世界记忆
 *     → dsh-world 抛「模型总容量不足，完整近期记忆未被裁剪 / CONTEXT_WINDOW_EXCEEDED」
 *
 * 家会话不走 qq-bridge 的 resolveModelChain()，桥接那边的 privateExcludeProviders
 * 和压缩阈值策略都护不到它；默认模型是它唯一能守住的一道闸。
 *
 * 四条约束，分两档（2026-11-12 分级，此前一锅端全判红）：
 *
 *   【硬】① provider 必须在 llm-pi-ai.providers 里显式定义（拦 *-vision 别名 / 打错的名字）
 *       ② model 必须在该 provider 的 models 里
 *     → 这两条错了一定 401 / 模型不存在，是配置写错，必须红。
 *
 *   【软】③ contextWindow ≥ 200000（98K 压缩触发点 + 16K 输出 + 记忆块之后要留周转）
 *       ④ 不能是付费档（免费优先）
 *     → 这两条由 **DSH 本体按界面选择回写**，配置层改无效（知识库
 *       20261111-model-allocation-by-purpose 记过）。实测 11-12 凌晨在
 *       131K / 200K 之间横跳三次，红着只会淹没真回归，所以降成警告：
 *       照常打印、照常进 doctor 和回归的 WARN 行，只是不再让退出码变 1。
 *       需要硬拦时加 --strict。
 *
 * 用法：
 *   node scripts/verify-dsh-default-model.mjs
 *   node scripts/verify-dsh-default-model.mjs --json
 *   node scripts/verify-dsh-default-model.mjs --strict      # 软问题也当红（CI/上线前用）
 *   node scripts/verify-dsh-default-model.mjs --patch <path>   # 反例/回放用
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
// 2026-11-24：patch 里有 DSH 写的 `!!js` 行，原生 js-yaml 抛 unknown tag → 整套断言假红。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';
// 2026-12-02：运行期注册的 provider（插件在进程内注册，静态表里查不到）。
import { runtimeProviders } from './lib-runtime-providers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const optOf = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const PATCH =
  optOf('--patch', '') ||
  process.env.DSH_PATCH ||
  path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
const MIN_WINDOW = 200_000;
const STRICT = argv.includes('--strict');

const problems = []; // 硬：配置写错，必定 401 / 模型不存在
const warnings = []; // 软：DSH 会回写，配置层改不了，只做可见提示
if (!fs.existsSync(PATCH)) {
  console.error(`找不到 patch 文件：${PATCH}`);
  process.exit(1);
}
let flat;
try {
  const parsed = loadCordisYaml(fs.readFileSync(PATCH, 'utf8'));
  flat = Array.isArray(parsed) ? parsed : [];
} catch (e) {
  console.error(`YAML 解析失败：${e.message}`);
  process.exit(1);
}
const findBlock = (id) => flat.find((x) => x && x.id === id);
const def = findBlock('agent-default-model');
const llm = findBlock('llm-pi-ai');
if (!def || !llm) {
  console.error(`解析失败：agent-default-model=${!!def} llm-pi-ai=${!!llm}（YAML 结构可能变了）`);
  process.exit(1);
}

const provider = String(def.config?.provider || '');
const model = String(def.config?.model || '');
const provs = llm.config?.providers || {};
const models = Array.isArray(provs[provider]?.models) ? provs[provider].models : [];
const hit = models.find((m) => String(m?.id) === model);
const win = Number(hit?.contextWindow) || 0;
const name = String(hit?.name || '');

if (!provider || !model) problems.push('agent-default-model 没写 provider/model');
// 2026-11-13 22:40 修（假阳性）：router / our-free-model 是 DSH 的**运行期 provider**，
// 由插件（dsh-router / dsh-our-free-model）在进程内注册，本来就不在静态的
// `llm-pi-ai.providers` 里。旧判据把它们当「未定义」，于是 doctor 每次启动都报
// 「家会话默认模型坏档：provider router 未在 llm-pi-ai.providers 里定义」——
// 实际 router/loomy-glm 走 `POST /v1/chat/completions` 直接 200（实测 22:32）。
// 这类不进 problems 也不进 warnings（warnings 会误导成「去设置里换模型」），只留 note。
// 2026-11-14 23:5x 补：codearts / officeace 同属这一类 —— 由 dsh-huawei-connect 在进程内
// `ctx.llm.registerAdapter([platform], ...)` 注册（provider 不在 llm-pi-ai.providers 静态表里）。
// 已实测 codearts/openpangu-2.0-pro 能出正文、能调工具（262144 窗口）。不加这一项，
// 换成华为云后 doctor [10] 会把正常档报成「provider codearts 未在 llm-pi-ai.providers 里定义」。
// 代价要记住：这类档的窗口/付费无法静态核验，可不可用取决于插件是否加载 + 账号是否登录。
// 所以 note 里额外带一句提示，而不是完全静默。
// 2026-11-21 补 qoder（同性质运行期 provider，不是新政策）：
//   · cordis.patch.yml 的 agent-default-model 就是 qoder/qfmodel，compaction 段也给了
//     defaultContextWindow: 180000 —— 静态 providers 表里没有它，但 DSH 自己认；
//   · 反证：state/bridge-stdout.log 近一天 175 处 qoder/qfmodel 记录，02:07 还在打
//     「促销窗口生效：qoder/qfmodel」，说明 selectModel 真的成功；
//   · 不补这条时 G6 永久红（215 PASS / 1 FAIL），把真回归淹掉。加进来只是承认
//     「provider 未定义」这条静态判据管不着运行期注册，窗口/付费的软提示照旧保留。
// 2026-11-21 02:5x 补 wps-lingxi：Trae 把家会话默认模型改成 wps-lingxi/GLM-5.3-Flash，
// 判据同上——patch 的 agent-default-model / compaction / world-compaction 三处都显式声明，
// 桥接日志 42 处实际使用，provider 由 dsh-connect-lingxi 运行期注册（verify-model-onboard
// 的 PLUGIN_PROVIDER_PLUGINS 早有同款判据）。只豁免静态定义这一条。
// 2026-12-02 改（假阳性，第 N 次同一类）：硬编码白名单漂移了。
// 现场：家会话默认模型是 raccoon/sn-sensenova-6-8-flash（dsh-our-free-model 插件运行期注册，
// 256K 窗口、免费、支持图片，完全正常），G6 却报「provider raccoon 未在 llm-pi-ai.providers 里定义」。
// 老名单里有 router/our-free-model/codearts/officeace/qoder/wps-lingxi，**没有 raccoon** ——
// 因为名单是人工维护的：插件一改名/新增就漏，漏了就永久红（G6 红了 2 次）。
// 现在改成从已装插件的**实际代码**里探测（scripts/lib-runtime-providers.mjs）：
// 装了就有，没装就没有，不依赖任何人工名单。
// 老名单保留作兜底：wps-lingxi 这类「已摘除插件但历史上用过」的 provider，
// 探测不到（插件已不在 node_modules），名单里留着免得又红一次。
const RUNTIME_PROVIDERS = new Set([
  'router', 'our-free-model', 'codearts', 'officeace', 'qoder', 'wps-lingxi',
  ...runtimeProviders().keys(),
]);
const notes = [];
if (provider && !provs[provider]) {
  // 2026-11-15 补（假阳性，判据再收紧一次）：**vision-router 的孪生档**也是运行期产物。
  // dsh-vision-router 会给 `vision-router.wrappedProviders` 里点名的 provider 注册一个
  // `<provider>-vision` 孪生路由（如 zhipu → zhipu-vision、router → router-vision），
  // 这些孪生路由同样不在静态 llm-pi-ai.providers 里 —— 与它们上一级同性质。
  //
  // 判定不能只看「基名是不是运行期 provider」：
  //   · router-vision → 基名 router 是运行期 → 孪生成立 ✅
  //   · zhipu-vision  → 基名 zhipu 是**静态** provider，但它在 vision-router 的
  //                     wrappedProviders 名单里 → 孪生照样会被注册 ✅
  // 所以判据是两条任一成立即视为运行期产物：
  //   ① 基名在 RUNTIME_PROVIDERS 里（router / our-free-model / codearts / officeace）
  //   ② 该 provider 在 patch 的 vision-router.wrappedProviders 里（含 -vision 变体）
  //
  // 为什么不能「所有 *-vision 一律豁免」：旧事故值 zhipu-vision/glm-4.5-flash 的
  // 基名 zhipu 虽然也在 wrappedProviders 里，但它真正的问题是**窗口 131K 装不下记忆**
  // + 账号 401 —— 那两条由「窗口软警告」和探针负责，不该由「provider 未定义」这条
  // 硬判据来表达。按下面的口径，zhipu-vision 豁免的是「未定义」这一条，
  // 窗口不足仍会作为软警告报出来（见下），护栏没有丢。
  const visionBlock = flat.find((x) => x && x.id === 'vision-router');
  const wrapped = (visionBlock?.config?.wrappedProviders || []).map((e) => String(e?.provider || ''));
  const baseProvider = provider.endsWith('-vision') ? provider.slice(0, -'-vision'.length) : provider;
  const isRuntimeBase = RUNTIME_PROVIDERS.has(provider) || RUNTIME_PROVIDERS.has(baseProvider);
  const isVisionTwin = provider.endsWith('-vision')
    && (wrapped.includes(provider) || wrapped.includes(baseProvider));
  const isRuntimeChain = isRuntimeBase || isVisionTwin;
  if (isRuntimeChain) {
    notes.push(
      provider === baseProvider
        ? `provider ${provider} 由插件在运行期注册，不在静态 llm-pi-ai.providers 里（正常）`
        : isVisionTwin
          ? `provider ${provider} 是 vision-router 的孪生路由（基名 ${baseProvider} 在 wrappedProviders 里，运行期注册，不在静态 llm-pi-ai.providers 里，正常）`
          : `provider ${provider} 是运行期 provider ${baseProvider} 的 vision 孪生路由（由 dsh-vision-router 注册，不在静态 llm-pi-ai.providers 里，正常）`
    );
  } else {
    problems.push(
      provider.endsWith('-vision')
        ? `provider ${provider} 是 vision-router 的运行期别名，llm-pi-ai.providers 里没有定义（旧事故值 zhipu-vision/glm-4.5-flash 就是这样）`
        : `provider ${provider} 未在 llm-pi-ai.providers 里定义`
    );
  }
}
// 运行期 provider 的窗口只能靠运行时拿到，静态表里没有 —— 不能按「不在 models 列表」判红，
// 否则等于换了个理由继续误报。
if (provs[provider] && !hit) problems.push(`model ${model} 不在 ${provider} 的 models 列表里`);
// 2026-11-15 补：vision 孪生档（zhipu-vision / router-vision…）静态表里查不到，
// 但**孪生的窗口就是基名的窗口** —— 基名在静态表里且 models 里有这一档时，
// 按基名回查窗口，窗口不足照样要报软警告。否则「孪生豁免未定义」会顺手把
// 「窗口装不下记忆」这条护栏也一起免掉（zhipu-vision/glm-4-flash 只有 131K）。
const twinBase = provider.endsWith('-vision') ? provider.slice(0, -'-vision'.length) : '';
const twinHit = twinBase && !hit && provs[twinBase]
  ? (provs[twinBase].models || []).find((m) => String(m?.id) === model)
  : null;
const effectiveWin = Number(hit?.contextWindow) || Number(twinHit?.contextWindow) || 0;
const effectiveName = String(hit?.name || twinHit?.name || '');
if ((hit || twinHit) && effectiveWin < MIN_WINDOW) {
  // 2026-11-12：原文案说「world.json memoryTurns=300 塞不下」，该键已不存在了
  //   （world.json 现在只剩 running / dailyBudget）。当前口径在
  //   cordis.patch.yml > memoryDigest（hotTurns 240 + budgetChars 46000 字符，按字符换本子）。
  //   阈值 200000 不因此放宽：98K 固定压缩触发点 + 16K 输出预留 + 记忆块之后，
  //   131K 档只剩约 32K 周转，一旦来个长工具结果就会顶到窗口；200K 是留出的安全垫。
  warnings.push(
    `窗口 ${effectiveWin} < ${MIN_WINDOW}：98K 固定压缩触发点 + 16K 输出预留 + 记忆块（cordis.patch.yml > memoryDigest，最多 46000 字符）之后余量不足，可能抛 CONTEXT_WINDOW_EXCEEDED`,
  );
}
if ((hit || twinHit) && /收费|付费|¥|paid/i.test(effectiveName)) warnings.push(`默认模型 ${effectiveName} 是付费档，违反「免费优先」`);

// 顺带报一下当前世界记忆配置，便于判断窗口够不够（不参与判红）。
// 2026-11-12：memoryTurns 已从 world.json 迁到 cordis.patch.yml > memoryDigest
//   （hotTurns + budgetChars，按实际字符数换本子）。两个来源都读，先新后旧。
let memoryTurns = null;
let memoryBudgetChars = null;
try {
  const cfg = loadCordisYaml(fs.readFileSync(PATCH, 'utf8'));
  // cordis.patch.yml 顶层是一个补丁节点数组，逐个节点找带 memoryDigest 的 config
  const found = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.config && n.config.memoryDigest) found.push(n.config.memoryDigest);
    for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v);
  };
  walk(cfg);
  const md = found[0];
  if (md) {
    memoryTurns = Number(md.hotTurns) || null;
    memoryBudgetChars = Number(md.budgetChars) || null;
  }
} catch { /* 读不到就走下面的旧口径 */ }
if (memoryTurns == null && memoryBudgetChars == null) {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'worlds', 'default', 'world.json'), 'utf8'));
    memoryTurns = Number(w.memoryTurns) || null;
  } catch { /* world.json 不存在时跳过 */ }
}

const result = {
  patch: PATCH,
  defaultModel: `${provider}/${model}`,
  contextWindow: win,
  displayName: name,
  memoryTurns,
  memoryBudgetChars,
  minWindow: MIN_WINDOW,
  strict: STRICT,
  ok: problems.length === 0 && (!STRICT || warnings.length === 0),
  problems, // 硬问题：配置写错
  warnings, // 软问题：DSH 回写，仅提示
  notes, // 中性说明（运行期 provider 等），不参与判红也不提示改配置
};

if (argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('');
  console.log('══ DSH 默认模型体检（小吉的家） ═══════════════════════════════');
  console.log(`   patch: ${PATCH}`);
  console.log(`   默认模型: ${result.defaultModel}  窗口: ${win || '—'}  世界记忆: ${memoryTurns ?? '—'} 轮${memoryBudgetChars ? ` / ${memoryBudgetChars} 字符封顶` : ''}`);
  for (const p of problems) console.log(`   ✗ ${p}`);
  for (const w of warnings) console.log(`   ⚠ ${w}`);
  for (const n of notes) console.log(`   · ${n}`);
  if (!problems.length && !warnings.length) {
    console.log('   ✓ 通过：provider 合法、模型在册、窗口够大、免费优先。');
  } else if (!problems.length) {
    console.log('   ⚠ 硬约束全过，只有软提示。这两项由 DSH 按界面选择回写，改 patch 无效；');
    console.log('     要改请在 DSH 设置里选一个 ≥200K 的免档模型（如 zhipu/glm-4.7-flash）。');
    console.log('     需要硬拦时加 --strict。');
  }
  console.log('');
}
process.exit(result.ok ? 0 : 1);
