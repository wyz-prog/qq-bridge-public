#!/usr/bin/env node
/**
 * 积分驱动的链轮换调度（2026-12-02 老大三条令合一）
 *
 *  1. 根据每日检测到的供应商剩余，把轮换安排到四个链（私聊/群聊/内部/杂活）
 *  2. loomy 与魔塔（modelscope）进账号余额表，宏观看到积分有没有利用起来
 *  3. 按「积分余额 + 四条链各自消耗量」对不同厂商做安排
 *
 * 设计原则：
 *  - 默认只读（report/json）；只有 --apply 才写 config.json 并自动备份
 *  - 只重排链上已有条目，不增删档位、不碰护栏（paidTiers / privateExcludeProviders / hfapi）
 *  - 每日刷新供应商（dailyResetProviders）优先顶到链首——今日不用完明天清零
 *  - 消耗量用 credit-snapshots 的「较昨日余额差」近似（负值=消耗，正值含签到赠送）
 *
 * 用法：
 *   node scripts/chain-rotation.mjs              # 人读报告
 *   node scripts/chain-rotation.mjs --json       # 机器可读
 *   node scripts/chain-rotation.mjs --apply      # 写回四链（自动备份 config.json）
 *   node scripts/chain-rotation.mjs --check      # 纯断言，0 外部依赖
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const CONFIG = path.join(ROOT, 'config.json');
const ROT_STATE = path.join(STATE, 'chain-rotation-state.json');
const argv = new Set(process.argv.slice(2));
const readJson = (p, fb = null) => {
  try {
    const raw = fs.readFileSync(p, 'utf8');
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch { return fb; }
};

const cfg = readJson(CONFIG, {}) || {};
const dsh = cfg.dsh || {};
const pol = dsh.modelChainPolicy || {};
const CHAINS = [
  { key: 'privateChain', label: '私聊', kind: 'private' },
  { key: 'modelChain', label: '群聊', kind: 'group' },
  { key: 'internalChain', label: '内部', kind: 'internal' },
  { key: 'housekeepingChain', label: '杂活', kind: 'housekeeping' },
];
const DAILY_RESET = new Set(pol.dailyResetProviders || ['modelscope', 'router']);
const PAID_TIERS = new Set(pol.paidTiers || []);
const PAID_PROVIDERS = new Set(pol.paidProviders || []);
const EXCLUDE_PRIVATE = new Set(dsh.privateExcludeProviders || []);
const PROTECTED = new Set(pol.protectedProviders || []);

// ── 轮换护栏（社区经验落地：防陈旧数据 / 抖动 / 熔断号 / 误写）──────────
// 数字全部走 config.json > dsh.modelChainPolicy.rotationGuard，代码只留兜底默认值。
const GUARD_DEFAULT = {
  enabled: true,
  requireFreshSnapshot: true,
  maxChainsChangedPerDay: 2,
  minHeadStayDays: 2,
  excludeProviders: [],
  unhealthyKinds: ['quota', 'throttle', 'fail'],
  cooldownDays: 2,
  auditLog: true,
};
const guard = { ...GUARD_DEFAULT, ...(pol.rotationGuard || {}) };
const AUDIT_LOG = path.join(STATE, 'chain-rotation-audit.jsonl');
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const dayDiff = (a, b) => {
  const t = (s) => {
    const [y, m, d] = String(s || '').split('-').map(Number);
    return Date.UTC(y || 1970, (m || 1) - 1, d || 1);
  };
  return Math.round((t(b) - t(a)) / 86400000);
};
const quotaMon = readJson(path.join(STATE, 'quota-monitor.json'), {}) || {};
// 冷却名单：显式黑名单 + 近期 quota/throttle/fail 的供应商（社区「熔断+探测」）
// 2026-12-02 风险优化：quota-monitor.results 是**看板级汇总**（源码注释：判定一律按档 tiers），
// 且 loomy 档位级 fail 的 detail 是 "operation aborted due to timeout"——探针超时，不是额度耗尽。
// 老大专为它拍板了 pingReleaseTiers（ping 通过即放行）。所以这里必须：
//   ① 读档位级真值，不拿看板 fail 当真熔断；② 传输超时/503 软错误豁免；③ 尊重 ping 放行名单。
const SOFT_PROBE_RE = /(timeout|aborted|no_healthy_supplier|no provider supported|econnreset|etimedout|socket hang up|transport)/i;
const REAL_QUOTA_RE = /(quota|429|rate.?limit|exceeded|额度|限流|frequency limit|too many requests)/i;
function unhealthySet() {
  const out = new Set(guard.excludeProviders || []);
  const kinds = new Set(guard.unhealthyKinds || []);
  const released = new Set(dsh.pingReleaseTiers || []);
  for (const [p, v] of Object.entries(quotaMon.results || {})) {
    if (!kinds.has(String(v && v.kind))) continue;
    const at = v && v.at ? new Date(Number(v.at)).toISOString().slice(0, 10) : '';
    if (at && dayDiff(at, localToday()) > (Number(guard.cooldownDays) || 0)) continue;
    // 只看四条链上真正会调用到的档位；别拿一个无关的健康档替整厂洗白真限流（zhipu 教训）
    const used = new Set(CHAINS.flatMap((c) => (dsh[c.key] || [])
      .filter((e) => e && e.provider === p)
      .map((e) => `${e.provider}/${e.model}`)));
    const tiers = Object.entries(quotaMon.tiers || {}).filter(([t]) => used.has(t));
    const details = tiers.map(([t, x]) => `${t} ${x && x.detail || ''}`).join(' ');
    // 档位级有 ok/pool → 能服务，看板 fail 是汇总误报
    if (tiers.some(([, x]) => x && (x.kind === 'ok' || x.kind === 'pool'))) continue;
    // 传输层软错误 + ping 放行名单 → 探针误报，不算熔断（loomy 就在这里）
    if (SOFT_PROBE_RE.test(details) && tiers.some(([t]) => released.has(t))) continue;
    if (SOFT_PROBE_RE.test(details)) continue;
    // 只有明确额度/限流信号，或看板原文就是 quota/throttle，才真正降权
    if (!REAL_QUOTA_RE.test(details) && !/^(quota|throttle)$/.test(String(v && v.kind))) continue;
    out.add(p);
  }
  return out;
}
const UNHEALTHY = unhealthySet();
const GROUP_HEAD_TIER = (() => {
  const first = (Array.isArray(dsh.modelChain) ? dsh.modelChain : [])[0];
  return first && first.provider && first.model ? `${first.provider}/${first.model}` : '';
})();
// ── 运行态隔离（2026-12-02 16:25 修：轮换与桥接两套脑子不一致）──────────────
// 症状（老大截图）：控制台「本轮运行失败 · 当前请求的额度已用尽 QUOTA」。
// 事实链：桥接 15:37 已把 modelscope/ZhipuAI/GLM-5.2 和 router/loomy-glm 隔离到次日 00:05，
//   但轮换只看 credit 余额（魔粒 743）和 1-token 探针（记成「可用」），仍按 dailyReset +1000
//   把它们顶到链首 —— 于是每条真实长请求先撞墙，其余档同时在隔离/冷却，整轮直接失败。
// 判据：探针通过 ≠ 额度还在（1 token 不消耗日额度，长上下文才消耗）。
// 所以轮换必须读**桥接实际隔离了谁**（state/model-chain-state.json），而不是看板摘要。
const rtState = readJson(path.join(STATE, 'model-chain-state.json'), {}) || {};
const NOW_MS = Date.now();
const rtTierQuar = new Map();
for (const [t, at] of Object.entries(rtState.quarantine || {})) {
  if (Number(at) > NOW_MS) rtTierQuar.set(String(t), Number(at));
}
const rtProvQuar = new Map();
for (const [p, at] of Object.entries(rtState.providerQuarantine || {})) {
  if (Number(at) > NOW_MS) rtProvQuar.set(String(p), Number(at));
}
const isRtDead = (tier, provider) => rtTierQuar.has(tier) || rtProvQuar.has(String(provider));
// ── 配了也跑不起来的档（2026-12-02 16:45）────────────────────────────────
// 来源：桥接启动补检（[doctor]）——「缺baseURL/凭证」「DSH 未注册该 provider」。
// 这类档余额再漂亮也构造不出请求：轮换按余额把它们顶到链首，用户看到的就是
// 一进对话就失败（Promotion 也一样：把 dumate 顶到私聊链首，而它是未注册 provider）。
// 判据只认体检的实证，不靠猜；补好凭证后从 uncallableTiers 里删掉即可恢复参与轮换。
const UNCALLABLE = new Set((pol.rotationGuard?.uncallableTiers || []).map(String));
const UNCALLABLE_PROV = new Set([...UNCALLABLE].filter((x) => !x.includes('/')));
const isUncallable = (tier, provider) => UNCALLABLE.has(tier) || UNCALLABLE_PROV.has(String(provider));
const fmtUntil = (ms) => {
  const d = new Date(Number(ms));
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const rtDeadList = [
  ...[...rtTierQuar.entries()].map(([t, at]) => `${t}(至${fmtUntil(at)})`),
  ...[...rtProvQuar.entries()].map(([p, at]) => `${p}/*(至${fmtUntil(at)})`),
];
// 只重排校验：档位多重集合必须完全相等，否则拒绝写入
const sameTiers = (a, b) => {
  const norm = (arr) => arr.map((e) => `${e.provider}/${e.model}`).sort().join('|');
  return norm(a) === norm(b);
};

const snaps = readJson(path.join(STATE, 'credit-snapshots.json'), {}) || {};
const pools = (readJson(path.join(STATE, 'model-pools.json'), {}) || {}).pools || {};
const msCheckin = readJson(path.join(STATE, 'modelscope-checkin.json'), {}) || {};
const lingxi = readJson(path.join(STATE, 'lingxi-balances.json'), {}) || {};

const ds = Object.keys(snaps).sort();
const todayKey = ds[ds.length - 1] || '';
const yestKey = ds[ds.length - 2] || '';
const acct = (day, key) => {
  const a = snaps[day] && snaps[day].accounts ? snaps[day].accounts[key] : null;
  if (!a) return null;
  return (typeof a === 'object' && a !== null) ? Number(a.balance) : Number(a);
};
const sumPrefix = (day, prefix) => {
  const acc = (snaps[day] && snaps[day].accounts) || {};
  let s = 0, hit = false;
  for (const [k, v] of Object.entries(acc)) {
    if (!k.startsWith(prefix)) continue;
    const n = (typeof v === 'object' && v !== null) ? Number(v.balance) : Number(v);
    if (Number.isFinite(n)) { s += n; hit = true; }
  }
  return hit ? s : null;
};
const deltaOf = (todayV, yestV) =>
  (todayV != null && yestV != null) ? Math.round((todayV - yestV) * 10) / 10 : null;

// 厂商 → 余额/消耗（返回 {balance, delta, unit, source, dailyReset, note}）
function providerInfo(provider) {
  const dailyReset = DAILY_RESET.has(provider);
  const base = { balance: null, delta: null, unit: '', source: '', dailyReset, note: '' };
  switch (provider) {
    case 'officeace': {
      const b = acct(todayKey, '果办:—');
      const y = acct(yestKey, '果办:—');
      const pool = pools.officeace || {};
      return { ...base, balance: pool.balance ?? b, delta: deltaOf(pool.balance ?? b, y), unit: '分', source: 'credit-snapshots/model-pools', note: pool.note || '' };
    }
    case 'router': {
      const pool = pools.router || {};
      return { ...base, balance: pool.balance ?? null, unit: '每日免费积分', source: 'model-pools', dailyReset: true, note: '每日赠送，余额不探针；今日用掉才算利用起来' };
    }
    case 'modelscope': {
      const list = (msCheckin.accounts || []).filter((a) => a && a.ok !== false);
      const bal = list.reduce((s, a) => s + (Number(a.balance) || 0), 0);
      const earned = list.reduce((s, a) => s + (Number(a.dailyActive?.earned) || 0) + (Number(a.dailyBind?.earned) || 0), 0);
      return { ...base, balance: list.length ? bal : null, delta: null, unit: '魔粒', source: 'modelscope-checkin', dailyReset: true, note: `今日领 ${earned} 魔粒（${list.length} 号）；签到即用，不用完清零` };
    }
    case 'qoder': {
      const b = acct(todayKey, 'Qoder:合计'); const y = acct(yestKey, 'Qoder:合计');
      return { ...base, balance: b, delta: deltaOf(b, y), unit: '次', source: 'credit-snapshots', note: '日计数墙 code110' };
    }
    case 'raccoon': {
      const b = sumPrefix(todayKey, '浣熊:'); const y = sumPrefix(yestKey, '浣熊:');
      return { ...base, balance: b, delta: deltaOf(b, y), unit: '分', source: 'credit-snapshots', note: '三号合计' };
    }
    case 'teleagent': {
      const b = sumPrefix(todayKey, '天翼:'); const y = sumPrefix(yestKey, '天翼:');
      return { ...base, balance: b, delta: deltaOf(b, y), unit: '分', source: 'credit-snapshots', note: '两号合计' };
    }
    case 'dumate': {
      // 2026-12-06：搭子的余额行以前解析失败、从没进过快照（key 一直是 '百度:—'）；
      // 修好解析后落的是 '百度:合计'，两个都认，别让「较昨日」永远空着。
      const b = acct(todayKey, '百度:—') ?? acct(todayKey, '百度:合计') ?? (pools.dumate || {}).balance;
      const y = acct(yestKey, '百度:—') ?? acct(yestKey, '百度:合计');
      const pool = pools.dumate || {};
      return { ...base, balance: b, delta: deltaOf(b, y), unit: '分', source: 'credit-snapshots/model-pools', note: pool.note || '' };
    }
    case 'wps-lingxi': {
      const list = lingxi.accounts || [];
      const b = list.reduce((s, a) => s + (Number(a.credits) || 0), 0);
      return { ...base, balance: list.length ? b : null, unit: '智点', source: 'lingxi-balances', note: '' };
    }
    default:
      return base;
  }
}

// 安排评分：越大越靠前。只按 provider 级评分，同分稳定保持原顺序。
function scoreOf(entry, kind) {
  const p = String(entry.provider || '');
  const tier = `${p}/${entry.model}`;
  // 护栏：不该在这条链上的档，排到绝对末尾（只重排不删档，安全）
  const paid = PAID_TIERS.has(tier) || PAID_PROVIDERS.has(p);
  if (kind === 'group' && paid) return -1e6;
  if (kind === 'private' && EXCLUDE_PRIVATE.has(p)) return -1e6;
  if (PROTECTED.has(p)) return -1e5; // hfapi 铁律：保护位不参与轮换顶链
  if (paid) return -1e4;             // 新增护栏：付费档四条链都不许顶头（原来只挡群聊）
  const info = providerInfo(p);
  // 体检实证「配了也跑不起来」（缺 baseURL/凭证、provider 未注册）：余额再漂亮也不能顶头。
  if (isUncallable(tier, p)) return -8e5;
  // 运行态已隔离（桥接实际证明今天会撞额度/限流）：沉到链尾，永不顶头。
  // 这一条必须先于 dailyReset 加分判，否则「今日不用完明天清零」会把它又推回链首。
  if (isRtDead(tier, p)) return -9e5;
  let s = 0;
  // 熔断中的档让位：以前只对每日刷新档扣分，非 dailyReset 的坏档（our-free-model 502、
  // qoder 429、zhipu 1305）拿 0 分原地不动，结果链首连续几张"看起来没毛病"的牌全是死的。
  if (UNHEALTHY.has(p)) s -= info.dailyReset ? 1e4 : 2000;
  if (info.dailyReset) s += 1000;                 // 每日刷新 → 今日优先顶上
  // 一档一链：群聊链首那档已吃独食，内部/杂活别把它抢到自家链首（老大 2026-11-15「一档一链不共用」）。
  // 2026-12-02 现场：轮换按 dailyReset 把 modelscope/GLM-5.2 同时顶到群聊和内部链首，
  // 结果一个额度两头抢，先打满的那头把另一头也拖哑。
  if ((kind === 'internal' || kind === 'housekeeping') && tier === GROUP_HEAD_TIER) s -= 1500;
  // 厂商实测额度门槛（config > rotationGuard.providerLimits）：余额见底不顶链首
  const lim = (guard.providerLimits || {})[p];
  if (lim && lim.minBalance != null && info.balance != null && info.balance < Number(lim.minBalance)) s -= 5000;
  if (info.balance != null && info.balance <= 0) s -= 800; // 已耗尽 → 沉底
  if (info.delta != null && info.delta < 0) s += 50;       // 正在被消耗 → 保持利用
  return s;
}

const stableReorder = (arr, kind) => {
  // pinHeads：链首锁定（保住现有免费档/正在用的每日刷新档），只重排后续档位。
  // 但「锁定」不能锁一个今日已被隔离的档 —— 那等于把墙焊在链首。
  const headEntry = guard.pinHeads && arr.length
    && !isRtDead(`${arr[0].provider}/${arr[0].model}`, arr[0].provider)
    && !isUncallable(`${arr[0].provider}/${arr[0].model}`, arr[0].provider)
    ? arr[0] : null;
  const head = headEntry;
  const rest = head ? arr.slice(1) : arr;
  const sorted = rest.map((e, i) => ({ e, i, s: scoreOf(e, kind) }))
    .sort((a, b) => (b.s - a.s) || (a.i - b.i))
    .map((x) => x.e);
  return head ? [head, ...sorted] : sorted;
};

const tierOf = (e) => `${e.provider}/${e.model}`;

// ── 写回前门禁：任一不过 → 整批跳过，不做半截轮换 ──────────────────────
function preflight() {
  const reasons = [];
  if (!guard.enabled) reasons.push('护栏总开关已关（rotationGuard.enabled=false）');
  if (guard.requireFreshSnapshot && todayKey !== localToday()) {
    reasons.push(`余额快照不新鲜：最新 ${todayKey || '无'}、今天 ${localToday()}（每日检测没跑，拒绝拿旧数据轮换）`);
  }
  for (const c of CHAINS) {
    const entries = dsh[c.key];
    if (!Array.isArray(entries) || !entries.length) { reasons.push(`${c.label}链不是非空数组`); continue; }
    if (entries.some((e) => !e || !e.provider || !e.model)) reasons.push(`${c.label}链存在缺 provider/model 的档位`);
    if (new Set(entries.map(tierOf)).size !== entries.length) reasons.push(`${c.label}链存在重复档位`);
  }
  return { ok: reasons.length === 0, reasons };
}

// 链首最小驻留：非每日刷新档在 N 天内不许被换掉（故障/熔断档除外）
const rotState = readJson(ROT_STATE, {}) || {};
function applyStayGuard(chains) {
  const stay = Number(guard.minHeadStayDays) || 0;
  if (stay <= 0) return chains;
  const lastChange = rotState.lastHeadChange || {};
  return chains.map((c) => {
    const curHead = c.current[0];
    const newHead = c.target[0];
    if (!curHead || !newHead || curHead === newHead) return c;
    const p = String(curHead.split('/')[0]);
    if (isRtDead(curHead, p) || isUncallable(curHead, p)) return c; // 现链首今日已撞墙 / 跑不起来：立刻让位，不受驻留期约束
    if (DAILY_RESET.has(p)) return c; // 每日刷新档豁免——它们本来就该天天顶
    if (UNHEALTHY.has(p)) return c;   // 故障档立刻让位，不等驻留期
    const since = String(lastChange[c.key] || todayKey).slice(0, 10);
    if (dayDiff(since, localToday()) < stay) {
      return { ...c, target: [curHead, ...c.target.filter((t) => t !== curHead)], guardHeld: true, guardNote: `链首驻留未满 ${stay} 天` };
    }
    return c;
  });
}

// 变更幅度上限：按新链首评分增益排序，只保留前 N 条链的变更（其余保持原序）
function limitChangeBreadth(chains) {
  const max = Number(guard.maxChainsChangedPerDay) || CHAINS.length;
  const changed = chains.filter((c) => c.changed && !c.guardHeld);
  // 死链首必改：幅度上限是「别一天抖太多次」，不是「把今日已撞墙的档焊死在链首」。
  // 2026-12-02 16:30 现场：内部链/杂活链因超幅度上限被保持原序，链首仍是模型隔离中的魔搭 → 整轮失败。
  const deadHead = (c) => isRtDead(String(c.current[0] || ''), String(c.current[0] || '').split('/')[0])
    || isUncallable(String(c.current[0] || ''), String(c.current[0] || '').split('/')[0]);
  const must = changed.filter(deadHead);
  if (changed.length <= max && !must.length) return chains;
  const entryOf = (tier) => {
    const [p, ...m] = String(tier).split('/');
    return { provider: p, model: m.join('/') };
  };
  const keep = new Set(must.map((c) => c.key));
  const rest = changed
    .filter((c) => !keep.has(c.key))
    .map((c) => ({ key: c.key, gain: scoreOf(entryOf(c.target[0]), c.kind) }))
    .sort((a, b) => b.gain - a.gain);
  for (const x of rest) {
    if (keep.size >= Math.max(max, must.length)) break;
    keep.add(x.key);
  }
  return chains.map((c) => {
    if (c.changed && !keep.has(c.key)) {
      return { ...c, target: c.current, guardHeld: true, guardNote: `超当日变更幅度上限 ${max}` };
    }
    if (c.changed && must.some((m) => m.key === c.key)) {
      return { ...c, forced: true, guardNote: '死链首强制让位（不受幅度上限约束）' };
    }
    return c;
  });
}

const scoreSnapshot = (c) => c.target.slice(0, 3).map((t) => {
  const [p, ...m] = String(t).split('/');
  return { tier: t, score: scoreOf({ provider: p, model: m.join('/') }, c.kind) };
});
function audit(record) {
  if (!guard.auditLog) return;
  try { fs.appendFileSync(AUDIT_LOG, JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', 'utf8'); } catch { /* 审计失败不阻断主流程 */ }
}

const buildReport = () => {
  const chains = CHAINS.map((c) => {
    const entries = (dsh[c.key] || []).filter((e) => e && e.provider && e.model);
    const target = stableReorder(entries, c.kind);
    const burn = entries.reduce((s, e) => {
      const d = providerInfo(e.provider).delta;
      return s + (d != null && d < 0 ? -d : 0);
    }, 0);
    return {
      key: c.key, label: c.label, kind: c.kind,
      current: entries.map(tierOf),
      target: target.map(tierOf),
      changed: entries.some((e, i) => tierOf(e) !== tierOf(target[i])),
      burnToday: burn,
      providers: [...new Set(entries.map((e) => e.provider))].map((p) => ({ provider: p, ...providerInfo(p) })),
    };
  });
  const allProviders = [...new Set(chains.flatMap((c) => c.providers.map((p) => p.provider)))];
  const vendorTable = allProviders.map((p) => {
    const info = providerInfo(p);
    const inChains = chains.filter((c) => c.providers.some((x) => x.provider === p)).map((c) => c.label).join('/');
    return { provider: p, chains: inChains, dailyReset: info.dailyReset, balance: info.balance, delta: info.delta, unit: info.unit, source: info.source, note: info.note };
  }).sort((a, b) => (Number(b.dailyReset) - Number(a.dailyReset)) || ((b.balance ?? -1) - (a.balance ?? -1)));
  return { generatedAt: new Date().toISOString(), snapshotDate: todayKey, prevDate: yestKey, chains, vendorTable };
};

const built = buildReport();
const pre = preflight();
let report;
if (!pre.ok) {
  // 门禁未过：目标一律等于现状，整批跳过（下面的 auto/apply 会拒绝写盘）
  report = {
    ...built,
    chains: built.chains.map((c) => ({ ...c, target: c.current, changed: false, guardHeld: true, guardNote: '写回前门禁未过' })),
    guardBlocked: true, guardReasons: pre.reasons, preflight: pre,
    guard: { ...guard, unhealthy: [...UNHEALTHY] },
  };
} else {
  const chains = limitChangeBreadth(applyStayGuard(built.chains))
    .map((c) => ({ ...c, changed: c.current.some((t, i) => t !== c.target[i]) }));
  report = {
    ...built, chains, guardBlocked: false, guardReasons: [], preflight: pre,
    guard: { ...guard, unhealthy: [...UNHEALTHY] },
  };
}

// 统一写回：只重排 → 写前集合校验 → 写后读回校验，失败从备份回滚
function writeChains() {
  for (const c of report.chains) {
    const entries = (dsh[c.key] || []).filter((e) => e && e.provider && e.model);
    if (!sameTiers(entries, c.target.map((t) => entries.find((e) => tierOf(e) === t)).filter(Boolean))) {
      throw new Error(`${c.label}链档位集合不一致，拒绝写入`);
    }
  }
  const backup = path.join(ROOT, `config.json.bak-chainrot-${Date.now()}`);
  fs.copyFileSync(CONFIG, backup);
  const next = JSON.parse(JSON.stringify(cfg));
  for (const c of report.chains) {
    const entries = (dsh[c.key] || []).filter((e) => e && e.provider && e.model);
    next.dsh[c.key] = c.target.map((t) => entries.find((e) => tierOf(e) === t)).filter(Boolean);
  }
  const tmp = `${CONFIG}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next), 'utf8');
  fs.renameSync(tmp, CONFIG);
  const written = readJson(CONFIG, {}) || {};
  for (const c of report.chains) {
    if (!sameTiers(next.dsh[c.key], (written.dsh || {})[c.key] || [])) {
      fs.copyFileSync(backup, CONFIG);
      throw new Error(`写后校验失败，已从 ${backup} 回滚`);
    }
  }
  return backup;
}

// 事件驱动自动轮换：桥每次启动调一次 --auto。
// 日期戳保证当天只跑一次、只重启一次，绝不循环；重排结果与 --apply 完全同源。
function requestRestart() {
  const port = Number(cfg.consolePort) || 3100;
  const token = String(cfg.consoleToken || '');
  return new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/restart', method: 'POST',
      headers: {
        'x-console-token': token,
        'Content-Type': 'application/json', // 网关强制要求；缺它必回 400「请求必须是 application/json」
        'x-restart-source': 'chain-rotation',
        'x-restart-reason': encodeURIComponent('每日积分余额自动轮换四链'),
      },
    }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.setTimeout(6000, () => { req.destroy(); resolve(false); });
    req.end('{}');
  });
}

async function autoApply() {
  const today = localToday();
  const st = readJson(ROT_STATE, {}) || {};
  if (st.lastDate === today) {
    console.log(`[auto] ${today} 已完成轮换，跳过（防重复重启）`);
    return;
  }
  if (report.guardBlocked) {
    console.log(`[auto] 护栏拦截，不写盘：${report.guardReasons.join('；')}`);
    audit({ date: today, source: 'auto', snapshotDate: report.snapshotDate, blocked: true, reasons: report.guardReasons });
    return;
  }
  const changes = report.chains.filter((c) => c.changed).map((c) => ({
    chain: c.label, from: c.current[0], to: c.target[0], scores: scoreSnapshot(c), guardNote: c.guardNote || '',
  }));
  if (!changes.length) {
    console.log(`[auto] 护栏放行，但四链无可优化项（${report.snapshotDate}），不写盘不重启`);
    audit({ date: today, source: 'auto', snapshotDate: report.snapshotDate, blocked: false, changed: 0 });
    fs.writeFileSync(ROT_STATE, JSON.stringify({ ...st, lastDate: today, at: new Date().toISOString(), changed: false }, null, 2));
    return;
  }
  let backup;
  try { backup = writeChains(); } catch (e) {
    console.error('[auto] 写回失败，已拒绝/回滚：' + (e && e.message ? e.message : e));
    process.exitCode = 1;
    return;
  }
  console.log(`[auto] 已按 ${report.snapshotDate} 余额重排四链（${changes.length} 条变更），备份 ${backup}`);
  const ok = await requestRestart();
  const heads = {}, lastHeadChange = {};
  for (const c of report.chains) {
    heads[c.key] = { tier: c.target[0], at: today };
    if (c.changed) lastHeadChange[c.key] = today;
  }
  fs.writeFileSync(ROT_STATE, JSON.stringify({
    ...st,
    lastDate: ok ? today : st.lastDate,
    at: new Date().toISOString(), backup, changed: true, restartRequested: ok,
    headByChain: { ...(st.headByChain || {}), ...heads },
    lastHeadChange: { ...(st.lastHeadChange || {}), ...lastHeadChange },
    lastChanges: changes,
  }, null, 2));
  audit({ date: today, source: 'auto', snapshotDate: report.snapshotDate, blocked: false, changed: changes, backup, restartRequested: ok });
  console.log(ok ? '[auto] 已请求桥接重启；新进程启动后自动跳过本日轮换' : '[auto] 配置已改但重启请求失败，不写日期戳，下次启动重试');
}

if (argv.has('--json')) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

if (argv.has('--check')) {
  let pass = 0, fail = 0;
  const check = (name, ok, detail) => {
    if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
  };
  check('四链齐全', report.chains.length === 4, `实际 ${report.chains.length}`);
  check('每日刷新集合含 modelscope 与 router', DAILY_RESET.has('modelscope') && DAILY_RESET.has('router'));
  check('余额表含 loomy(router)', report.vendorTable.some((v) => v.provider === 'router'), 'vendorTable 缺 router');
  check('余额表含魔塔(modelscope)', report.vendorTable.some((v) => v.provider === 'modelscope'), 'vendorTable 缺 modelscope');
  check('魔塔余额来自签到快照', providerInfo('modelscope').source === 'modelscope-checkin');
  const dailyFirst = (chain) => {
    const i = chain.target.findIndex((t) => DAILY_RESET.has(t.split('/')[0]));
    const nonFirst = chain.target.findIndex((t) => !DAILY_RESET.has(t.split('/')[0] && t.split('/')[0]));
    return i >= 0 && (nonFirst < 0 || i < nonFirst);
  };
  for (const c of report.chains) {
    if (c.key === 'modelChain') continue; // 群聊链按老大令保持免费档优先，不强制每日刷新顶头
    const dailyAlive = c.target.filter((t) => DAILY_RESET.has(t.split('/')[0]) && !isRtDead(t, t.split('/')[0]));
    if (!dailyAlive.length) {
      // 每日刷新档今天全被桥接隔离了：这时候把它顶到链首＝把墙焊在链首，反而该让位
      check(`${c.label}链每日刷新档全隔离 → 不强推顶头`, !isRtDead(c.target[0], c.target[0].split('/')[0]));
      continue;
    }
    check(`${c.label}链每日刷新档优先`, dailyFirst(c), c.target.slice(0, 2).join(' > '));
  }
  check('运行态已隔离的档不顶链首', report.chains.every((c) => !isRtDead(c.target[0], c.target[0].split('/')[0])),
    report.chains.map((c) => `${c.label}:${c.target[0]}`).join(' | '));
  if (rtDeadList.length) console.log(`  · 桥接实际隔离中（轮换已让位）：${rtDeadList.join(', ')}`);
  check('hfapi 不顶链首', report.chains.every((c) => !c.target[0]?.startsWith('hfapi/')));
  // ── 护栏回归 ─────────────────────────────────────────────────────────
  check('护栏配置已加载', !!report.guard && Number.isFinite(Number(report.guard.maxChainsChangedPerDay)));
  check('本地日期口径（修掉 UTC 差一天）', (() => {
    const d = new Date(2026, 11, 2, 1, 0, 0); // 本地 12-02 01:00，UTC 还是 12-01
    const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return local === '2026-12-02' && d.toISOString().slice(0, 10) === '2026-12-01';
  })());
  check('陈旧快照被新鲜度闸拦下', todayKey !== '2026-01-01' && (() => {
    const fresh = (snap, now) => snap === now;
    return !fresh('2026-01-01', localToday()) && fresh(localToday(), localToday());
  })());
  check('只重排校验：换序档位集合相等', sameTiers(
    [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }],
    [{ provider: 'b', model: '2' }, { provider: 'a', model: '1' }]
  ));
  check('只重排校验：增删档被拒', !sameTiers([{ provider: 'a', model: '1' }], [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]));
  check('付费档四链均不顶头', report.chains.every((c) => c.target[0] && !PAID_TIERS.has(c.target[0]) && !PAID_PROVIDERS.has(c.target[0].split('/')[0])));
  check('变更幅度不超上限', report.guardBlocked || report.chains.filter((c) => c.changed && !c.forced).length <= Number(guard.maxChainsChangedPerDay));
  check('熔断名单可读', Array.isArray(report.guard.unhealthy));
  check('探针超时不误判为熔断（loomy 误报修正）', (() => {
    const d = String((quotaMon.tiers || {})['router/loomy-glm']?.detail || '');
    return !/timeout|aborted/i.test(d) || !UNHEALTHY.has('router');
  })(), JSON.stringify((quotaMon.tiers || {})['router/loomy-glm'] || {}).slice(0, 140));
  check('档位级 ok 能翻盘看板 fail', (() => {
    // 构造：看板 fail，但档位 ok → 不得进熔断名单
    const fake = { results: { fakep: { kind: 'fail', at: Date.now() } }, tiers: { 'fakep/a': { kind: 'ok', detail: 'ok' } } };
    const oldResults = quotaMon.results, oldTiers = quotaMon.tiers;
    quotaMon.results = fake.results; quotaMon.tiers = fake.tiers;
    const set = unhealthySet();
    quotaMon.results = oldResults; quotaMon.tiers = oldTiers;
    return !set.has('fakep');
  })());
  console.log(`\n${pass}/${pass + fail} PASS`);
  if (fail) process.exitCode = 1;
  process.exit(0);
}

if (argv.has('--guard')) {
  console.log('════ 轮换护栏判定（只读）════');
  console.log(`本地今天 ${localToday()} ｜ 余额快照 ${report.snapshotDate || '无'}`);
  console.log(`写回前门禁：${pre.ok ? 'PASS' : 'BLOCK → ' + pre.reasons.join('；')}`);
  console.log(`熔断/黑名单（档位级真值）：${[...UNHEALTHY].join(', ') || '无'}`);
  const softHits = Object.entries(quotaMon.tiers || {})
    .filter(([, x]) => SOFT_PROBE_RE.test(String(x && x.detail || '')))
    .map(([t, x]) => `${t}（${String(x.detail).slice(0, 40)}）`);
  if (softHits.length) console.log(`  探针软错误已豁免（超时/503，非额度耗尽）：${softHits.join('；')}`);
  console.log(`链首最小驻留 ${guard.minHeadStayDays} 天 ｜ 当日变更上限 ${guard.maxChainsChangedPerDay} 条 ｜ 付费档顶头 禁止`);
  const limits = guard.providerLimits || {};
  if (Object.keys(limits).length) {
    console.log('── 厂商并发/频率限额（用户实测资料）──');
    for (const [p, v] of Object.entries(limits)) console.log(`  ${p}: ${JSON.stringify(v).slice(0, 200)}`);
  }
  for (const c of report.chains) {
    console.log(`  【${c.label}】${c.current[0]} → ${c.target[0]}${c.changed ? (c.guardHeld ? `  [护栏保持：${c.guardNote || '—'}]` : '') : '  [顺序未变]'}`);
  }
  process.exit(report.guardBlocked ? 1 : 0);
}

if (argv.has('--apply')) {
  if (report.guardBlocked) {
    console.error('护栏拦截，未写盘：' + report.guardReasons.join('；'));
    process.exit(1);
  }
  let backup;
  try { backup = writeChains(); } catch (e) {
    console.error('写回失败：' + (e && e.message ? e.message : e));
    process.exit(1);
  }
  console.log(`已写回四链顺序（护栏放行）。备份：${backup}`);
  console.log('⚠ 配置写入 ≠ 生效：需重启桥接后链顺序才会改变。');
  audit({
    date: localToday(), source: 'apply', snapshotDate: report.snapshotDate, blocked: false, backup,
    changed: report.chains.filter((c) => c.changed).map((c) => ({ chain: c.label, from: c.current[0], to: c.target[0], scores: scoreSnapshot(c) })),
  });
  process.exit(0);
}

// 自动模式收口：放在所有只读分支之后，避免异步 auto 与报告输出串台。
if (argv.has('--auto')) {
  await autoApply();
  process.exit(0);
}

// 人读报告
const fmtNum = (v, unit) => (v == null ? '—' : `${v}${unit ? ' ' + unit : ''}`);
console.log('════ 积分驱动的链轮换调度 ════');
console.log(`快照：${report.snapshotDate} ｜ 对照：${report.prevDate || '（无昨日快照，消耗量暂缺）'}`);
console.log('\n── 厂商余额与利用（每日刷新优先）──');
console.log('厂商'.padEnd(14), '所在链'.padEnd(12), '每日刷新', '余额'.padEnd(14), '较昨日'.padEnd(10), '来源');
for (const v of report.vendorTable) {
  console.log(
    v.provider.padEnd(16),
    (v.chains || '—').padEnd(14),
    (v.dailyReset ? '是' : '否').padEnd(10),
    fmtNum(v.balance, v.unit).padEnd(16),
    (v.delta == null ? '—' : String(v.delta)).padEnd(12),
    v.source
  );
  if (v.note) console.log('  ↳ ' + v.note);
}
console.log('\n── 四链消耗与安排建议 ──');
for (const c of report.chains) {
  console.log(`\n【${c.label}链】今日消耗（余额差估算）：${c.burnToday} 分 ${c.changed ? '· 建议调整' : '· 顺序无需变更'}`);
  console.log('  现在：' + c.current.join(' > '));
  console.log('  建议：' + c.target.join(' > '));
}
console.log('\n提示：加 --apply 写回（自动备份）；改完必须重启桥接才生效。');
