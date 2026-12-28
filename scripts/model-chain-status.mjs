#!/usr/bin/env node
// 模型降级链「体检」工具（2026-11-04）
//
// 为什么需要它：老大反复问「为什么又跳到最低那档」——问题是这条链的状态全在
// 内存 + 两个 state 文件里，肉眼看不到。这里把三份数据拼成一张表：
//   config.json              链的优先级（谁是链头、谁在链尾兜底）
//   state/model-chain-state.json   每个会话的光标、哪些档被隔离、连续撞墙次数
//   state/quota-monitor.json       每档最近一次探针结论（ok / quota / throttle）
//
// 用法：
//   node scripts/model-chain-status.mjs          人看的表格
//   node scripts/model-chain-status.mjs --json   机器可读
//
// 只读，不改任何状态。要清隔离请用 scripts/model-chain-tiers.mjs。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
};

const cfg = readJson(path.join(ROOT, 'config.json'), {}) || {};
const state = readJson(path.join(ROOT, 'state', 'model-chain-state.json'), {}) || {};
const monitor = readJson(path.join(ROOT, 'state', 'quota-monitor.json'), {}) || {};

const chain = (cfg.dsh?.modelChain || []).filter((e) => e && e.provider && e.model)
  .map((e) => `${e.provider}/${e.model}`);
const windows = cfg.dsh?.modelWindows || {};
const policy = cfg.dsh?.modelChainPolicy || {};
const protectedProviders = new Set(policy.protectedProviders || []);
// 群聊禁付费（2026-11-04）：状态脚本要按「群聊实际可用链」解读光标，
// 否则会把落在免费段末档的群聊误报成「又用上付费档了」。
const paidTiers = new Set(policy.paidTiers || []);
const paidProviders = new Set(policy.paidProviders || []);
const groupFree = policy.kindCeiling?.group === 'before-paid'
  ? chain.filter((t) => !paidTiers.has(t) && !paidProviders.has(t.split('/')[0]))
  : null;
const isPaidTier = (t) => paidTiers.has(t) || paidProviders.has(t.split('/')[0]);
// 限免档（2026-11-04 接 TokenHub 新人免费包）：到期由桥自动撤档，这里给出倒计时。
const limitedFree = new Set(policy.limitedFreeTiers || []);
const limitedFreeExpiry = String(policy.limitedFreeExpiresAt || '');
// 私聊走的是 privateChain，不是 modelChain（2026-11-13 修）───────────────
// 老问题：本工具只读 modelChain，于是私聊游标 index 被拿去解释群聊链 ——
// 私聊实际在 router/loomy-glm，这里却显示成 zhipu/glm-4.7-flash，害得「私聊到底用哪档」
// 只能靠翻账本猜。桥接里 resolveModelChain() 对 private: 前缀取 privateChain，
// 再续接群聊链里还没用过的档；这里按同一口径还原（展示用，不做付费过滤上的等值承诺）。
const privateChain = (cfg.dsh?.privateChain || [])
  .filter((e) => e && e.provider && e.model)
  .map((e) => `${e.provider}/${e.model}`);
const privateFull = privateChain.length
  ? [...privateChain, ...chain.filter((t) => !privateChain.includes(t))]
  : chain;
const SELF_PAID_PROVIDERS = new Set(['deepseek-account']);
const chainForKey = (key) => {
  const k = String(key);
  if (groupFree && k.startsWith('group:')) return groupFree;
  // 私聊链同样要剔除本人自费账号（红线：「私聊永不扣本人余额」）
  if (k.startsWith('private:') && privateChain.length) {
    return privateFull.filter((t) => !SELF_PAID_PROVIDERS.has(t.split('/')[0]));
  }
  return chain;
};
const quarantine = state.quarantine || {};
const strikes = state.strikes || {};
const failAt = state.tiers || {};
const probes = monitor.tiers || {};
const providerProbes = monitor.results || {};

const now = Date.now();
const fmtLeft = (ts) => {
  const left = Number(ts) - now;
  if (!Number.isFinite(left) || left <= 0) return '—';
  const h = left / 3600_000;
  if (h >= 24) return `${(h / 24).toFixed(1)} 天`;
  if (h >= 1) return `${h.toFixed(1)} 小时`;
  return `${Math.max(1, Math.round(left / 60_000))} 分钟`;
};
const fmtAgo = (ts) => {
  const v = Number(ts);
  if (!Number.isFinite(v) || v <= 0) return '—';
  const ago = now - v;
  if (ago <= 0) return '刚刚';
  const m = ago / 60_000;
  if (m >= 60) return `${(m / 60).toFixed(1)} 小时前`;
  return `${Math.round(m)} 分钟前`;
};

if (process.argv.includes('--json')) {
  // providerQuarantine（2026-11-12）：provider 级隔离与档位级隔离是两个独立桶，
  // 之前只吐了档位级，体检便永远看不见「整个 provider 被封到什么点」——而这正是
  // 2026-11-11 智谱 1305 那次最久的那个锁（封到 23:47，档位级桶里却没有它）。
  console.log(JSON.stringify({ chain, groupFreeChain: groupFree, policy, cursors: state.keys || {}, quarantine, providerQuarantine: state.providerQuarantine || {}, strikes, failAt, probes, providerProbes, lastProbeAt: monitor.lastRunAt || 0 }, null, 2));
  process.exit(0);
}

console.log('══ 模型降级链 ═══════════════════════════════════════════════════');
// 判读提示（2026-11-05）：本表把两套独立数据并排显示，曾被误读成「链顶两档劣化」，
// 差点据此把 hfapi/hy3 提到链头。这里只加【展示层提示】，不改任何判定、不写任何状态：
//   真实失败 = state/model-chain-state.json > tiers  ← 真实调用失败时间戳（failAt）
//   探针     = state/quota-monitor.json > tiers      ← 每 probeIntervalMs 一次的定时探测（probes）
// 探针 fail/throttle（尤其 operation aborted 超时）不等于真实调用失败。
// 判据尺度直接用策略里的 probeIntervalMs（默认 20min 一个探测周期），不是写死的魔法数字，
// 策略调整时这里自动同步。本段**只摆两套数据的事实与关系，不下「健康/劣化」结论**，
// 判断权始终留给运维者（避免把错误结论包装成看板权威）。
// ⚠️ 本段位于 --json 分支之后，机器可读输出不受任何影响（定时任务解析不变）。
const probeWindow = Number(policy.probeIntervalMs || 1200000);
const probeVerdict = (tier) => {
  const p = probes[tier];
  if (!p || p.kind === 'ok') return null;
  const last = Number(failAt[tier] || 0);
  if (!last) {
    return `探针 ${p.kind}，但该档无真实失败记录 → 真实业务侧未见异常；判劣化请看 failAt，别只看探针`;
  }
  const withinWindow = now - last <= probeWindow;
  return withinWindow
    ? `⚠️ 探针 ${p.kind} 且近一个探测周期内有真实失败（${fmtAgo(last)}）→ 按 巡检.md「链头真实失败」复核 failAt 是否连续`
    : `探针 ${p.kind}，但最近真实失败在 ${fmtAgo(last)}（已超一个探测周期 ${Math.round(probeWindow / 60000)}min）→ 更可能是定时探测抖动；仍以 failAt 为准`;
};
console.log('  ⓘ 数据源：「真实失败」= 真实调用失败（model-chain-state.json）；「探针」= 定时探测（quota-monitor.json）');
console.log('  ⓘ 判链头劣化只看「真实失败」是否近期连续出现；仅探针异常 ≠ 调用失败，不构成调链依据（见 70-模型区 巡检.md）');

// ── 视觉通道（2026-11-05）─────────────────────────────────────────────
// 与 bridge.js > shouldDescribeImages 同一套判定：strategy=auto 时，只有 visionCapable
// 白名单里的档能直读原图，其余档的图片先由识图插件（Agnes）转成文字再进对话。
// 白名单来自 probe-vision.mjs 实测，不看模型目录声明（声明经常说谎）。
// 本段同样在 --json 分支之后，且纯展示、零写操作。
const describeCfg = cfg.socialV2?.media?.imageDescribe || {};
const describeOn = describeCfg.enabled !== false;
const describeStrategy = describeCfg.strategy === 'auto' ? 'auto' : 'always';
const visionCapable = new Set((Array.isArray(describeCfg.visionCapable) ? describeCfg.visionCapable : []).map(String));
const visionLabel = (tier) => {
  if (!describeOn) return '🚫 识图插件已关 · 图片只留文字标签';
  if (describeStrategy !== 'auto') return '🖼 图先过识图插件（always）';
  return visionCapable.has(tier) ? '👁 能直读图 · 不走插件' : '🖼 图过识图插件';
};
// 「✓ 识图」按钮联动（2026-11-05 晚，用户澄清后的真正需求）：DSH 桌面版
// dsh-vision-router 给每个 provider 注册 <provider>-vision twin route，桥接在
// ensureChatModel 把看不见图的档 selectModel 过去 = 自动勾上识图。只摆事实，不下结论。
const wrapperCfg = cfg.socialV2?.media?.visionWrapper || {};
const wrapperOn = wrapperCfg.enabled === true;
const wrapperSuffix = (typeof wrapperCfg.routeSuffix === 'string' && wrapperCfg.routeSuffix.trim())
  ? wrapperCfg.routeSuffix.trim() : '-vision';
const visionModelFallback = cfg.socialV2?.media?.visionModelFallback === true;
const wrapperLabel = (tier) => {
  if (!wrapperOn) return '⭕ 识图按钮联动关';
  if (visionCapable.has(tier)) return '👁 直读档 · 识图保持关';
  return `✓ 识图自动开 → ${tier.split('/')[0]}${wrapperSuffix}`;
};

if (!chain.length) {
  console.log('⚠️ config.json 里 dsh.modelChain 为空，实际会退回 dsh.provider/model 单模型。');
}
chain.forEach((tier, i) => {
  const provider = tier.split('/')[0];
  const win = Number(windows[tier] || windows[tier.split('/')[1]] || 0);
  const q = Number(quarantine[tier] || 0);
  const probe = probes[tier];
  const bits = [];
  bits.push(`窗口 ${win ? `${Math.round(win / 1000)}K` : '未配'}`);
  if (q > now) bits.push(`🔒 隔离 ${fmtLeft(q)}（第 ${strikes[tier] || 1} 次）`);
  else if (q) bits.push('🔓 隔离已到期');
  if (protectedProviders.has(provider)) bits.push('🛡 受保护（不隔离）');
  if (failAt[tier]) bits.push(`上次失败 ${fmtAgo(failAt[tier])}`);
  if (probe) bits.push(`探针 ${probe.kind}${probe.detail && probe.kind !== 'ok' ? `（${String(probe.detail).slice(0, 28)}）` : ''} ${fmtAgo(probe.at)}`);
  if (groupFree && isPaidTier(tier)) bits.push('💰 付费档 · 群聊禁用');
  if (limitedFree.has(tier)) bits.push(`🎫 限免档 · 到期 ${limitedFreeExpiry || '未设'}`);
  bits.push(visionLabel(tier));
  bits.push(wrapperLabel(tier));
  console.log(`  [${i}] ${tier}${groupFree && isPaidTier(tier) ? '  ⛔群聊不可达' : ''}`);
  console.log(`      ${bits.join(' · ')}`);
  // 展示层判读：探针异常时把「真实失败」与「探针」两套数据的关系讲清楚，避免误读成链头劣化
  const verdict = probeVerdict(tier);
  if (verdict) console.log(`      ↳ 判读${i === 0 ? '（链头）' : ''}：${verdict}`);
});
if (groupFree) {
  console.log(`\n  ⛔ 群聊禁付费已启用：group: 会话只用前 ${groupFree.length} 档免费档（按名单过滤，链重排也不失效）；`
    + `private: 走 privateChain ${privateChain.length} 档 + 群聊链续接 ${privateFull.length - privateChain.length} 档（链头 ${privateChain[0] || '—'}）。`);
}
console.log(`  👁 视觉通道：识图插件${describeOn ? '已开' : '已关'} · 策略 ${describeStrategy}${describeStrategy === 'auto'
  ? ` · 直读白名单 ${visionCapable.size} 档（${[...visionCapable].join(', ') || '空'}），其余档的图由插件转述`
  : ' · 任何档的图都先由插件转述（老行为，改 strategy=auto 可切成按档自动）'}`);
console.log(`  ✓ 识图按钮：联动${wrapperOn ? '已开' : '已关'} · ${wrapperOn
  ? `看不见图的档自动切到 <provider>${wrapperSuffix}（= 勾上「✓ 识图」，脑子模型不变），直读白名单里的 ${visionCapable.size} 档保持普通 route`
  : '不随模型链自动开关（socialV2.media.visionWrapper.enabled 当前非 true）'} · 识图失败${visionModelFallback ? '仍会临时换视觉模型' : '不换模型（按用户 11-05 要求）'}`);

console.log('\n══ 会话光标 ═════════════════════════════════════════════════════');
const keys = Object.entries(state.keys || {});
if (!keys.length) console.log('  （无降级记录：所有会话都在链头，或桥接尚未记录）');
for (const [key, v] of keys) {
  const eff = chainForKey(key); // 群聊按免费段解读，私聊按全链
  const effIdx = Math.min(Number(v?.index) || 0, Math.max(0, eff.length - 1));
  // 旧状态里残留在付费段的光标，桥重启时会夹回免费段：这里如实标注，别误报成正在花钱
  const stale = (Number(v?.index) || 0) > eff.length - 1;
  const cur = eff[effIdx] || '(链为空)';
  const tag = effIdx === 0 ? '链头' : effIdx >= eff.length - 1 ? '链尾' : `第 ${effIdx + 1} 档`;
  const label = String(key).startsWith('group:') && groupFree ? ' [群聊·仅免费]' : '';
  console.log(`  ${key === 'null' ? '(无 key / 学习任务)' : key}${label} → [${effIdx}] ${cur} · ${tag} · 降级于 ${fmtAgo(v?.demotedAt)}`);
  console.log(`      视觉：${visionLabel(cur)}`);
  console.log(`      识图按钮：${wrapperLabel(cur)}`);
  if (stale) console.log(`      ⚠️ 磁盘记录为 [${v.index}]（付费段旧值），桥重启会自动夹回免费段 [${effIdx}]`);
  const sigNow = eff.join('>');
  if (v?.sig && v.sig !== sigNow) console.log('      ⚠️ 链结构已变化，此光标会在下次启动时作废重评');
}

console.log('\n══ provider 汇总（探针）════════════════════════════════════════');
for (const [p, r] of Object.entries(providerProbes)) {
  console.log(`  ${p}: ${r.kind}${r.detail ? `（${String(r.detail).slice(0, 40)}）` : ''} · ${fmtAgo(r.at)}`);
}
console.log(`\n最近一轮探测：${monitor.lastRunAt ? fmtAgo(monitor.lastRunAt) : '还没跑过'}`);
console.log('策略：', JSON.stringify({
  restoreMs: policy.restoreMs, probeRestoreMs: policy.probeRestoreMs,
  capFallbackN: policy.capFallbackN, probeIntervalMs: policy.probeIntervalMs,
  demotedProbeIntervalMs: policy.demotedProbeIntervalMs,
  protectedProviders: [...protectedProviders],
  accountLevelProviders: policy.accountLevelProviders,
  kindCeiling: policy.kindCeiling, paidTiers: policy.paidTiers, paidProviders: policy.paidProviders,
  limitedFreeTiers: policy.limitedFreeTiers, limitedFreeExpiresAt: policy.limitedFreeExpiresAt,
}, null, 0));
if (limitedFree.size) {
  const exp = Date.parse(limitedFreeExpiry);
  const days = Number.isFinite(exp) ? Math.ceil((exp - now) / 86400_000) : NaN;
  console.log(`🎫 限免档 ${limitedFree.size} 个（${[...limitedFree].join(', ')}），到期 ${limitedFreeExpiry || '未设'}${Number.isFinite(days) ? `（还有 ${days} 天）` : ' · ⚠️ 日期无效'}`);
  if (Number.isFinite(days) && days <= 0) console.log('   ⚠️ 已到期：桥会自动撤掉这些档；请到腾讯云控制台确认是否已转付费');
  else if (Number.isFinite(days) && days <= 30) console.log('   ⚠️ 30 天内到期，请提前决定续用还是撤档');
  console.log('   ⚠️ 免费额度耗尽后若控制台「未开启后付费」，服务自动停止（不扣钱）；若已开启后付费则会开始计费');
}
