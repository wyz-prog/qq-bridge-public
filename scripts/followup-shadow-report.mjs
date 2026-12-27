/**
 * followup-shadow-report.mjs — 「对话后回访」离线审计（2026-11-20 建，2026-11-22 两次修口径）
 *
 * 回答四个问题：
 *   ① 哪些会话此刻"该回去补一句"（有够格待续话题 + 安静够久 + 非深夜）；
 *   ② 这些会话"能不能"开口（她没在睡、没被静音、没连续没人接、刚主动过不马上来）；
 *   ③ 影子日志里这些天到底攒出了什么（state/followup-shadow.jsonl）；
 *   ④ 明确声明：本脚本只读、不接主链路、不设唤醒、不发消息。
 *
 * ## 2026-11-22 第一次修：key 对不上（静默输出 0）
 * 旧版 `topicsForKey(list, key)` 用全等匹配会话 key，但 `social-v2.json` 与
 * `pending-topics.json` 属于两套命名，全等匹配经常一条都对不上，于是输出
 * "0 个会话该回访"——那种"看起来一切正常"的输出是最坏的一种。
 * 现在两边都归一化成 `group:<id>` / `private:<id>` 再比，匹配不上的 key 显式列出。
 *
 * ## 2026-11-22 第二次修：判据和线上不是一套（更隐蔽的那种错）
 * 上面修完仍只调 `followupCandidate`（"该不该"），漏了线上 `buildFollowupPlan` 叠的
 * 三道"能不能"（她是不是在睡/静音、连续几次没人接、刚主动开过口没）。审计与线上
 * 口径不一致，那审计就是自欺——它给的数字永远比线上乐观。
 * 现在统一走 `buildFollowupPlan`，并显式区分 `该回` 与 `可回` 两列。
 *
 * ## 2026-11-22 第三次修：静音字段的过期值（`until: 0` 被读成"正在静音"）
 * `social-v2.json` 里 mute 对象会留着历史痕迹：`{until: 0, scope: '', groupName: '…'}`。
 * 线上的判定是 `mute && until > now`（见 bridge.js 会话快照那处），
 * `until: 0` 等于**没静音**；而 `buildFollowupPlan` 的 `canSheSpeak` 收到的是裸 `mute` 对象，
 * 只判了真假没判过期——真接 live 的话，一个从没静音过的会话会被永久判成"会话被静音"，
 * 而且日志会写"被静音"，排查时会往完全反的方向找。
 * 修法：`buildFollowupPlan` 内部按 `until > now` 判（与线上同义），审计脚本也照此传。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFollowupPlan, FOLLOWUP_DEFAULTS } from '../src/followup-lib.js';
import { extractTopicCandidates } from '../src/pending-topics.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const readJson = (rel) => {
  try { return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')); } catch { return null; }
};
const argCfg = (() => {
  // 允许 --config <file> 传一份临时 social.followup 来试参数，不改线上配置
  const i = process.argv.indexOf('--config');
  if (i < 0) return {};
  const f = process.argv[i + 1];
  const raw = f ? readJson(f) : null;
  return raw && typeof raw === 'object' ? raw : {};
})();

/**
 * 归一化会话 key。
 *
 * social-v2.json 里出现过 `group:<group-id>`、`<group-id>`（裸号）、
 * `private:<qq-id>`、`<qq-id>` 几种写法。不归一化就永远对不上。
 */
function normKey(k) {
  const s = String(k ?? '').trim();
  if (!s) return '';
  const m = /^(group|private|friend)[:_-]?(\d+)$/i.exec(s);
  if (m) return `${m[1].toLowerCase()}:${m[2]}`;
  if (/^\d+$/.test(s)) return `unknown:${s}`; // 裸号：分不清群聊私聊，单独标出来
  return s.toLowerCase();
}

const topics = readJson('state/pending-topics.json');
const social = readJson('state/social-v2.json');
if (!topics || !social?.conversations) {
  console.log('回访审计：缺 pending-topics.json 或 social-v2.json');
  process.exit(0);
}

const items = Array.isArray(topics.items) ? topics.items : [];
const byKey = new Map();
for (const t of items) {
  if (!t?.topic) continue;
  const k = normKey(t.key) || 'unknown';
  if (!byKey.has(k)) byKey.set(k, []);
  byKey.get(k).push(t);
}

const convByKey = new Map();
for (const [k, v] of Object.entries(social.conversations)) convByKey.set(normKey(k), { rawKey: k, conv: v });

const now = Date.now();
const fmt = (ms) => (ms ? new Date(ms).toLocaleString('zh-CN') : '—');
const conf = { ...FOLLOWUP_DEFAULTS, ...(readJson('config.json')?.social?.followup ?? {}), ...argCfg };

console.log('=== 对话后回访审计（只读）===\n');
console.log(`判定口径：mode=${conf.mode} 安静窗 ${Math.round(conf.minQuietMs / 60000)}~${Math.round(conf.maxQuietMs / 60000)} 分`
  + ` 热度线 ${conf.minUrgency} 未接停线 ${conf.maxUnanswered}`);
console.log(`待续话题：${items.length} 条，分布在 ${byKey.size} 个会话`);
console.log(`已知会话：${convByKey.size} 个（social-v2.json）`);
if (!items.length) console.log('  ⚠ 待续话题表是空的——此刻不会有任何会话该回访，这是"没数据"不是"没问题"。');
console.log('');

// ── ① 话题质量体检：用当前判据重放，看表里有多少是垃圾 ─────────────────────
let replayedOk = 0;
const junk = [];
for (const t of items) {
  const isGroup = String(t.key).startsWith('group:');
  const again = extractTopicCandidates(String(t.topic), { key: t.key, group: isGroup, sender: t.sender });
  if (again.length) replayedOk++;
  else junk.push(t);
}
if (items.length) {
  console.log(`[质量体检] 用当前抽取判据重放：${replayedOk} 条仍成立，${junk.length} 条已不该在表里`);
  if (junk.length) {
    console.log('  例（最多 5 条）：');
    for (const t of junk.slice(0, 5)) console.log(`    - ${t.key} | ${String(t.topic).slice(0, 40)}`);
  }
}

// ── ② 逐会话跑线上同一条判定链 ──────────────────────────────────────────────
// 会话集合取两边的并集：只有话题没会话 = 对不上（要报），只有会话没话题 = 正常（沉默）。
const allKeys = new Set([...convByKey.keys(), ...byKey.keys()]);
const rows = [];
const orphanKeys = [];
for (const k of allKeys) {
  const ts = byKey.get(k) ?? [];
  const hit = convByKey.get(k);
  if (!hit) { orphanKeys.push(k); continue; }
  const conv = hit.conv || {};
  const lastAt = Math.max(
    Number(conv.lastIncomingAt) || 0,
    Number(conv.lastAiReplyAt) || 0,
    Number(conv.lastActionAt) || 0
  );
  const muteRaw = conv.mute && Number(conv.mute.until) > now ? conv.mute : null;
  const plan = buildFollowupPlan({
    now,
    lastInteractionAt: lastAt,
    pendingTopics: ts,
    state: {
      wakeConfig: conv.wakeConfig,
      mute: muteRaw,
      lastProactiveAt: conv.lastProactiveAt,
      proactiveUnanswered: conv.proactiveUnanswered
    },
    config: conf
  });
  rows.push({
    key: k, plan, lastAt,
    lastProactiveAt: Number(conv.lastProactiveAt) || 0,
    unanswered: Number(conv.proactiveUnanswered) || 0,
    nTopics: ts.length
  });
}

const dueCount = rows.filter((r) => r.plan.shouldFollowUp).length;
const viableCount = rows.filter((r) => r.plan.viable).length;
const sorted = rows.sort(
  (a, b) => Number(b.plan.viable) - Number(a.plan.viable)
    || Number(b.plan.shouldFollowUp) - Number(a.plan.shouldFollowUp)
    || (b.plan.urgency - a.plan.urgency)
);
console.log(`\n[回访判定]  该回 ${dueCount} 个 ／ 此刻真能开口 ${viableCount} 个`);
for (const r of sorted) {
  const flag = r.plan.viable ? '★ 可开口' : r.plan.shouldFollowUp ? `▲ 该回但不行（${r.plan.reason}）` : `(${r.plan.reason})`;
  const ever = r.lastProactiveAt ? `上次主动 ${fmt(r.lastProactiveAt)}` : '从没主动过';
  const un = r.unanswered ? ` 未接${r.unanswered}` : '';
  console.log(
    `  ${r.key.padEnd(20)} 话题${String(r.nTopics).padStart(3)} 紧急${String(r.plan.urgency).padStart(4)}`
    + ` 安静${String(Math.round(r.plan.quietMs / 60000)).padStart(6)}分  ${flag}  ${ever}${un}`
  );
}

if (orphanKeys.length) {
  console.log(`\n[对不上的 key] ${orphanKeys.length} 个：${orphanKeys.join(', ')}`);
  console.log('  这不是"没有回访需求"，而是两套 key 命名不一致——旧版正是在这里静默输出 0。');
}

// ── ③ 影子日志：这些天到底攒出了什么 ────────────────────────────────────────
const shadowFile = path.join(root, 'state/followup-shadow.jsonl');
let shadowLines = [];
try {
  shadowLines = fs.readFileSync(shadowFile, 'utf8').split('\n').filter((l) => l.trim());
} catch { /* 还没写过 */ }
console.log(`\n[影子日志] state/followup-shadow.jsonl ${shadowLines.length} 条`);
if (shadowLines.length) {
  const recs = [];
  for (const l of shadowLines.slice(-500)) {
    try { recs.push(JSON.parse(l)); } catch { /* 半行 = 进程被杀时写断，跳过 */ }
  }
  const byMode = {};
  const byKeyS = {};
  const reasons = {};
  let viable = 0;
  for (const r of recs) {
    byMode[r.mode ?? '?'] = (byMode[r.mode ?? '?'] ?? 0) + 1;
    byKeyS[r.key ?? '?'] = (byKeyS[r.key ?? '?'] ?? 0) + 1;
    const rs = String(r.reason ?? '').replace(/[\d.]+/g, 'N').slice(0, 28);
    reasons[rs] = (reasons[rs] ?? 0) + 1;
    if (r.viable) viable++;
  }
  console.log(`  按模式：${Object.entries(byMode).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  console.log(`  按会话：${Object.entries(byKeyS).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  console.log(`  其中"真能开口"${viable} 条（其余是判定跑了但不该/不能，落在这里就是账）`);
  const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 6);
  console.log('  最常见原因：');
  for (const [r, c] of top) console.log(`    ${String(c).padStart(4)}  ${r}`);
  const last = recs[recs.length - 1];
  console.log(`  最后一条：${last?.t ?? '—'} ${last?.key ?? ''} mode=${last?.mode ?? ''} ${last?.reason ?? ''}`);
} else {
  console.log('  还没有任何记录。若桥上跑的是旧进程（没接回访链路），这里会一直是空的——');
  console.log('  那就说明"影子在跑"这件事本身没发生，别把空文件读成"她从来没想过回访"。');
}

// ── ④ 结论 ──────────────────────────────────────────────────────────────────
console.log(`\n结论：${dueCount} 个会话"该回访"，其中 ${viableCount} 个此刻"真能开口"。`);
if (junk.length) {
  console.log(`注意：表里 ${junk.length} 条用当前判据重放已不成立，回访判定之前应先清理，否则回访的就是玩笑。`);
}
if (conf.mode !== 'live') {
  console.log(`当前 ${conf.mode} 模式：判定只落盘开口，不发消息。要不要切 live，看 followup-shadow.jsonl 攒够数据再定。`);
}
console.log('本脚本纯只读，未接主链路、未设唤醒、未发任何消息。');
