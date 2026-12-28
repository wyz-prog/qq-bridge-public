/**
 * 私聊「压缩规避」配置完整性回归（2026-11-08）。
 *
 * 背景：`compactionGuard.includePrivate=false` 让私聊从不换本子，上下文涨到 93K，
 * 131K 档装不下 → 选档被砍到只剩大窗口档。把开关打开后仍不生效，因为还有两个
 * 隐蔽缺项：
 *   ① dsh-vision-router 把 provider 改写成 `*-vision`，而 modelPolicies 按
 *      provider+model 精确匹配 —— 私聊实测实际路由档 `bailian-vision/qwen-flash`
 *      当时不在策略表里；
 *   ② `modelWindows` 只写了主档名，所有 vision 变体查不到窗口 →
 *      `compactionTriggerTokens()` 直接返回 0，判定链被跳过。
 *
 * 这类故障不报错、不告警，只在运行时表现为「上下文一直涨、会话一直失败」，
 * 所以用一个纯配置测试把「开关 + 策略 + 窗口表」三者锁在一起。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const ymlPath = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');

// 与 src/bridge.js::loadCompactionPolicies 相同的行解析器
const lines = fs.readFileSync(ymlPath, 'utf8').split(/\r?\n/);
let on = false;
let baseIndent = -1;
let cur = null;
const ratios = new Map();
for (const l of lines) {
  if (!on) {
    if (/^\s*modelPolicies:\s*$/.test(l)) { on = true; baseIndent = l.search(/\S/); }
    continue;
  }
  const ind = l.search(/\S/);
  if (l.trim() && ind >= 0 && ind <= baseIndent) { on = false; cur = null; continue; }
  let m = /^\s*-\s*provider:\s*(\S+)/.exec(l);
  if (m) { cur = { p: m[1], m: '', r: 0 }; continue; }
  if (!cur) continue;
  m = /^\s*model:\s*(\S+)/.exec(l);
  if (m) { cur.m = m[1]; continue; }
  m = /^\s*thresholdRatio:\s*([\d.]+)/.exec(l);
  if (m) {
    cur.r = Number(m[1]);
    if (cur.p && cur.m && cur.r > 0) ratios.set(`${cur.p}/${cur.m}`, cur.r);
  }
}

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) pass++; else fail++;
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `（期望 ${expected}，实际 ${actual}）`}`);
}

const guard = cfg.compactionGuard || {};
const win = cfg.dsh?.modelWindows || {};

// vision-router 的包装名单（2026-11-15 补）：只有被包装的 provider 才会在运行时被改写成
// `*-vision`，才需要孪生窗口/策略。原用例对所有档无条件要求孪生，是「假设宇宙里每个 provider
// 都被包装」——codearts（华为云）不在名单里，硬要孪生就是要求人往配置里塞死条目。
// 改成数据驱动：包装了几个就查几个；同时把「谁被包装了」显式断言出来，
// 日后真把 codearts 加进 wrappedProviders 而不补孪生，这里会立刻红。
// 2026-12-08 粒度更正：cordis 的 wrappedProviders 是「provider + 指定 models」级，
// 不是整厂包装。our-free-model 只包装了 kilo-auto/free，同厂的 particle-1:free /
// deepseek-v4.1-flash-free 并不产生 -vision 变体。旧判据只读 provider 行，把整个
// provider 的所有档都要求孪生 → 逼着配置往里塞死条目（同 codearts 的误判）。
// 改成 Map<provider, Set<model>>：无 models 子列表 = 整厂包装（保留旧行为）；
// 有 models 子列表 = 只有名单内的 model 要孪生。
const wrappedProviders = new Map(); // provider -> Set<model> | null(整厂)
{
  const ymlLines = fs.readFileSync(ymlPath, 'utf8').split(/\r?\n/);
  const i = ymlLines.findIndex((l) => /^\s*wrappedProviders:\s*$/.test(l));
  if (i >= 0) {
    const base = ymlLines[i].search(/\S/);
    let cur = null;
    for (let j = i + 1; j < ymlLines.length; j += 1) {
      const l = ymlLines[j];
      if (!l.trim()) continue;
      if (l.search(/\S/) <= base) break;
      const pm = /^\s*-\s*provider:\s*(\S+)/.exec(l);
      if (pm) { cur = pm[1]; wrappedProviders.set(cur, null); continue; }
      const mm = /^\s*-\s*([^\s]+)\s*$/.exec(l);
      if (mm && cur !== null) {
        if (!wrappedProviders.get(cur)) wrappedProviders.set(cur, new Set());
        wrappedProviders.get(cur).add(mm[1]);
      }
    }
  }
}
const isWrappedModel = (provider, model) => {
  if (!wrappedProviders.has(provider)) return false;
  const models = wrappedProviders.get(provider);
  return models === null || models.has(model);
};

// ① 开关本身
check('compactionGuard.enabled 仍为 true', guard.enabled !== false, true);
check('compactionGuard.includePrivate 已打开（私聊参与换本子）', guard.includePrivate === true, true);

// ② 私聊链每一档（含 vision-router 改写后的变体）都必须能算出压缩触发点
const chain = cfg.dsh?.privateChain || [];
check('privateChain 非空（私聊有独立链）', chain.length > 0, true);
for (const t of chain) {
  const main = `${t.provider}/${t.model}`;
  const vision = `${t.provider}-vision/${t.model}`;
  const w = Number(win[main]) || 0;
  const wv = Number(win[vision]) || 0;
  check(`窗口表覆盖主档 ${main}`, w > 0, true);
  check(`策略表覆盖主档 ${main}`, (ratios.get(main) || 0) > 0, true);
  // 2026-11-11：原链尾 siliconflow/Qwen3-8B（32K）已移出私聊链，下面这层 skip 已无实际命中，
  // 但保留以防日后重新加回小窗档导致压缩规避误判。其余档位都是真实路由过的，缺一个等于开关白开。
  if (/Qwen3-8B/.test(t.model)) continue;
  // 只有被 vision-router 包装的 provider 才会产生 `-vision` 变体（见上面的说明）
  if (!isWrappedModel(t.provider, t.model)) continue;
  check(`窗口表覆盖识图变体 ${vision}`, wv > 0, true);
  check(`策略表覆盖识图变体 ${vision}`, (ratios.get(vision) || 0) > 0, true);
  const trigger = Math.round(wv * ratios.get(vision));
  const rotateAt = Math.round(trigger * (guard.ratio || 0.9));
  check(`${vision} 换本子点 > minContext（判定链不会卡死）`, rotateAt > (guard.minContext || 0), true);
}

// ③ 锁住本次真正踩中的那个档
// 2026-11-13 清理：原两条断言锁定 bailian-vision/qwen-flash，但 bailian/qwen-flash 已从
// 全部链（modelChain / privateChain / housekeepingChain / modelChainByKey）移除，该档不再可能
// 被路由到 —— 断言恒为 undefined，属于「锁定已下线的档」的死断言，永远不可能再通过。
// 不是把红改绿：如果哪天 qwen-flash 重新入链，上面 ② 的循环会自动为它生成窗口/策略断言，
// 而且缺登记会直接红，不需要这两条特例。
// check('私聊实测路由档 bailian-vision/qwen-flash 在策略表', ratios.get('bailian-vision/qwen-flash'), 0.08);
// check('私聊实测路由档 bailian-vision/qwen-flash 在窗口表', win['bailian-vision/qwen-flash'], 1000000);

// ④ 私聊链头（2026-11-13 老大明令「私聊优先用 loomy」；2026-11-15 改华为云；
//    2026-11-16 21:35 老大「loomy 积分还没用完」→ 链首回到 router/loomy-glm 消耗限免额度）
// 为什么放进回归而不是只改一次配置：链顺序是「谁先接诊」的唯一真源，
// 群聊调优先级时很容易顺手把 privateChain 一起重排，而界面上看不出来。
// 落成断言，谁想改就必须先改这条测试，改动会留下痕迹。
//
// 2026-11-16 深夜：原断言写死「链头必须是 codearts 或 officeace（华为云）」，
// 而链首已按老大要求换回 router/loomy-glm（限免档，先把积分烧完）→ 断言恒 false。
// 这是「测试钉住过时事实」：意图从来不是「必须是华为云」，而是**私聊首档不能去抢群聊的档**。
// 改成锁意图：① 链头必须在本白名单里（新增首档要显式改这里，留痕）；
//          ② 链头不得与群聊链里任何一档同名（真正的「不抢」）；
//          ③ loomy 首档时必须在 limitedFreeTiers 里（否则限免到期撤档逻辑判不出来）。
// 2026-12-27 追认：私聊链首为 modelscope/Qwen/Qwen3.8-27B（魔搭魔粒免费档，262144 原生窗口、原生视觉）。
// 12-15 曾令摘出私聊，现追认回链首；它与群聊链共用一个魔搭账号池（每模型 ≤500 次/日），
// 额度紧张时先摘杂活/群聊侧（见 dsh.modelChainNote 12-03 条）。
// 单源（审查 fd35cbb 建议）：下面白名单与 SHARED_HEAD_TIERS 都引用这一个常量 ——
// 同一个型号写两遍，哪天换档只改一处、另一处没跟上，就会同时出现「允许当首档」和
// 「允许与群聊重名」两套互相矛盾的事实。
const MODELSCOPE_SHARED_HEAD = 'modelscope/Qwen/Qwen3.8-27B';
const PRIVATE_HEAD_ALLOW = [
  'router/loomy-glm',              // 限免积分档：先烧免费额度（2026-11-16 起）
  'officeace/openpangu-2.1-pro',   // 华为云·果办
  'codearts/openpangu-2.0-pro',    // 华为云·码道
  'wps-lingxi/deepseek-v4.1-flash',// 灵犀 1M（2026-11-20：loomy 503，用户要求灵犀兜底；不在群聊链，不抢接诊）
  // 2026-11-22 补登记：11-20 私聊 503 根修已把 privateChain 头换成 particle-1:free
  // （1M 独立免费池，loomy 三号同时冷却时不空转）。白名单是「谁可以当私聊首档」的显式台账，
  // 新首档必须登记才能过——补这一条是登记既有决策，不是放宽护栏；不抢群聊档由下面②继续守。
  'our-free-model/particle-ai/particle-1:free',
  // 2026-11-28 补登记：私聊链首现为 our-free-model/kilo-auto/free（250K 免费聚合档）。
  // 这是登记既有配置，不是放宽护栏；「不抢群聊接诊档」改由下面②按「免费聚合档可共享」重写。
  'our-free-model/kilo-auto/free',
  // 2026-12-01：私聊链首换成果办池的 glm 档（办公室池，与 openpangu 同池），链首白名单同步登记。
  'officeace/glm-5.3',
  // 2026-12-15：私聊链首现为 teleai/xing4.1-preview（1M 窗口）。判为人工配置不是促销自动：
  // config.dsh.promotion.private.tiers 为空、state/model-pools.json 里没有 teleai 条目，
  // 链首只可能来自 config.json privateChain 手写首项。按本白名单「谁可以当私聊首档」的台账语义登记。
  'teleai/xing4.1-preview',
  MODELSCOPE_SHARED_HEAD,
];
const head = chain[0] ? `${chain[0].provider}/${chain[0].model}` : '(空)';
check('私聊链头在白名单内（限免档或华为云档）', PRIVATE_HEAD_ALLOW.includes(head), true);
const groupTiers = new Set((cfg.dsh?.modelChain || []).map((t) => `${t.provider}/${t.model}`));
// 2026-11-28：11-28 18:48 群聊链把 kilo 提到链首，与私聊链首同名，「不重名」这条硬护栏已与配置相反。
// 保留原意（私聊别去抢群聊有账户额度的接诊档），但只对**有账户级配额的厂商**生效：
// our-free-model 是无账户配额的免费聚合池（kilo 250K），两条链共用不产生互相挤占，允许重名。
// 2026-12-27 追认：modelscope/Qwen/Qwen3.8-27B 魔搭魔粒免费档，私聊/群聊共用同一魔搭账号池
// （每模型 ≤500 次/日），额度紧张时先摘杂活/群聊侧；列入允许共用名单。
const SHARED_HEAD_TIERS = new Set([MODELSCOPE_SHARED_HEAD]);
check('私聊链头不与群聊链重名（免费聚合档 our-free-model/ 与追认共用档除外）',
  groupTiers.has(head) === false || head.startsWith('our-free-model/') || SHARED_HEAD_TIERS.has(head), true);
// 2026-11-17 22:35：Loomy 通道恢复（combos 重建 + probe PASS），两档已按老大要求回链。
// 断言改成**双向语义**，不再钉死某一时刻的状态：
//   在链上 → 必须同时在 limitedFreeTiers、且不在 paidTiers（否则限免到期不撤档 / 被当付费档跳过）；
//   不在链上 → 不许留在 limitedFreeTiers（否则探针每 20 分钟打一次 1-token ping、智能调控也会切过去）。
const policy = cfg.dsh?.modelChainPolicy || {};
const allChains = [...(cfg.dsh?.modelChain || []), ...(cfg.dsh?.privateChain || []), ...(cfg.dsh?.internalChain || [])];
const loomyOnChain = allChains.some((e) => e && e.provider === 'router' && /^loomy-/.test(String(e.model)));
const loomyLf = (policy.limitedFreeTiers || []).filter((t) => String(t).startsWith('router/'));
const loomyPaid = (policy.paidTiers || []).filter((t) => String(t).startsWith('router/'));
if (loomyOnChain) {
  // 2026-11-17 23:40：手选区收敛为 3 个后，内部链尾改用 router/loomy-glm，限免名单只剩 1 档。
  // 断言改为「链上每一个 router 档都必须被限免名单覆盖」，不再写死档数。
  const routerOnChain = allChains.filter((e) => e && e.provider === 'router').map((e) => `router/${e.model}`);
  const covered = routerOnChain.every((t) => (policy.limitedFreeTiers || []).includes(t));
  check('Loomy 在链上 → 每个 router 档都必须在限免名单、且不在 paidTiers（2026-11-17 恢复口径）',
    covered && loomyPaid.length === 0, true);
} else {
  check('Loomy 不在链上 → 不许留在限免名单（2026-11-17 摘除口径）', loomyLf.length === 0, true);
}
// codearts 不在 vision-router 包装名单里 —— 这是「无需 codearts-vision 孪生」的前提。
// 若哪天有人把它加进去，上面 ② 的循环会自动开始要求孪生条目，缺了就红。
check('codearts 未被 vision-router 包装（故无需 -vision 孪生）', !wrappedProviders.has('codearts'), true);

console.log(`\n私聊压缩规避配置回归：${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
