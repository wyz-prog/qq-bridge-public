#!/usr/bin/env node
/**
 * DSH / QQ 桥 一键体检（只读，不改任何状态、不依赖任何定时任务）。
 *
 * 为什么有这个脚本（2026-11-04）：
 *   原先有 4 个 WorkBuddy 定时任务负责日报 / 压缩体检 / config 自检 / 限免到期提醒，
 *   但它们要「WorkBuddy 客户端开着 + 电脑开机」才会跑，电脑没开就直接跳过。
 *   而这些检查真正需要覆盖的时刻是「电脑刚开机、桥刚起来」——那时补一次就够了。
 *   所以改成事件驱动：src/bridge.js 的 main() 在启动时异步跑一次本脚本（--brief），
 *   结论落 state/doctor.log 与桥日志；用户任何时候想看全量简报，手动跑一次即可。
 *
 * 用法：
 *   node scripts/doctor.mjs            完整中文简报
 *   node scripts/doctor.mjs --brief   单行结论（供桥启动补检写日志）
 *   node scripts/doctor.mjs --json    机器可读
 *
 * 只读保证：本脚本不写任何文件；唯一的写动作在调用方（bridge.js 追加 doctor.log）。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { ratesAt, priceUsage } from '../src/model-prices.js';
// 2026-11-24：patch 含 `!!js` 行（credentials 仍是普通 YAML，继续用原生 yaml.load）。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';
import { probeFfmpeg, FFMPEG_MIN_MAJOR } from '../src/video-frames.js';
import { registerWorkspaceChecks } from './doctor-workspace-checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();
const BRIEF = process.argv.includes('--brief');
const AS_JSON = process.argv.includes('--json');
const issues = [];
const out = [];
const say = (s) => { if (!BRIEF && !AS_JSON) out.push(s); };
const run = (script, args = []) => execFileSync(process.execPath,
  [path.join(ROOT, 'scripts', script), ...args],
  { encoding: 'utf8', timeout: 25_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

const result = {
  at: new Date().toISOString(),
  configOk: false,
  compactionPolicyOk: false,
  compaction24h: { total: 0, failed: 0, byCode: {} },
  chain: {
    total: 0, groupFree: 0, quarantined: [], providerQuarantined: [], probeIssues: [], paidCursors: [],
    // 2026-11-12：杂活链头档「历史探针说挂了」不再当场报警，先记下来，
    // 等 [6] 实时探针跑完再裁（历史记录会被上游恢复甩在后面，见 [6] 后的注释）。
    hkHead: null, hkHeadStoredFail: false,
  },
  limitedFree: { tiers: [], expiresAt: '', daysLeft: null },
  video: null,
};

// ── 1. config.json 合法性 ────────────────────────────────────────────────
// 注：桥内 config-selfheal.mjs 已在每次读取时自动自愈，这里只做报告，不修复。
// CFG 留作后面各项复用（[4] 算「在用档」、[6] 查杂活链、[7] 查抽帧开关），避免重复读盘。
let CFG = null;
try {
  const raw = fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8');
  CFG = JSON.parse(raw);
  result.configOk = true;
  say('[1] config.json          ✓ 合法（桥内自愈模块已在读取时自动兜底）');
} catch (e) {
  issues.push('config.json 非法：' + e.message);
  say('[1] config.json          ✗ 非法：' + e.message);
}

// ── 2. 压缩策略体检（复用既有脚本，避免口径分叉）────────────────────────
// 2026-11-17 修：execFileSync 把「exit 1（跑完了、判定不通过）」也当异常抛，
//   于是「某档缺窗口」被报成「体检脚本执行失败」——看报告的人会以为脚本崩了要修脚本，
//   实际 stdout 里明明白白写着哪一档不达标。两者必须分开：
//     ① stdout 非空 → 脚本跑完了，按内容判定（exit 1 = 判定不通过）
//     ② stdout 为空 → 真跑不起来（ENOENT / 语法错 / 25s 超时），这时才叫执行失败
//   报错也别再塞 execFileSync 的 message —— 那开头是 node 绝对路径，90 字截断后
//   连关键信息都留不下，改成取 stderr 末两行。
try {
  const text = run('verify-compaction-policy.mjs');
  const ok = /全部通过/.test(text) && !/^✗/m.test(text);
  result.compactionPolicyOk = ok;
  if (!ok) issues.push('压缩策略体检有问题（窗口/阈值不达标）');
  say(`[2] 压缩策略            ${ok ? '✓ 全档通过' : '✗ 有问题，请跑 node scripts/verify-compaction-policy.mjs 看明细'}`);
} catch (e) {
  const text = String(e?.stdout ?? '');
  if (text.trim() !== '') {
    const ok = /全部通过/.test(text) && !/^✗/m.test(text);
    result.compactionPolicyOk = ok;
    if (!ok) issues.push('压缩策略体检有问题（窗口/阈值不达标）');
    say(`[2] 压缩策略            ${ok ? '✓ 全档通过（退出码非 0 但输出无异常）' : `✗ 有问题（exit ${e?.status ?? '?'}），请跑 node scripts/verify-compaction-policy.mjs 看明细`}`);
  } else {
    // 取「有信息量」的那一行：stderr 末尾两行是 stack 尾巴 + Node 版本号（如
    // 「} Node.js v22.22.2」），对排查毫无价值；真正的原因在第一行或带 Error 的那行。
    const lines = String(e?.stderr || e?.message || e).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const hit = lines.find((x) => /Error|Cannot find|ENOENT|EACCES|SyntaxError|ERR_|timeout/i.test(x)) || lines[0] || '未知错误';
    issues.push('压缩策略体检执行失败：' + hit.slice(0, 140));
    say('[2] 压缩策略            ✗ 体检脚本执行失败');
  }
}

// ── 3. 压缩记录：最近 1h = 当前状态，近 24h = 历史趋势 ──────────────────
// 2026-11-04 教训：只看 24h 会把「昨晚一次性的 401 凭证事故」当成当前故障，
// 也会把「最近 1h 100% 失败」稀释成 90%。两个口径必须分开看。
try {
  // 2026-12-15：两个来源合并。DSH 只写 world 层（worlds/default/compactions.jsonl），
// 群里实际跑的这层由桥接在 compaction/end 事件里补记（state/compactions-bridge.jsonl）；
// 只读前者时，18:00:09 那次成功压缩在体检里完全看不到。
  const rows = [];
  for (const file of [
    path.join(HOME, '.dsh', 'worlds', 'default', 'compactions.jsonl'),
    path.join(ROOT, 'state', 'compactions-bridge.jsonl'),
  ]) {
    let lines;
    try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean); } catch { continue; }
    for (const line of lines) {
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      if (j.key === 'selftest') continue; // 台账自检行，不计入统计
      const t = new Date(j.time).getTime();
      if (Number.isFinite(t)) rows.push({ t, j });
    }
  }
  const stat = (h) => {
    const cut = Date.now() - h * 3600_000;
    const r = rows.filter((x) => x.t >= cut);
    const bad = r.filter((x) => x.j.ok === false && !x.j.benignSkip);
    const skipped = r.filter((x) => x.j.benignSkip === true);
    const byCode = {};
    for (const x of bad) {
      const m = /^(\d{3})/.exec(String(x.j.error || ''));
      const code = m ? m[1] : 'other';
      byCode[code] = (byCode[code] || 0) + 1;
    }
    return { hours: h, total: r.length, failed: bad.length, skipped: skipped.length, byCode };
  };
  const h1 = stat(1), h24 = stat(24);
  result.compaction1h = h1;
  result.compaction24h = h24;
  const pct = (s) => s.total ? Math.round(s.failed / s.total * 100) : 0;
  // 只有「最近 1h」才算当前故障；24h 高失败率仅作历史提示，不混为一谈。
  if (h1.total && h1.failed / h1.total > 0.2) {
    issues.push(`当前压缩失败 ${h1.failed}/${h1.total}（${pct(h1)}%，最近1h）`);
  }
  say(`[3] 压缩记录            最近1h ${h1.failed}/${h1.total}（${pct(h1)}%）${h1.failed ? ' ⚠️ 当前故障' : ' ✓'} · 近24h ${h24.failed}/${h24.total}（${pct(h24)}%，含历史）`);
  if (h24.failed) {
    const codes = Object.entries(h24.byCode).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}:${v}`).join(' · ');
    say('      近24h 错误码：' + codes);
    const only401In24h = (h24.byCode['401'] || 0) > 0 && !(h1.byCode['401'] || 0);
    if (only401In24h) say('      ⓘ 401 只出现在历史窗口，最近 1h 已无 → 属一次性事件，不是当前凭证故障');
  }
} catch (e) {
  say('[3] 压缩记录            — 读取失败：' + String(e?.message ?? e).slice(0, 80));
}

// ── 4. 模型降级链：隔离 / 探针 / 会话是否卡付费 ─────────────────────────
try {
  const s = JSON.parse(run('model-chain-status.mjs', ['--json']));
  const policy = s.policy || {};
  const paidTiers = new Set(policy.paidTiers || []);
  const paidProviders = new Set(policy.paidProviders || []);
  const isPaid = (t) => paidTiers.has(t) || paidProviders.has(String(t).split('/')[0]);
  const chain = s.chain || [];
  const groupFree = s.groupFreeChain || chain;
  result.chain.total = chain.length;
  result.chain.groupFree = groupFree.length;

  const now = Date.now();
  const left = (ts) => {
    const v = Number(ts) - now;
    return v > 0 ? `${(v / 3600_000).toFixed(1)}h` : '—';
  };
  // 档位级隔离：只报**未过期**的。旧版把过期条目也列进来（显示「剩—」），
  // 实测 00:11 时「隔离中：modelscope/ZhipuAI/GLM-5.2(剩—)」实际已在 00:05 解除——
  // 读起来像「还在封着但不知道多久」，比不报更糟。过期的单独计数，避免误判为「桶里脏了」。
  const qBuckets = Object.entries(s.quarantine || {});
  const qLive = qBuckets.filter(([, ts]) => Number(ts) > now);
  result.chain.quarantined = qLive.map(([t, ts]) => `${t}(剩${left(ts)})`);
  result.chain.quarantineExpired = qBuckets.length - qLive.length;
  // provider 级隔离（2026-11-12 新增）：这是与档位级隔离**并列的第二个桶**，之前体检完全看不见。
  // 2026-11-11 智谱 1305 那次，最久的一个锁其实写在 providerQuarantine.zhipu（封到 23:47），
  // 档位级桶里是空的——于是「隔离中：无」和「群聊当前档：头档健康」同时出现，人却收不到消息。
  // 只报未过期的：桶里留着历史时间戳是正常的，报出来就是长期红字，人自然免疫。
  const provQBuckets = Object.entries(s.providerQuarantine || {})
    .filter(([, ts]) => Number(ts) > now);
  result.chain.providerQuarantined = provQBuckets.map(([p, ts]) => `${p}(剩${left(ts)})`);
  // 2026-11-11：探针状态是**历史累积**的。退役档（siliconflow/Qwen3-8B、tokenhub/*、
  // modelscope/Qwen2.5-72B、longcat…）的旧记录会一直挂在里面，原样全列等于长期 10 条红线，
  // 人自然就免疫了——真正要紧的那条（在用群聊末档挂了）反而淹没在里面。
  // 所以按「是否仍在某条在用链里」分三类：在用硬故障 / 在用限流（可降级）/ 已退役（忽略）。
  const activeTiers = new Set();
  const addChain = (arr) => {
    for (const t of arr || []) {
      if (!t) continue;
      const k = typeof t === 'string' ? t : `${t.provider}/${t.model}`;
      if (k && !k.includes('undefined')) activeTiers.add(k);
    }
  };
  const D = CFG?.dsh || {};
  addChain(D.modelChain);
  addChain(D.privateChain);
  addChain(D.housekeepingChain);
  for (const v of Object.values(D.modelChainByKey || {})) addChain(v);
  // 视觉代理档（xxx-vision/…）由基档派生、不在链里显式登记，判定时回落到基档
  const isActive = (t) => activeTiers.has(t) || activeTiers.has(String(t).replace(/^([^/]+)-vision\//, '$1/'));

  const hardProbe = [];
  const softProbe = [];
  const staleProbe = [];
  for (const [t, v] of Object.entries(s.probes || {})) {
    const kind = String(v?.kind || v?.status || '');
    if (!kind || kind === 'ok' || kind === 'skip') continue;
    if (!isActive(t)) { staleProbe.push(t); continue; }
    // throttle = 上游限流（1305/429），靠链序降级即可，不算故障；fail / quota 才是真不能用
    (kind === 'throttle' || kind === 'rate' ? softProbe : hardProbe).push(`${t}:${kind}`);
  }
  // 「某档探针 fail」本身不等于故障——链的意义就是逐档降级。真正要回答的是：
  // 群聊**此刻实际落在第几档**。头档能用=正常；退到后备档=降级（提示不报警）；无档可用=故障。
  const gchain = (s.groupFreeChain || chain || []).map((t) => (typeof t === 'string' ? t : `${t.provider}/${t.model}`));
  const badTiers = new Set([...hardProbe, ...softProbe].map((x) => x.slice(0, x.lastIndexOf(':'))));
  const liveIdx = gchain.findIndex((t) => !badTiers.has(t));
  result.chain.liveTier = liveIdx >= 0 ? gchain[liveIdx] : null;
  result.chain.liveIndex = liveIdx;
  if (gchain.length && liveIdx < 0) {
    issues.push(`群聊整链探针全灭（${gchain.join(' / ')}），当前无可用档`);
  }
  result.chain.probeIssues = [...hardProbe, ...softProbe];
  result.chain.probeStale = staleProbe;

  for (const [key, v] of Object.entries(s.cursors || {})) {
    const eff = String(key).startsWith('group:') ? groupFree : chain;
    const idx = Math.min(Number(v?.index) || 0, eff.length - 1);
    const tier = eff[idx] || '(越界)';
    // 只对群聊报警：用户选的是「仅群聊禁付费，私聊保留付费兜底」，
    // 私聊落到付费档是设计允许的正常行为，不能算异常。
    if (String(key).startsWith('group:') && isPaid(tier)) result.chain.paidCursors.push(`${key}→${tier}`);
  }
  if (result.chain.paidCursors.length) issues.push(`群聊落在付费档：${result.chain.paidCursors.join(', ')}`);

  say(`[4] 模型链              ${chain.length} 档（群聊免费段 ${groupFree.length} 档）`);
  say(`      隔离中：${result.chain.quarantined.length ? result.chain.quarantined.join(', ') : '无'}${result.chain.quarantineExpired ? `（另有 ${result.chain.quarantineExpired} 条已到期解除，不列）` : ''}`);
  if (result.chain.providerQuarantined.length) {
    say(`      ⚠️ provider 级隔离：${result.chain.providerQuarantined.join(', ')}（该厂全部档位一并失效，不只是某一档）`);
  } else {
    say('      provider 级隔离：无 ✓');
  }
  // 杂活链头档（压缩摘要首选档）：先算出来，因为下面「其他在用档」要把它排除掉——
  // 它的真实状态由 [6] 的**实时探针**回答，别让一条历史记录在 [4] 里先喊一次 ⚠️。
  const hkHead = D.housekeepingChain?.[0] ? `${D.housekeepingChain[0].provider}/${D.housekeepingChain[0].model}` : '';
  // 群聊以外的在用档（私聊 / 黑话 / 杂活）故障也值得看见，但别混进群聊那行
  const otherBad = [...hardProbe, ...softProbe].filter(
    (x) => !gchain.some((g) => x.startsWith(g + ':')) && !(hkHead && x.startsWith(hkHead + ':')),
  );
  if (otherBad.length) say(`      其他在用档探针：${otherBad.join(', ')} ⚠️`);
  if (gchain.length && liveIdx === 0) {
    say(`      群聊当前档：${gchain[0]} ✓（头档健康）`);
  } else if (liveIdx > 0) {
    say(`      群聊当前档：第 ${liveIdx + 1} 档 ${gchain[liveIdx]}（前 ${liveIdx} 档不可用：${gchain.slice(0, liveIdx).join('、')} → 已自动降级，属正常兜底）`);
  } else if (gchain.length) {
    say('      群聊当前档：无可用档 ⚠️（见下方结论）');
  }
  // 2026-12-20：配置里的档名 vs DSH 实际注册名（catalog）。这类脱节是**静默的**：
  // 桥照样调，DSH 回 model-unavailable，上层当成"模型不会干"吞掉（12-20 那三层根因的第三层）。
  // DSH 一升级就会改名，没有这道对账只能靠她"不回话"才发现。
  try {
    const ac = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'audit-chain-vs-dsh.mjs')], { encoding: 'utf8', timeout: 30000 });
    const tail = String(ac || '').trim().split('\n').filter(Boolean).pop() || '';
    say(`      与 DSH 注册名对账：${tail || '配置里每档都能选上 ✓'}`);
  } catch (e) {
    const msg = `${e?.stdout || ''}${e?.stderr || ''}`.trim().split('\n').filter(Boolean).pop()
      || String(e?.message ?? e).slice(0, 80);
    result.chain.catalogMismatch = msg;
    issues.push(`模型链与 DSH 实际注册名脱节：${msg.slice(0, 160)}（用 node scripts\\audit-models-live.mjs 看可替换的档）`);
    say(`      ❌ 与 DSH 注册名对账：${msg.slice(0, 160)}`);
  }
  if (staleProbe.length) {
    say(`      ⓘ 另有 ${staleProbe.length} 个已退役档的历史探针记录，已忽略（如 ${staleProbe.slice(0, 3).join('、')}）`);  }
  // 杂活链头档是压缩摘要的唯一首选档，它挂了就必然吃兜底——单独提一句，别等 [6] 才看出来。
  // 2026-11-12：这里**只记录、不报警**。历史探针记录与 [6] 实时探针会打架，
  // 由 [6] 之后的统一裁决决定报不报（历史记录不可信，实时才算数）。
  if (hkHead) {
    result.chain.hkHead = hkHead;
    result.chain.hkHeadStoredFail = hardProbe.some((x) => x.startsWith(hkHead + ':'));
  }
  // 请求次数实耗（2026-11-04 新增）：公益站按「请求次数」限天，token 有池兜底、请求数没有。
  // 旧版体检只看 tokens 百分比，于是「token 306% 判 pool 可用、请求数 640/700」完全看不见。
  const seenProv = new Set();
  const quotaLines = [];
  for (const [t, v] of Object.entries(s.probes || {})) {
    const prov = String(t).split('/')[0];
    if (seenProv.has(prov)) continue;
    const lim = Number(v?.reqLimit || 0);
    if (!lim) continue;
    seenProv.add(prov);
    const used = Number(v?.reqUsed || 0);
    const rp = Number(v?.reqRatio || 0);
    quotaLines.push(`${prov} 请求 ${used}/${lim}（${(rp * 100).toFixed(1)}%）${rp >= 0.98 ? ' ⛔已耗尽' : rp >= 0.85 ? ' ⚠️快满' : ''}`);
    // 2026-11-09：有累计池兜底的 provider 不能按「当日不可用」判定。
    // 实测（hfapi 764/700 时）hy3 / qwen3.8-flash / glm-5.3-flash 三档真实调用全部 200，
    // 说明请求数上限只是记账口径、并未硬阻断。旧文案会让人以为「今天废了」而去瞎折腾。
    const poolBacked = new Set().has(prov);
    if (rp >= 0.98 && !poolBacked) {
      issues.push(`${prov} 今日请求数已耗尽（${used}/${lim}），当日不可用`);
    } else if (rp >= 0.98 && poolBacked) {
      quotaLines[quotaLines.length - 1] += '（累计池兜底，实测超额仍可用）';
    }
  }
  if (quotaLines.length) say(`      请求数实耗：${quotaLines.join(' · ')}`);
  say(`      群聊落付费档：${result.chain.paidCursors.length ? result.chain.paidCursors.join(', ') + ' ⚠️' : '无 ✓'}（私聊允许付费兜底）`);

  // 限免档到期倒计时（桥会在到期时自动撤档，这里只做可见性）
  const tiers = policy.limitedFreeTiers || [];
  const exp = String(policy.limitedFreeExpiresAt || '');
  const expMs = new Date(exp).getTime();
  const days = Number.isFinite(expMs) ? Math.round((expMs - now) / 86400_000) : null;
  result.limitedFree = { tiers, expiresAt: exp, daysLeft: days };
  say(`[5] 限免档              ${tiers.length ? `${tiers.join(', ')} · ${days == null ? '到期日未配置' : `剩 ${days} 天（${exp} 自动撤档）`}` : '(无 · 已全部撤档)'}`);
  if (tiers.length) {
    say('      ⚠️ 请确认腾讯云 TokenHub「在线推理」页计费方式只有「免费体验」，不能有「按 Token 计费」');
    if (days != null && days <= 30) issues.push(`限免档 ${days} 天后到期，需确认是否转付费/撤档`);
  }
} catch (e) {
  issues.push('模型链状态读取失败：' + String(e?.message ?? e).slice(0, 90));
  say('[4] 模型链              ✗ 状态读取失败');
}

// ── 6. 压缩摘要通道：是不是又在走付费档 / 窗口够不够 ─────────────────────
// 2026-11-04 教训：「群聊禁付费」只管主对话，压缩摘要仍走 bailian/qwen-flash，
// 既扣钱又在大请求下撞 TPM 限额 → 压缩全失败 → 上下文溢出死循环。
await registerWorkspaceChecks({ CFG, HOME, ROOT, fs, http, issues, loadCordisYaml, path, result, say, yaml });

// ── 7. 视频抽帧 ffmpeg ──────────────────────────────────────────────────
// 2026-11-10 新增。为什么必须放进体检：ffmpeg 是**外部获取的二进制**，不在 npm 依赖树里，
// 杀毒软件隔离、重装机器、手滑清理 .bin 都可能让它消失；而它的失效症状只在
// 「有人发视频」那一刻才暴露——那时人已经在等回复了。放进启动补检就能开机即知。
// 判定方式：真跑一次 `-version` 看有没有 ffmpeg 横幅（不做文件头判断，截断 exe 有 MZ 头也跑不起来）。
try {
  const cfg = CFG || JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const videoWanted = cfg?.socialV2?.tools?.getVideoFrames !== false;
  const pr = await probeFfmpeg();
  result.video = { ...pr, wanted: videoWanted };

  if (pr.ok) {
    const sizeMb = pr.sizeBytes ? (pr.sizeBytes / 1048576).toFixed(1) + 'MB' : '大小未知';
    const from = { vendored: '项目内 .bin', 'ffmpeg-static': 'ffmpeg-static 包', PATH: '系统 PATH' }[pr.source] || pr.source;
    say(`[7] 视频抽帧 ffmpeg      ✓ ${pr.version}（${from} · ${sizeMb} · 探测 ${pr.probeMs}ms）`);
    if (pr.major < FFMPEG_MIN_MAJOR) {
      issues.push(`ffmpeg ${pr.version} 过旧（低于 ${FFMPEG_MIN_MAJOR}.x），H.265/AV1 视频可能抽不出帧`);
    }
    // 静态单文件版应 ~100MB；几百 KB~几 MB 说明是 shared 构建或下载被截断，换机器/清目录后必坏。
    if (pr.source === 'vendored' && pr.sizeBytes && pr.sizeBytes < 5 * 1048576) {
      issues.push(`项目内 ffmpeg 仅 ${sizeMb}，疑似非静态构建或被截断（静态版应约 100MB），建议重新投放`);
    }
    if (!videoWanted) say('      ⓘ socialV2.tools.getVideoFrames 已关闭，抽帧能力当前不会被调用');
  } else {
    const why = pr.reason === 'not-found' || pr.reason === 'missing'
      ? '未找到 ffmpeg（.bin / ffmpeg-static / 系统 PATH 都没有）'
      : `找到了但跑不起来（${pr.path}）`;
    say(`[7] 视频抽帧 ffmpeg      ✗ ${why}`);
    if (videoWanted) {
      issues.push(`视频抽帧不可用：${why}；收到视频会降级成「[视频]」占位`);
    } else {
      say('      ⓘ socialV2.tools.getVideoFrames 已关闭，不影响当前行为');
    }
  }
} catch (e) {
  say('[7] 视频抽帧 ffmpeg      — 探测异常：' + String(e?.message ?? e).slice(0, 80));
}

// ── 8. 模型分配：有没有「谁都没管」的灰档 ────────────────────────────────
// 2026-11-11 老大定完分配规则（杂活→魔搭、群聊→智谱、私聊→hf+百炼）后要求：
// 「有没分配的记得提醒我」。所以这一项不算故障，只做**可见性**：把不在任何链里
// 的已注册模型列出来。它们不扣钱也不干活，但真出事时最容易被问「这个模型怎么没用上」。
try {
  const a = JSON.parse(run('model-allocation-status.mjs', ['--json']));
  const un = (a.unallocated || []).map((x) => x.tier);
  const broken = a.brokenInChain || [];
  result.allocation = { chains: (a.chains || []).length, counts: a.counts, unallocated: un, broken };
  say(`[8] 模型分配            ${(a.chains || []).length} 条在用链 · 已注册 ${a.counts?.registered ?? '?'} 档 · 未分配 ${un.length} 档`);
  if (un.length) say('      未分配（不在任何链里）：' + un.join('、'));
  if (broken.length) {
    const b = broken.map((x) => `[${x.chain}] ${x.tier}（${x.why}）`).join('；');
    issues.push(`链里有配了也跑不起来的档：${b}`);
    say('      ⚠️ 链内不可用配置：' + b);
  }
} catch (e) {
  say('[8] 模型分配            — 读取失败：' + String(e?.message ?? e).slice(0, 80));
}

// ── 9. 用量观测：谁在烧、烧多少、值不值 ──────────────────────────────────
// 2026-11-12 新增。起因：老大截了一行「6 步 / 3.3 万 / 205 万 / 98.4%」问
// 「最近的这一轮他啥也没做，怎么也少了 200 多万」。
// 那行其实对得上账本里 11/04 00:50:36 的私聊 turn317：上下文 34.7 万 × 6 步整包重发。
// 由此暴露一个盲区：体检一直在看「通不通」，从不看「贵不贵」。所以补三项：
//   ① 各厂近 1h / 24h 的真实请求数（公益站按**请求数**限额，token 反而无所谓）；
//   ② 私聊单轮步数分布（步数是成本的**乘数**，不是加法）；
//   ③ 每步上下文水位分位（判断 11/04 那种「涨到 34 万还不压」是否又回来了）。
try {
  const f = path.join(ROOT, 'state', 'token-usage.jsonl');
  const rows = [];
  let unparsable = 0;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    let j;
    try { j = JSON.parse(line); } catch { unparsable++; continue; }
    // 账本里混着多种记录，只有 k==='turn' 的行 b 字段才是模型实耗
    if (j.k !== 'turn' || !Number.isFinite(Number(j.t))) continue;
    rows.push(j);
  }
  const nowMs = Date.now();
  const r1 = rows.filter((r) => r.t >= nowMs - 3600_000);
  const r24 = rows.filter((r) => r.t >= nowMs - 86_400_000);
  const ctxOf = (r) => (Number(r.b?.cacheMiss) || 0) + (Number(r.b?.cacheHit) || 0);
  const byProv = (arr) => {
    const m = new Map();
    for (const r of arr) {
      const p = String(r.provider || '?');
      const g = m.get(p) || { steps: 0, tok: 0 };
      g.steps++; g.tok += ctxOf(r);
      m.set(p, g);
    }
    return [...m.entries()].sort((a, b) => b[1].steps - a[1].steps);
  };
  const p1 = byProv(r1), p24 = byProv(r24);
  const paidProv = new Set(CFG?.dsh?.modelChainPolicy?.paidProviders || []);
  const fmtProv = (list) => (list.length
    ? list.map(([p, g]) => `${p} ${g.steps}${paidProv.has(p) ? '💰' : ''}`).join(' · ')
    : '无');

  // 2026-12-12：先把「视觉档」认出来。
  // 起因：doctor 连着好几天只剩一条告警——某档 45/45 步零命中、每天整包重读 290 万 token。
  // 查下去那几个档全是视觉档（Intern-S2、raccoon-vision、kilo-vision…）。
  // 图片 token 本来就不进上游 prompt cache，零命中是它的正常形态，不是"上游不返缓存"。
  // 拿纯文本的判据去量视觉档，等于每天报一条修不掉的假警报——久了真警报就没人看了。
  const VISION_TIERS = (() => {
    const mp = CFG?.dsh?.modelChainPolicy || {};
    const media = CFG?.socialV2?.media || {};
    const id = media.imageDescribe || {};
    const s = new Set();
    for (const arr of [mp.visionCapable, mp.visionTwinsProven, id.visionCapable, id.visionTwinsProven]) {
      for (const x of (Array.isArray(arr) ? arr : [])) s.add(String(x).toLowerCase());
    }
    for (const arr of [mp.visionChain, media.visionChain]) {
      for (const t of (Array.isArray(arr) ? arr : [])) {
        if (t?.provider && t?.model) s.add(`${t.provider}/${t.model}`.toLowerCase());
      }
    }
    for (const t of [media.visionModel, media.visionModelFallback]) {
      if (t?.provider && t?.model) s.add(`${t.provider}/${t.model}`.toLowerCase());
    }
    return s;
  })();
  const isVisionTier = (prov, model) => {
    const k = `${prov}/${model}`.toLowerCase();
    return VISION_TIERS.has(k) || /vision/i.test(String(prov || ''));
  };
  // 私聊单轮步数：同一 sid+turn 下的 step 行数 = 这一轮调了几次模型。
  // 11/04 的教训是「6 步 × 34.7 万 = 205 万」，跟她回了几百个字毫无关系。
  const turnMap = new Map();
  for (const r of r24) {
    if (!String(r.key || '').startsWith('private:')) continue;
    const kk = `${r.sid}#${r.turn}`;
    // 2026-11-12：多记两个口径。原版只累加 ctx（cacheHit+cacheMiss），于是
    // 「13 步 × 86K 上下文 = 114 万」这种**97% 都是缓存命中**的轮次被当成头号事故，
    // 而真花钱的是未命中（cacheMiss）+ 输出。两个数分开记，报警只认真读。
    const g = turnMap.get(kk) || { turn: r.turn, steps: 0, tok: 0, miss: 0, out: 0, t: 0, provs: {}, zeroSteps: 0 };
    g.steps++; g.tok += ctxOf(r);
    g.miss += Number(r.b?.cacheMiss) || 0;
    g.out += Number(r.b?.output) || 0;
    if (r.t > g.t) g.t = r.t;
    // 2026-11-17：记这一步跑在哪个档、这一步是不是「有输入却零命中」。
    // 归因要用 —— 「上下文反复重算」和「这个档压根不返缓存」是两回事，
    // 前者能靠稳定前缀解决，后者只能换档或修上游字段映射。
    const pk = `${r.provider}/${r.model}`;
    g.provs[pk] = (g.provs[pk] || 0) + 1;
    // 视觉档的零命中不计入「整轮零命中」判断，它的真读量也单记一份——
    // 这样一轮的重读如果主要是图片造成的，就不会被当成"上游不返缓存"去报警。
    const vis = isVisionTier(r.provider, r.model);
    if (vis) {
      g.visSteps = (g.visSteps || 0) + 1;
      g.visMiss = (g.visMiss || 0) + (Number(r.b?.cacheMiss) || 0);
    } else if ((Number(r.b?.cacheMiss) || 0) > 0 && (Number(r.b?.cacheHit) || 0) === 0) {
      g.zeroSteps++;
    }
    turnMap.set(kk, g);
  }
  const pt = [...turnMap.values()];
  const buckets = [0, 0, 0, 0]; // ≤3 / 4~6 / 7~10 / ≥11
  for (const x of pt) buckets[x.steps <= 3 ? 0 : x.steps <= 6 ? 1 : x.steps <= 10 ? 2 : 3]++;
  const avgSteps = pt.length ? pt.reduce((s, x) => s + x.steps, 0) / pt.length : 0;
  const heaviest = pt.slice().sort((a, b) => b.tok - a.tok)[0];

  const ctxs = r24.map(ctxOf).filter((n) => n > 0).sort((a, b) => a - b);
  const qt = (p) => (ctxs.length ? ctxs[Math.min(ctxs.length - 1, Math.floor(p * ctxs.length))] : 0);
  const kk = (n) => (n / 1000).toFixed(0) + 'K';
  const total24 = ctxs.reduce((a, b) => a + b, 0);

  result.usage = {
    steps1h: r1.length,
    steps24h: r24.length,
    tokens24h: total24,
    byProvider1h: Object.fromEntries(p1),
    byProvider24h: Object.fromEntries(p24),
    private: {
      turns: pt.length,
      avgSteps: Number(avgSteps.toFixed(2)),
      buckets: { le3: buckets[0], le6: buckets[1], le10: buckets[2], ge11: buckets[3] },
      heaviest: heaviest || null,
    },
    ctx: { p50: qt(0.5), p90: qt(0.9), max: ctxs[ctxs.length - 1] || 0 },
    unparsable,
  };

  // 2026-11-12：把「真读 / 缓存」在页眉就摊开，避免再有人把上下文总量当成本。
  const totalMiss = r24.reduce((a, r) => a + (Number(r.b?.cacheMiss) || 0), 0);
  const cachePct = total24 ? (1 - totalMiss / total24) * 100 : 0;
  say(`[9] 用量观测            近24h ${r24.length} 步 · 上下文 ${(total24 / 1e4).toFixed(0)} 万（真读 ${(totalMiss / 1e4).toFixed(0)} 万 / 缓存 ${cachePct.toFixed(0)}%）· 近1h ${r1.length} 步`);
  say(`      请求数 近1h ：${fmtProv(p1)}`);
  say(`            近24h：${fmtProv(p24)}${paidProv.size ? '（💰=付费厂）' : ''}`);
  if (pt.length) {
    const pc = (n) => Math.round(n / pt.length * 100) + '%';
    say(`      私聊 近24h ${pt.length} 轮 · 均 ${avgSteps.toFixed(1)} 步/轮 · ≤3步 ${buckets[0]}(${pc(buckets[0])}) / 4~6 ${buckets[1]}(${pc(buckets[1])}) / 7~10 ${buckets[2]}(${pc(buckets[2])}) / ≥11步 ${buckets[3]}(${pc(buckets[3])})`);
    if (heaviest) {
      const cacheHitPct = heaviest.tok ? (1 - heaviest.miss / heaviest.tok) * 100 : 0;
      say(`            最重一轮：${heaviest.steps} 步 · 上下文总量 ${(heaviest.tok / 1e4).toFixed(0)} 万（真读 ${(heaviest.miss / 1e4).toFixed(1)} 万 / 缓存命中 ${cacheHitPct.toFixed(1)}%）· 输出 ${(heaviest.out / 1e3).toFixed(1)}K（${new Date(heaviest.t).toLocaleString('zh-CN')}）`);
    }
    // 报警口径（2026-11-12 改）：只认**未命中缓存**的输入。
    // 原版按「上下文总量 ≥100 万」报警，实测 11-11 那轮 114 万里 113.2 万是缓存命中，
    // 未命中只有 4918 —— 按真读排序它连前三都进不去，却成了唯一被报告的事故。
    // 上下文总量仍在上面一行照实显示，只是不再单凭它就报警。
    const FAT_MISS = 300_000;
    // 判据用「扣掉视觉档之后的真读量」：图片那部分重读不归"上游不返缓存"管。
    const fat = pt.filter((x) => x.miss - (x.visMiss || 0) >= FAT_MISS).sort((a, b) => (b.miss - (b.visMiss || 0)) - (a.miss - (a.visMiss || 0)));
    if (fat.length) {
      const w = fat[0];
      // 2026-11-17：归因分两路。原版一律写「上下文反复重算 × 多步叠加」，但实测
      // 那 17 轮里 14 轮是整轮 0% 命中 —— 那是档位本身不返缓存（码道两档的
      // prompt_tokens_details.cached_tokens 曾被插件翻译器吞掉，11-17 已修），
      // 跟「前缀不稳、上下文被重算」是两种病：一个换档/补字段，一个稳前缀。
      // 混成一句话会让人去优化根本不存在的问题。
      const zeroSteps = fat.reduce((s, x) => s + (x.zeroSteps || 0), 0);
      // 分母也扣掉视觉步：否则视觉档占了半轮，零命中率会被稀释成一个看着不严重的数。
      const allSteps = fat.reduce((s, x) => s + x.steps - (x.visSteps || 0), 0);
      const zeroPct = allSteps ? Math.round((zeroSteps / allSteps) * 100) : 0;
      const provCount = new Map();
      for (const x of fat) {
        for (const [p, n] of Object.entries(x.provs || {})) {
          const [pr, ...rest] = p.split('/');
          if (isVisionTier(pr, rest.join('/'))) continue; // 图片重读不算"上游不返缓存"
          provCount.set(p, (provCount.get(p) || 0) + n);
        }
      }
      const topProv = [...provCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2)
        .map(([p, n]) => `${p}(${n}步)`).join('、');
      const tail = zeroPct >= 60
        ? `；其中 ${zeroPct}% 的步是零命中（主跑 ${topProv}）——这些档每步都整包重读，不是前缀不稳，是上游没返缓存`
        : '；多为上下文反复重算 × 多步叠加';
      const wReal = w.miss - (w.visMiss || 0);
      issues.push(`私聊近24h 有 ${fat.length} 轮真读（未命中缓存、已扣图片）超 ${(FAT_MISS / 1e4).toFixed(0)} 万 token（最重 ${w.steps} 步 · ${(wReal / 1e4).toFixed(0)} 万）${tail}`);
    }
  }
  if (ctxs.length) {
    say(`      每步上下文 p50 ${kk(qt(0.5))} · p90 ${kk(qt(0.9))} · 最大 ${kk(ctxs[ctxs.length - 1])}（多数档压缩触发点 ≈ 96K）`);
    if (qt(0.9) > 200_000) {
      issues.push(`近24h 每步上下文 p90 已达 ${kk(qt(0.9))}，说明压缩触发点没生效，单轮成本会被放大数倍`);
    }
  }
  // 2026-12-12：把"整包重读"从轮级归因提到档级。
  // 轮级只能说「这一轮 65% 的步零命中」，说不到底是哪几档在整包重读。
  // 零命中 = cacheMiss>0 且 cacheHit=0，即这一步的上下文压根没命中缓存、全额重发一次。
  // 一个档持续 ≥90% 的步零命中，说明上游根本不返 prompt cache —— 这和"前缀不稳"是两种病：
  // 后者能靠稳定前缀救，前者改前缀、加缓存标记全都没用，只能换档或降权。
  {
    const zm = new Map();
    const visSkipped = [];
    for (const r of r24) {
      const key = `${r.provider}/${r.model}`;
      // 视觉档不进这张表：图片 token 本来就不进 prompt cache，零命中是正常形态。
      // 记下来单独念一句，免得人以为"那几张图的重读消失了"。
      if (isVisionTier(r.provider, r.model)) {
        const vg = visSkipped.find((x) => x.key === key);
        if (vg) vg.steps++;
        else visSkipped.push({ key, steps: 1 });
        continue;
      }
      const miss = Number(r.b?.cacheMiss) || 0;
      const hit = Number(r.b?.cacheHit) || 0;
      const g = zm.get(key) || { steps: 0, zero: 0, miss: 0 };
      g.steps++;
      g.miss += miss;
      if (miss > 0 && hit === 0) g.zero++;
      zm.set(key, g);
    }
    const chronic = [...zm.entries()]
      .filter(([, g]) => g.steps >= 20 && g.zero / g.steps >= 0.9)
      .sort((a, b) => b[1].miss - a[1].miss);
    if (chronic.length) {
      const txt = chronic.slice(0, 3)
        .map(([k, g]) => `${k}(${g.zero}/${g.steps}步·真读 ${(g.miss / 1e4).toFixed(0)}万)`).join('、');
      say(`      整包重读档：${chronic.length} 个档 ≥90% 的步零命中 —— ${txt}`);
      const topKey = chronic[0][0];
      const topMiss = chronic[0][1].miss;
      // 上面「fat 轮」那条已经点过名、也说清了是上游不返缓存时，这里不再重复喊；
      // 档级清单仍然照常念出来（那一行本身就有用：一眼知道是哪几个档在整包重读）。
      const fatIssue = issues.some((x) => x.includes('真读（未命中缓存）超'));
      if (topMiss >= 1_000_000 && !fatIssue) {
        // 措辞留了余地：账本只记 cacheHit/cacheMiss，分不出「上游根本没这个字段」和
        // 「字段在、但每次都回 0」——探针实测 teleai/xing4.1-preview 就是后者（cached_tokens=0）。
        // 两种病对优化的含义不同（前者没救，后者也许能稳前缀），但都不该说成"前缀不稳"。
        issues.push(`${chronic.length} 个档几乎每步都整包重读（Top ${topKey} 真读 ${(topMiss / 1e4).toFixed(0)} 万）——这是上游不返 prompt cache 或从不命中，不是前缀不稳：改前缀、加缓存标记对它无效，只能在模型链里换档或降权`);
      }
    }
    // 视觉档被剔除后要留个痕，否则「昨天还 45 步零命中，今天怎么没了」会被当成漏统计。
    if (visSkipped.length) {
      const vt = visSkipped.sort((a, b) => b.steps - a.steps).slice(0, 3).map((x) => `${x.key}(${x.steps}步)`).join('、');
      say(`      视觉档重读：已剔除 ${visSkipped.length} 个（图片不进 prompt cache，零命中是正常形态）—— ${vt}`);
    }
  }
  // 2026-12-12：自动揪「没登记价、正在按别人的价算」的档。
  // 同一个坑已经踩过三次（glm-4.5-flash ¥2.64、glm-4-flash/250414 一天 ¥23.80、modelscope
  // 的 Intern-S2 一天约 ¥2.9），共同点都是「新接了免费档，价表里没登记」→ 回落兜底价 →
  // 账本记成真钱 → 闸门去限真正付费的档。手写名单挡不住第四次，所以让 ratesAt 自己说：
  // estimated === true 就代表这个档此刻在用 fallbackModel 的价。
  {
    // 2026-12-12：账本只会说"这个档没登记价"，说不出"它到底该不该收钱"。
    // 但答案其实早就写在 DSH 配置里了 —— 每个 provider 的 displayName 自己标了计费性质
    // （「免费推理API」「新人限免」「积分」「本机网关」「收费」）。所以这里直接读它，
    // 不另手写一份映射表：手写的那张迟早会像 bundle 清单一样漂移，而且没人会想起同步。
    // 实测这条判据立刻见效：gwchat/housekeeping 都是 127.0.0.1:3100（桥自己），
    // 却被当成在花 ¥1/M；modelscope/zhipu/siliconflow/teleai 的显示名里明写"免费"。
    const billingHints = new Map();
    {
      // 自己读一份：patchTxt 在别的作用域里，这里不跨块取，读不到就退化成"未标注"。
      let patchText = '';
      try {
        patchText = fs.readFileSync(path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8');
      } catch { patchText = ''; }
      // 一个 provider 块里 displayName 和 baseURL 谁先谁后不一定，攒完再结算。
      let cur = null;
      let dn = '';
      let bu = '';
      const flush = () => {
        if (!cur) return;
        let kind = null;
        // baseURL 指向本机是最硬的判据：gwchat / housekeeping 都指向 127.0.0.1:3100，
        // 也就是桥自己的网关 —— 这两个档的钱其实记在上游那一档上，本地不该再计一遍。
        if (/127\.0\.0\.1|localhost/i.test(bu) || /本机|本地/.test(dn)) kind = 'local';
        else if (/收费|按量/.test(dn)) kind = 'paid';
        else if (/免费|限免|公益|积分|额度|领券/.test(dn)) kind = 'free';
        if (kind) billingHints.set(cur, { kind, label: dn || bu });
      };
      for (const line of patchText.split(/\r?\n/)) {
        const m = /^\s{2,6}([a-z0-9][a-z0-9_-]*):\s*$/i.exec(line);
        if (m) { flush(); cur = m[1].toLowerCase(); dn = ''; bu = ''; continue; }
        const d = /^\s+displayName:\s*(.+?)\s*$/.exec(line);
        if (d && cur) { dn = d[1]; continue; }
        const b = /^\s+baseURL:\s*(\S+)/.exec(line);
        if (b && cur) { bu = b[1]; continue; }
      }
      flush();
    }
    const KIND_TEXT = { free: '配置里写着免费', local: '本地网关（钱记在上游）', paid: '配置里写着收费' };
    const est = new Map();
    for (const r of r24) {
      const hit = ratesAt(String(r.model || ''), Number(r.t) || nowMs, undefined, r.provider);
      if (!hit.estimated) continue;
      const key = `${r.provider}/${r.model}`;
      const hint = billingHints.get(String(r.provider || '').toLowerCase());
      const g = est.get(key) || { steps: 0, tok: 0, miss: 0, label: hit.label, kind: hint?.kind || 'unknown' };
      g.steps++;
      g.tok += ctxOf(r);
      g.miss += Number(r.b?.cacheMiss) || 0;
      est.set(key, g);
    }
    // 2026-12-12 补：只数"几个档"还不够，得说清这笔钱里有多少是猜的。
    // 不然「今日已花 ¥9.97」看着像个准数，实际可能有一大半是拿 DeepSeek 的价套上去的，
    // 而日预算闸门正是照这个数去限人的。口径与 group-budget/账本完全一致（同一 priceUsage）。
    let costAll = 0;
    let costEst = 0;
    // 再按"该不该算钱"拆一次：钱到底花在 metered 上，还是全花在不知道价的档上。
    // 这是 ADR-0032 三类口径的最小可视化——不改任何判断，只让账面能解释自己。
    const byBill = new Map();
    const BILL_TEXT = { metered: '按量付费', quota: '积分/额度', free: '免费', passthrough: '本地网关', unknown: '价不明' };
    for (const r of r24) {
      const priced = priceUsage(r.b || {}, { model: String(r.model || ''), at: Number(r.t) || nowMs, provider: r.provider });
      const c = priced?.cost?.total || 0;
      costAll += c;
      if (priced?.rates?.estimated) costEst += c;
      const bill = priced?.rates?.billing || 'unknown';
      const g = byBill.get(bill) || { yuan: 0, tok: 0 };
      g.yuan += c;
      g.tok += ctxOf(r);
      byBill.set(bill, g);
    }
    if (byBill.size) {
      const seg = [...byBill.entries()]
        .sort((a, b) => b[1].tok - a[1].tok)
        .map(([k, g]) => `${BILL_TEXT[k] || k} ${(g.tok / 1e4).toFixed(0)}万 token/¥${g.yuan.toFixed(3)}`)
        .join(' · ');
      say(`      钱花在哪：${seg}`);
    }
    // 2026-12-12：gwchat 整链在价表里记 0（它是转发层，钱记在上游真档）。
    // 这个"记 0"成立的前提是「链里没有按量付费档」——前提会变，所以每天自检一次。
    // 不加守卫，"记 0"就会从"如实"悄悄变成"漏报"：漏报比虚报更难发现，因为账面更好看。
    {
      const chains = [
        ['privateChain', CFG?.dsh?.privateChain],
        ['modelChain', CFG?.dsh?.modelChain],
        ['housekeepingChain', CFG?.dsh?.housekeepingChain]
      ];
      const metered = [];
      const unclear = [];
      for (const [name, arr] of chains) {
        if (!Array.isArray(arr)) continue;
        for (const t of arr) {
          const s = typeof t === 'string' ? t : `${t?.provider || ''}/${t?.model || ''}`;
          const p = s.split('/')[0];
          const mo = s.slice(p.length + 1);
          if (!mo) continue;
          const hit = ratesAt(mo, nowMs, undefined, p);
          if (hit.billing === 'metered') metered.push(`${name}:${s}`);
          else if (hit.billing === 'unknown') unclear.push(`${s}(${name})`);
        }
      }
      if (metered.length) {
        issues.push(`网关链里有 ${metered.length} 个按量付费档（${metered.slice(0, 3).join('、')}），而 gwchat 整链在价表里记 0 —— 这部分钱会漏报，要么把它挪出链，要么取消 gwchat 的 0 价`);
        say(`      ✗ 网关链混入计费档：${metered.length} 处（${metered.slice(0, 3).join('、')}）`);
      } else if (unclear.length) {
        const u = [...new Set(unclear)];
        say(`      网关链价不明：${u.slice(0, 3).join('、')}${u.length > 3 ? ` 等 ${u.length} 档` : ''} —— 链里这几档没登记计费性质，gwchat 记 0 的覆盖面有缺口`);
      }
    }
    // 2026-12-12：积分档只看总量没意义——重要的是"哪一档每步吃得最狠"。
    // 积分是按量扣的，每步吃 8 万 token 的档和吃 2 万的档，在同一份配额下能撑的时长差 4 倍。
    // 所以按「每步 token」排，而不是按总量排：总量高可能只是它被用得更多。
    {
      const qm = new Map();
      for (const r of r24) {
        const priced = priceUsage(r.b || {}, { model: String(r.model || ''), at: Number(r.t) || nowMs, provider: r.provider });
        if (priced?.rates?.billing !== 'quota') continue;
        const key = `${r.provider}/${r.model}`;
        const g = qm.get(key) || { steps: 0, tok: 0 };
        g.steps++;
        g.tok += ctxOf(r);
        qm.set(key, g);
      }
      if (qm.size) {
        const rows2 = [...qm.entries()].sort((a, b) => b[1].tok / b[1].steps - a[1].tok / a[1].steps);
        const txt = rows2.slice(0, 3)
          .map(([k, g]) => `${k} ${g.steps}步/${(g.tok / 1e4).toFixed(0)}万（每步 ${(g.tok / g.steps / 1e4).toFixed(1)}万）`)
          .join('、');
        say(`      积分档耗速：${txt}`);
        // 故意不 push issue：每步吃多少多半是"这个场景本来就这么长"，不是故障。
        // 阈值定低了就是每天一条常驻告警，久了没人看——那比不报更糟。
        // 所以只在明细里照实念，要不要降权人自己判断。
      }
    }
    if (costAll > 0) {
      const pct = Math.round((costEst / costAll) * 100);
      say(`      账面近24h ¥${costAll.toFixed(3)} —— 其中 ¥${costEst.toFixed(3)}（${pct}%）是按兜底价估的，不是真花的钱；可确认的实价部分 ¥${(costAll - costEst).toFixed(3)}`);
      // 2026-12-12：过半是估价就必须喊出来。实测近 24h 是 100% —— 也就是 615 步没有一步
      // 是按真实单价计费的，而 group-budget 正是拿这个数去和「群聊日预算 ¥3」比。
      // 这时候闸门限的不是花费，是猜出来的数字：既可能白限了免费档，也可能放过了真花钱的档。
      // 「账本有个数」和「这个数可信」是两件事，估到一半以上就等于没有预算。
      if (pct >= 50) {
        issues.push(`近24h 账面 ¥${costAll.toFixed(3)} 里 ${pct}% 是按兜底价估的 —— 日预算闸门此刻是在按猜的数限流，不是一个可信的花费数；先补价表，再谈预算`);
      }
    }
    if (est.size) {
      const list = [...est.entries()].sort((a, b) => b[1].tok - a[1].tok).slice(0, 3)
        .map(([k, g]) => `${k}(${g.steps}步/${(g.tok / 1e4).toFixed(0)}万)`).join('、');
      say(`      估计价档：${est.size} 个档在按兜底价算 —— ${list}；真实价格需补进 src/model-prices.js`);
      // 按配置里的计费性质分组念一遍：这一步把"要补价表"从人肉查变成自检自带。
      const byKind = new Map();
      for (const [k, g] of est) {
        const arr = byKind.get(g.kind) || [];
        arr.push(`${k.split('/').slice(-2).join('/')}(${g.steps}步)`);
        byKind.set(g.kind, arr);
      }
      const kindLine = ['free', 'local', 'paid', 'unknown']
        .filter((k) => byKind.has(k))
        .map((k) => `${KIND_TEXT[k] || '配置里没标注'} ${byKind.get(k).length} 档：${byKind.get(k).slice(0, 3).join('、')}`)
        .join('｜');
      if (kindLine) say(`      按配置写的计费性质：${kindLine}`);
      // 配置里明写免费/本地的档，账本却在按 ¥1/M 记钱 —— 这不是"价没填"，是"账算错了"。
      const wronglyPriced = [...byKind.entries()].filter(([k]) => k === 'free' || k === 'local').flatMap(([, v]) => v);
      if (wronglyPriced.length) {
        issues.push(`${wronglyPriced.length} 个档在 DSH 配置里写着免费/本地，账本却按兜底价记了钱（${wronglyPriced.slice(0, 3).join('、')}）——这些不是待补价，是应当记 0`);
      }
      // 只报不判红：估计价可能是"还不知道价"而不是"算错了"，但 Top1 量级大到能和日预算比才值得喊。
      // 已经点出"配置写着本地/免费却被记钱"时这条就不再重复喊 —— 同一件事说两遍会稀释重点。
      const worst = [...est.values()].sort((a, b) => b.tok - a.tok)[0];
      if (worst && worst.tok >= 1_000_000 && !wronglyPriced.length) {
        issues.push(`${est.size} 个档没登记价、正按 ${worst.label} 的兜底价计费（最大 ${(worst.tok / 1e4).toFixed(0)} 万 token）——账本会虚高，可能误触日预算闸门；补进 src/model-prices.js 或确认它确实收费`);
      }
    }
  }
} catch (e) {
  say('[9] 用量观测            — 读取失败：' + String(e?.message ?? e).slice(0, 80));
}

// ── 10. DSH 默认模型（小吉的家）──────────────────────────────────────────
// 2026-11-12 新增。这一项原本只在 regression 里，而且判得死。降级后必须有
// 「看得见」的落点，否则降级就变成了静默。家会话不走桥接模型链，链上一切
// 体检都护不到它 —— 默认模型被写成 131K 小窗档时，它只会在家里一报错一报错。
// 口径：provider 不在册 / 模型不存在 = 真故障（进 issues）；
//       窗口不足 / 付费档 = DSH 按界面选择回写，改 patch 无效，只提示不报障。
try {
  let j = null;
  try {
    j = JSON.parse(run('verify-dsh-default-model.mjs', ['--json']));
  } catch (e) {
    try { j = JSON.parse(e.stdout || ''); } catch { /* 连 JSON 都没有就走下面的兜底 */ }
    if (!j) throw e;
  }
  result.defaultModel = { model: j.defaultModel, window: j.contextWindow, minWindow: j.minWindow, problems: j.problems, warnings: j.warnings || [] };
  const okMark = j.problems.length ? '✗' : j.warnings.length ? '⚠️' : '✓';
  say(`[10] 默认模型(家)       ${okMark} ${j.defaultModel} · 窗口 ${j.contextWindow || '—'}（门槛 ${j.minWindow}）${j.warnings.length ? '' : ' · 免费够大'}`);
  for (const p of j.problems) {
    issues.push(`家会话默认模型坏档：${p}`);
    say('      ✗ ' + p);
  }
  for (const w of j.warnings) {
    say('      ⚠️ ' + w);
  }
  if (j.warnings.length && !j.problems.length) {
    say('         （DSH 会按界面选择回写，改 patch 无效；要改就在 DSH 设置里选 ≥200K 的免档模型）');
  }
} catch (e) {
  say('[10] 默认模型(家)       — 读取失败：' + String(e?.message ?? e).slice(0, 80));
}

// ── 结论 ────────────────────────────────────────────────────────────────
result.issues = issues;
if (AS_JSON) {
  console.log(JSON.stringify(result, null, 2));
} else if (BRIEF) {
  // brief 是桥启动时唯一落 state/doctor.log 的文本，所以把 ffmpeg 版本塞进去：
  // 全绿时不带版本就失去「哪天 ffmpeg 被换掉/降级」的痕迹，而这正是要防的场景。
  const v = result.video;
  const stamp = v && v.ok
    ? `（ffmpeg ${v.version} · ${v.source}）`
    : v && !v.ok
      ? '（ffmpeg ✗ 见上）'
      : '';
  // 软项不进 issues（不阻断启动），但**不能写「均正常」**：
  // 2026-11-12 实测，brief 在 131K 默认模型下照样输出「…默认模型 均正常」，
  // 而 state/doctor.log 是事后唯一能回溯的启动快照 —— 写着正常、实际不够，
  // 等于把降级做成了静默。这里把软项摘要塞进括号，措辞与全量输出同源。
  const dm = result.defaultModel;
  const soft = (dm?.warnings || []).length > 0;
  const softMark = soft
    ? `（默认模型 ⚠️ ${dm.model} 窗口 ${dm.window || '—'} < ${dm.minWindow}，DSH 回写项，不阻断）`
    : '';
  // 软项在时把「默认模型」从「均正常」名单里摘掉，用括号里的 ⚠️ 顶替 ——
  // 否则同一句里既说「均正常」又说「窗口不够」，读起来自相矛盾。
  const normalList = soft
    ? 'config / 压缩策略 / 压缩记录 / 模型链 / 限免档 / 摘要通道 / 视频抽帧 / 模型分配 / 用量观测'
    : 'config / 压缩策略 / 压缩记录 / 模型链 / 限免档 / 摘要通道 / 视频抽帧 / 模型分配 / 用量观测 / 默认模型';
  console.log(issues.length
    ? `需关注 ${issues.length} 项：${issues.join('；')}${softMark}${stamp}`
    : `健康：${normalList} 均正常${softMark}${stamp}`);
} else {
  console.log(`══ DSH/桥 一键体检 · ${new Date().toLocaleString('zh-CN')} ══`);
  console.log(out.join('\n'));
  console.log('────────────────────────────────────────────────────────────────────────');
  console.log(issues.length
    ? `⚠️ 结论：需关注 ${issues.length} 项\n   ` + issues.map((x, i) => `${i + 1}. ${x}`).join('\n   ')
    : '✅ 结论：全部健康');
  console.log('（本脚本只读；想自动跑请由桥启动补检，不要建定时任务——电脑没开会漏掉）');
}
process.exit(0); // 体检脚本永远 0，避免被当成启动失败
