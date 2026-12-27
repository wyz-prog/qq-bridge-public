#!/usr/bin/env node
/**
 * apply-fixed-compaction.mjs —— 把 DSH 压缩触发点固定成「绝对 token 值」
 *
 * 背景（2026-11-11，老大要求「设个固定压缩值，按上限 128K 来」）：
 *   dsh-compaction-basic 只认相对窗口的 thresholdRatio，且 validateKeys 严格拒绝未知键，
 *   所以没法往 cordis.patch.yml 里塞一个 thresholdTokens 字段。
 *   但真实触发点是：
 *     thresholdTokens = floor(min(contextWindow × thresholdRatio,
 *                                 contextWindow − reservedCompletionTokens − headroomTokens))
 *   （asar 内建版 resolveCompactSpec 与 dsh-world/compaction 版 compactIfNeeded 公式一致）
 *   于是把每条 modelPolicy 的 ratio 折算成 FIXED / contextWindow，
 *   就能让所有 ≥128K 的档在同一绝对 token 数触发压缩 —— 与当前用的是哪档模型无关。
 *   切模型时 compactPressure 用目标档 spec 判断，上下文恒 < 固定值 ⇒ 不会临时压缩 ⇒
 *   不会再撞「切模型 → 压缩失败 → 报错」。
 *
 * 单一来源：config.json > dsh.modelChainPolicy.fixedCompactionTokens（默认 98304 = 96K）
 *   推导：131072(128K) − 8192(实测输出预留) − 16384(headroom) = 106496(104K)，再留 8K 缓冲。
 *
 * 用法：
 *   node scripts/apply-fixed-compaction.mjs                     # 预演，不写
 *   node scripts/apply-fixed-compaction.mjs --apply            # 写入 patch（自动备份）
 *   node scripts/apply-fixed-compaction.mjs --tokens 90112 --apply
 *   node scripts/apply-fixed-compaction.mjs --patch <旧备份>   # 对照
 *
 * 只做文本行级替换，保留全部注释、缩进、行尾说明（老大红线：不破坏格式）。幂等。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
// 2026-11-24：patch 含 `!!js` 行，原生 js-yaml 抛 unknown tag（会让「写前自检」误判不合法而中止）。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const optOf = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const APPLY = argv.includes('--apply');
const PATCH = optOf('--patch', path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'));
const CFG = path.join(ROOT, 'config.json');

let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { /* 允许 --patch 单测 */ }
const FIXED = Number(optOf('--tokens', cfg.dsh?.modelChainPolicy?.fixedCompactionTokens ?? 98304));
const RESERVED = Number(optOf('--reserved', 8192));
const MIN_WINDOW = 131072; // 128K：窗口小于它的档不参与折算，由 pressureBudget 自动钳到更小值
const NOTE_TAG = 'FIXED_COMPACTION_20261111';

// 2026-11-15：两个「不按 FIXED 折算」的分组，口径必须与 verify-compaction-policy.mjs 一致。
// 起因：本脚本原本只会写 FIXED/win，于是任何一次 --apply 都会把
//   私聊 router/loomy-glm 的 0.22（231K）改回 0.0937（96K）、
//   私聊链头 codearts/openpangu-2.0-pro 的 0.6（157K）改回 0.375（96K），
// 而且不报错、注释还写着「固定 96K」—— 正是 config 里那句
// 「豁免档改 apply-fixed-compaction.mjs 时按本分组折算」本来要防的静默漂移。
//   ① 私聊分组：privateFixedCompactionTiers → privateFixedCompactionTokens
//   ② 按档豁免：fixedCompactionExceptionTiers → 每档写在表里的 token 值
const PRIVATE_TOKENS = Number(optOf('--private-tokens', cfg.dsh?.modelChainPolicy?.privateFixedCompactionTokens ?? 0));
const PRIVATE_TIERS = new Set(cfg.dsh?.modelChainPolicy?.privateFixedCompactionTiers || []);
const EXCEPTION_TIERS = new Map(
  Object.entries(cfg.dsh?.modelChainPolicy?.fixedCompactionExceptionTiers || {})
    .map(([t, v]) => [t, Number(v)])
    .filter(([, v]) => Number.isFinite(v) && v > 0),
);
/** 这一档该折算到的绝对触发点（豁免值 > 私聊分组值 > 全局 FIXED）。 */
const targetFor = (tier) =>
  (EXCEPTION_TIERS.get(tier) || (PRIVATE_TIERS.has(tier) ? PRIVATE_TOKENS : 0) || FIXED);
/** 写进 yml 行尾注释的标签，让人一眼看出这档为什么是这个值。 */
const labelFor = (tier) => {
  const t = targetFor(tier);
  const k = Math.round(t / 1024);
  if (EXCEPTION_TIERS.has(tier)) return `本档豁免 ${k}K`;
  if (PRIVATE_TIERS.has(tier)) return `私聊 ${k}K`;
  return `固定 ${k}K`;
};

if (!Number.isInteger(FIXED) || FIXED < 16384 || FIXED > MIN_WINDOW - RESERVED - 16384) {
  console.error(`固定值 ${FIXED} 不合法：应在 [16384, ${MIN_WINDOW - RESERVED - 16384}] 内（128K 上限留足输出与 headroom）`);
  process.exit(1);
}
if (!fs.existsSync(PATCH)) { console.error(`找不到 patch：${PATCH}`); process.exit(1); }

const raw = fs.readFileSync(PATCH, 'utf8');
// 2026-11-12：并发写入守卫。11-12 22:21~22:43 期间，另一窗口在改同一份 config.json /
// cordis.patch.yml（router/loomy-glm 就是我改完 4 分钟后被第三方加进去的）。两个会话各自
// 「读 → 改 → 整份写回」时，后写者会把先写者的改动静默覆盖，而且两边都不报错。
// 这里记下读取时刻的 mtime，写入前再比一次：变了就中止，要人确认后加 --force 才覆盖。
const mtimeAtRead = fs.statSync(PATCH).mtimeMs;
const eol = raw.includes('\r\n') ? '\r\n' : '\n';
const parsed = loadCordisYaml(raw);
const flat = Array.isArray(parsed) ? parsed : [];
const llm = flat.find((x) => x && x.id === 'llm-pi-ai');
const cb = flat.find((x) => x && x.id === 'compaction-basic');
if (!llm || !cb) { console.error('patch 结构异常：找不到 llm-pi-ai / compaction-basic'); process.exit(1); }

// provider/model -> contextWindow
// sourceWins 只收 providers 里声明过的源档：全局兜底 ratio 按「真实存在的最大源档窗口」折算，
// 不能被下面补进来的 vision 孪生档抬高（modelWindows 里 hfapi-vision/hy4=1048576 会让
// 全局 ratio 从 0.0983 掉到 0.0938，产生一次毫无必要的全局改动）。
const windows = {};
const sourceWins = [];
for (const [pid, p] of Object.entries(llm.config?.providers || {})) {
  for (const m of (Array.isArray(p?.models) ? p.models : [])) {
    if (m?.id) {
      const w = Number(m.contextWindow) || 0;
      windows[`${pid}/${m.id}`] = w;
      if (w > 0) sourceWins.push(w);
    }
  }
}

// 2026-11-12 补：窗口表的第二来源（修「vision 档永远不参与折算」的静默漂移）。
// `X-vision/model` 是 dsh-vision-router 运行期克隆出来的孪生档，**不在 providers 里声明**，
// 窗口只写在 config.json 的 dsh.modelWindows。旧逻辑 win=0 就 `continue`，于是：
//   · 手工/体检都以为 vision 档已经对齐，实际它从没被本脚本碰过；
//   · 一旦改固定值重跑 --apply，22 个非 vision 档跟着动、12 个 vision 档原地不动 → 立刻又漂。
// 取数口径与 verify-compaction-policy.mjs 逐字一致：
//   providers 优先 → vision 档先取源档窗口 → 源档也没有才用 modelWindows。
// （vision 运行时窗口恒等于源档，若这里改用 modelWindows，1048576 与 1000000 之差会算出假偏差。）
const mw = cfg?.dsh?.modelWindows || {};
const winFromModelWindows = [];
for (const [tier, w] of Object.entries(mw)) {
  if (windows[tier] !== undefined) continue;
  const m = /^(.+)-vision\/(.+)$/.exec(tier);
  if (m && windows[`${m[1]}/${m[2]}`] !== undefined) {
    windows[tier] = windows[`${m[1]}/${m[2]}`];
  } else {
    windows[tier] = Number(w) || 0;
  }
  winFromModelWindows.push(tier);
}
const policies = Array.isArray(cb.config?.modelPolicies) ? cb.config.modelPolicies : [];
const globalHeadroom = Number(cb.config?.headroomTokens ?? 65536);

/** 运行时有效触发点（两版插件公式一致）。 */
const effective = (win, ratio, headroom) =>
  Math.floor(Math.min(win * ratio, win - RESERVED - headroom));

// 逐档算目标 ratio / retainTokens
const plan = new Map();
for (const p of policies) {
  const tier = `${p.provider}/${p.model}`;
  const win = windows[tier] || 0;
  const headroom = Number(p.headroomTokens ?? globalHeadroom);
  const maxTokens = Number(p.maxTokens ?? cb.config?.maxTokens ?? headroom);
  const oldRatio = Number(p.thresholdRatio || 0);
  if (win >= MIN_WINDOW) {
    // 向下取 4 位小数：宁可早一点触发，也绝不越过目标值
    const target = targetFor(tier);
    const r = Math.floor((target / win) * 10000) / 10000;
    plan.set(tier, {
      win, headroom, maxTokens, oldRatio, ratio: r,
      // 2026-11-13 根因修复：16384 -> 6144（与 cordis.patch.yml 全局值、全局 globalRetain 三处同步）。
      // 为什么：retainTokens 是「启发式 chars/4 token」，中文实际约 2.4 字/token，被低估 2.4 倍，
      // 16384 等价于要求保留约 6.7 万字原文。可压缩表面常常只有 17~24K 启发式 token，retain 吃掉
      // 67%~95%，selectCompactableRange 从尾部贪心凑够 16384 就停在倒数第二个节点 —— 待压区间退化到
      // 756 token；而摘要模板固定 8 段骨架，最小产出恒在 771~1380 token，于是反复抛
      // 「summary is not smaller than the shadowed content」（历史 1041 次压缩里占 171 次）。
      // 6144 等价约 2.5 万字原文，待压区间回到 4517~12221，是摘要产出的 3~9 倍。
      // 缩小该值只会让「retainTokens < thresholdTokens(98304)」校验更容易通过，无配置冲突风险；
      // 小窗口档走下面的 win < MIN_WINDOW 分支，不受这里影响。
      retain: 6144, fixed: true,
      eff: effective(win, r, headroom),
      comment: `${labelFor(tier)}｜${win} × ${r} = ${Math.floor(win * r)}`,
    });
  } else {
    // 窗口 <128K 的档（32K/16K）：保留原 ratio，由 min(pressureBudget) 自动钳到更小值，天然安全。
    // 但 retainTokens 必须小于有效触发点，否则 compaction-basic 加载/运行期会抛
    // 「retainTokens must be less than threshold tokens」。
    // win=0 只剩一种可能：策略里写了、但 providers 与 modelWindows 都查不到窗口的孤儿档。这种
    // 档跑不起来，保持原值并放行，不去猜一个窗口把它改坏。
    const eff = win > 0 ? effective(win, oldRatio, headroom) : 0;
    const retain = win > 0 ? Math.min(4096, Math.max(512, Math.floor(eff / 3))) : 1024;
    plan.set(tier, {
      win, headroom, maxTokens, oldRatio, ratio: oldRatio,
      retain, fixed: false, eff,
      comment: `小窗口档保留原值｜pressureBudget 自动钳到 ${eff}`,
    });
  }
}

const maxWin = Math.max(...sourceWins, MIN_WINDOW);
const globalRatio = Math.floor((FIXED / maxWin) * 10000) / 10000;
// 与上面 plan 里的 retain 保持同一个数（2026-11-13 根因修复：16384 -> 6144）。
// 这行只在「yml 里全局区还没有 retainTokens 行」时才会被写进去；已有行不会被脚本改写，
// 但新环境/回滚重生成 yml 时必须落到 6144，否则根因修复会被悄悄退回。
const globalRetain = 6144;

// ── 文本行级替换（保留注释/缩进/格式） ──────────────────────────────
const lines = raw.split(/\r?\n/);
const isBlockStart = (l) => /^- id: compaction-basic\s*$/.test(l);
const isNextBlock = (l) => /^- id: \S+/.test(l);
const bs = lines.findIndex(isBlockStart);
if (bs < 0) { console.error('找不到 compaction-basic 块起始行'); process.exit(1); }
let be = lines.length;
for (let i = bs + 1; i < lines.length; i++) if (isNextBlock(lines[i])) { be = i; break; }
const mp = lines.findIndex((l, i) => i > bs && i < be && /^\s{4}modelPolicies:\s*$/.test(l));
if (mp < 0) { console.error('找不到 modelPolicies 行'); process.exit(1); }

const changed = { ratio: 0, retain: 0, insert: 0 };
const pad = (s, n) => String(s).padEnd(n);

// 编辑先收集到 Map<原始行号, 替换后的若干行>，最后从后往前统一 splice —— 绝不产生索引漂移。
const edits = new Map();
const put = (idx, arr) => { edits.set(idx, arr); };
const indentOf = (l) => (l.match(/^(\s*)/) || ['', '        '])[1];

// ① 全局区
let gRatioLine = -1;
for (let i = bs + 1; i < mp; i++) {
  if (/^\s{4}thresholdRatio:\s*[0-9.]+\s*(#.*)?$/.test(lines[i])) { gRatioLine = i; break; }
}
if (gRatioLine < 0) { console.error('找不到全局 thresholdRatio 行'); process.exit(1); }
const hasGlobal = (key) => lines.slice(bs + 1, mp).some((l) => new RegExp(`^\\s{4}${key}:`).test(l));
const globalAdds = [];
if (!hasGlobal('retainTokens')) globalAdds.push(`    retainTokens: ${globalRetain} # 绝对尾部保留；避开 retainRatio(0.16) < ratio 的加载期冲突`);
if (!hasGlobal('headroomTokens')) globalAdds.push(`    headroomTokens: 16384`);
if (!hasGlobal('maxTokens')) globalAdds.push(`    maxTokens: 16384`);
put(gRatioLine, [
  `    thresholdRatio: ${globalRatio} # 固定 ${Math.round(FIXED / 1024)}K｜兜底按最大窗口 ${maxWin} 折算，任何未配策略的档都早压`,
  ...globalAdds,
]);
changed.ratio++;
changed.insert += globalAdds.length;

// ② 逐档 modelPolicies 区：只读扫描原始 lines，记录每条 policy 的关键行号
const policyEdits = [];
const skippedNoWindow = []; // 策略里存在、但查不到窗口的孤儿档
let curTier = null, ratioIdx = -1, retainIdx = -1, headroomIdx = -1;
for (let i = mp + 1; i < be; i++) {
  const l = lines[i];
  const mProv = l.match(/^\s{6}- provider:\s*(\S+)/);
  if (mProv) {
    if (curTier) policyEdits.push({ tier: curTier, ratioIdx, retainIdx, headroomIdx });
    curTier = null; ratioIdx = retainIdx = headroomIdx = -1;
    for (let j = i + 1; j < Math.min(i + 8, be); j++) {
      const mm = lines[j].match(/^\s{8}model:\s*(\S+)/);
      if (mm) { curTier = `${mProv[1]}/${mm[1]}`; break; }
      if (/^\s{6}- provider:/.test(lines[j])) break;
    }
    continue;
  }
  if (!curTier) continue;
  if (/^\s{8}thresholdRatio:\s*[0-9.]+/.test(l)) ratioIdx = i;
  else if (/^\s{8}retainTokens:\s*\d+/.test(l)) retainIdx = i;
  else if (/^\s{8}headroomTokens:\s*\d+/.test(l)) headroomIdx = i;
}
if (curTier) policyEdits.push({ tier: curTier, ratioIdx, retainIdx, headroomIdx });

for (const pe of policyEdits) {
  const p = plan.get(pe.tier);
  // 2026-11-12 修：这里原先写着「win=0 的是 vision 孪生档，本就不参与真实压缩，保持原样不动」，
  // 那是错的 —— dsh-vision-router 会把 provider 改写成 *-vision，看图那一整轮跑的就是孪生档，
  // 它有真实的 thresholdRatio 与真实触发点。现在窗口已从 modelWindows 补齐，vision 档会正常
  // 走进下面的折算分支；win=0 只剩查不到窗口的孤儿档。
  if (!p || p.win <= 0) {
    if (p) skippedNoWindow.push(pe.tier);
    continue;
  }
  const ratioLines = [];
  let ratioIndent = '        ';
  if (pe.ratioIdx >= 0) {
    ratioIndent = indentOf(lines[pe.ratioIdx]);
    ratioLines.push(`${ratioIndent}thresholdRatio: ${p.ratio} # ${p.comment}`);
    changed.ratio++;
  }
  if (pe.retainIdx >= 0) {
    put(pe.retainIdx, [lines[pe.retainIdx].replace(/(retainTokens:\s*)\d+/, `$1${p.retain}`)]);
    changed.retain++;
  } else if (!p.fixed) {
    // 小窗口档必须显式覆盖 retainTokens（全局 6K 也会大于它自己的有效触发点）。
    const retainLine = (ind) => `${ind}retainTokens: ${p.retain}`;
    if (pe.headroomIdx >= 0) {
      const l = lines[pe.headroomIdx];
      put(pe.headroomIdx, [l, retainLine(indentOf(l))]);
    } else if (pe.ratioIdx >= 0) {
      ratioLines.push(retainLine(ratioIndent));
    }
    changed.insert++;
  }
  if (pe.ratioIdx >= 0) put(pe.ratioIdx, ratioLines);
}

// ③ 块顶部加口径说明（幂等）
if (!lines.slice(bs, bs + 12).some((l) => l.includes(NOTE_TAG))) {
  const note = [
    `    # ═══ ${NOTE_TAG} 固定压缩触发点（老大 2026-11-11 要求，按 128K 上限）═══`,
    `    # 固定值 = ${FIXED} tokens（${Math.round(FIXED / 1024)}K）。推导：131072(128K) − ${RESERVED}(实测输出预留)`,
    `    #   − 16384(headroom) = 106496(104K)，再留 8K 缓冲 → ${FIXED}。切到 128K 档仍有 32K 余量。`,
    `    # 插件只认相对值，故逐档把 ratio 折算为 目标值/contextWindow；有效触发点 =`,
    `    #   min(窗口×ratio, 窗口−输出预留−headroom)。⚠️ 2026-11-15 起不是「全表一个值」：`,
    `    #   私聊分组（config.privateFixedCompactionTiers）走 ${PRIVATE_TOKENS || '(未启用)'}，`,
    `    #   按档豁免（config.fixedCompactionExceptionTiers）走各自的值（如 codearts 157286），`,
    `    #   其余 ≥128K 档仍是 ${FIXED}。三组口径由 verify-compaction-policy.mjs 分组硬校验。`,
    `    # 小窗口档（32K/16K）不折算，由 pressureBudget 自动钳到更小值，天然安全。`,
    `    # ⚠️ 下方 11-04/11-05/11-10 的历史注释里那些 0.7 / 0.08 / 80K 口径已被本段取代，`,
    `    #    仅作审计轨迹保留；改固定值用：node scripts/apply-fixed-compaction.mjs --tokens N --apply`,
    `    # 回归：node scripts/verify-compaction-policy.mjs（含「触发点统一」硬断言）`,
  ];
  const at = bs + 3; // config: 之后
  put(at, [...note, lines[at]]);
  changed.insert += note.length;
}

// 从后往前应用，索引不会因前面的 splice 而漂移；已是目标值的行直接跳过（真幂等）
let skipped = 0;
for (const idx of [...edits.keys()].sort((a, b) => b - a)) {
  const arr = edits.get(idx);
  if (arr.length === 1 && lines[idx] === arr[0]) { skipped++; continue; }
  lines.splice(idx, 1, ...arr);
}
const realChanges = changed.ratio + changed.retain + changed.insert - skipped;

// ── 输出 ────────────────────────────────────────────────────────────
console.log('');
console.log('══ 固定压缩触发点 ═══════════════════════════════════════════════════');
console.log(`  patch: ${PATCH}`);
console.log(`  固定值: ${FIXED} tokens（${Math.round(FIXED / 1024)}K）｜输出预留: ${RESERVED}｜模式: ${APPLY ? '写入' : '预演'}`);
console.log('');
console.log(pad('档位', 34) + pad('窗口', 9) + pad('旧 ratio', 10) + pad('新 ratio', 10) + pad('有效触发点', 12) + '说明');
console.log('─'.repeat(112));
const fixedEff = [];
for (const [tier, p] of plan) {
  if (p.win <= 0) continue;
  if (p.fixed) fixedEff.push(p.eff);
  console.log(
    pad(tier, 34) + pad(p.win, 9) + pad(p.oldRatio, 10) + pad(p.ratio, 10) + pad(p.eff, 12) +
    (p.fixed ? labelFor(tier) : '小窗口自动钳制')
  );
}
console.log('─'.repeat(112));
// 2026-11-15：离散度按「目标值」分组算 —— 全表混算会把「本来就是三档值」误报成不统一，
// 把人练成无视告警。口径与 verify-compaction-policy.mjs 的分组一致。
const byTarget = new Map();
for (const [tier, p] of plan) {
  if (p.win <= 0 || !p.fixed) continue;
  const t = targetFor(tier);
  if (!byTarget.has(t)) byTarget.set(t, []);
  byTarget.get(t).push(p.eff);
}
for (const [t, effs] of [...byTarget].sort((a, b) => b[0] - a[0])) {
  const spread = Math.max(...effs) - Math.min(...effs);
  console.log(`  目标 ${t}：${effs.length} 个档，触发点 ${Math.min(...effs)}~${Math.max(...effs)}，离散度 ${spread} tokens（${spread <= 2048 ? '✓ 统一' : '✗ 不统一'}）`);
}
console.log(`  全局兜底 ratio: ${globalRatio}｜全局 retainTokens: ${globalRetain}`);
console.log(`  编辑：ratio ${changed.ratio} 行 / retain ${changed.retain} 行 / 新增 ${changed.insert} 行｜${skipped} 行已是目标值（跳过）｜实际变更 ${realChanges}`);
// 2026-11-12：把「窗口从 modelWindows 补进来」的档显式打出来。这些正是 vision 孪生档，
// 以前它们一条都不进这张表 —— 于是「表里全对、线上还在漂」谁也发现不了。
const mwOnly = [...plan.keys()].filter((t) => winFromModelWindows.includes(t));
if (mwOnly.length) {
  console.log(`  窗口取自 modelWindows 的档 ${mwOnly.length} 个（vision 孪生/插件动态注册）：${mwOnly.join(', ')}`);
}
if (skippedNoWindow.length) {
  console.log(`  ⚠ 查不到窗口、保持原值的档 ${skippedNoWindow.length} 个：${skippedNoWindow.join(', ')}`);
}

if (!APPLY) {
  console.log('\n（预演，未写入。加 --apply 落地）\n');
  process.exit(0);
}
if (realChanges <= 0) {
  console.log('\n✓ 已是目标配置，无需写入（未生成多余备份）。\n');
  process.exit(0);
}

const out = lines.join(eol);
// 写前 YAML 自检
try { loadCordisYaml(out); } catch (e) { console.error(`写回后 YAML 不合法，已中止：${e.message}`); process.exit(1); }
// 写前并发检测：读取后又被别人改过，说明有人同时在写这份配置。
const mtimeNow = fs.statSync(PATCH).mtimeMs;
if (mtimeNow !== mtimeAtRead && !argv.includes('--force')) {
  console.error(`\n✗ 中止写入：${PATCH} 在本次处理期间被外部修改过`);
  console.error(`  读取时 mtime=${new Date(mtimeAtRead).toLocaleTimeString()}，现在是 ${new Date(mtimeNow).toLocaleTimeString()}`);
  console.error('  有另一个窗口在改同一份配置。直接写入会覆盖掉它刚做的改动，且双方都不会报错。');
  console.error('  处理：先确认那边改了什么（diff 一下），确认要覆盖再加 --force 重跑。\n');
  process.exit(2);
}
const bak = `${PATCH}.bak-fixed-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)}`;
fs.copyFileSync(PATCH, bak);
fs.writeFileSync(PATCH, out, 'utf8');
console.log(`\n✓ 已写入，备份：${bak}`);
console.log('  下一步：node scripts/verify-compaction-policy.mjs，然后重启 DSH 生效。\n');
