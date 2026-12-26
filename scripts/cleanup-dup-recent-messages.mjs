// 一次性：清掉 state/social-v2.json 里修复前遗留的重复条目（2026-11-22）
//
// 背景：20261030-recent-msg-dup 已修（bridge.js 三处补 messageId），但修的是「不再产生」，
// 不回溯存量。库里仍有 16 组配对，形状固定：
//   A = 本地入账  sender:'我'   messageId 缺失  time 为本机 Date.now()（...095）
//   B = 历史回显  sender:'小吉'  messageId 存在  time 为 QQ 秒级服务器时间（...000）
// 且 A.time 恒 > B.time（16/16 实测，本地入账晚于远端回显）。
//
// 保留哪条：保留 B。B 带 messageId，是 catchUpLostHistory 的 existingIds 唯一认得出的那条；
// 删掉 B 会让这条消息在下次补历史时再被写一遍，等于把 bug 复制回来。
//
// 安全闸（任一不满足即整批跳过，不写文件）：
//   1. 必须相邻（i, i+1）——不相邻的不碰，交人工
//   2. A.messageId 必须为空（有 id 说明是修复后的正常条目）
//   3. B.messageId 必须非空
//   4. A/B 正文必须完全相同（plain ?? text，String 归一）
//   5. A.time >= B.time 且差值 < 60s（排除「同名不同人」「同文不同时」）
//
// 用法：
//   node scripts/cleanup-dup-recent-messages.mjs            # 试跑，只报告
//   node scripts/cleanup-dup-recent-messages.mjs --apply    # 落地（先自动备份）
//
// 备份：state/social-v2.json.bak-dupdclean-<ts>
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const FILE = path.join(ROOT, 'state', 'social-v2.json');
const APPLY = process.argv.includes('--apply');

const txt = (m) => String((m && (m.plain ?? m.text)) || '');
const raw = fs.readFileSync(FILE, 'utf8');
const db = JSON.parse(raw);
const conv = db.conversations || {};

const plan = [];       // { key, delIdx, keepIdx, text }
const skipped = [];    // 形状像但不满足安全闸的，报出来人工看

for (const [key, st] of Object.entries(conv)) {
  const rm = Array.isArray(st.recentMessages) ? st.recentMessages : [];
  // 先做一次全量配对扫描（用于报告被闸门挡掉的）
  for (let i = 0; i < rm.length - 1; i++) {
    const a = rm[i], b = rm[i + 1];
    if (!a || !b) continue;
    const ta = txt(a), tb = txt(b);
    if (!ta || ta !== tb) continue;
    const aHasId = a.messageId != null && String(a.messageId) !== '';
    const bHasId = b.messageId != null && String(b.messageId) !== '';
    if (aHasId) continue;                       // 修复后的两条都有 id，正常
    const dt = Number(a.time || 0) - Number(b.time || 0);
    if (!bHasId) { skipped.push([key, i, 'B 也没有 messageId（两侧都缺）']); continue; }
    if (!(dt >= 0 && dt < 60000)) { skipped.push([key, i, `时间差不合（A-B=${dt}ms）`]); continue; }
    plan.push({ key, delIdx: i, keepIdx: i + 1, text: ta });
    i++;                                        // 配对成功，跳过 B
  }
}

console.log(`扫描完成：可安全清理 ${plan.length} 组；形状可疑被挡下 ${skipped.length} 组`);
for (const [key, i, why] of skipped) console.log(`  ⚠ ${key} #${i} — ${why}`);
for (const p of plan) {
  const b = conv[p.key].recentMessages[p.keepIdx];
  console.log(`  ✂ ${p.key} 删#${p.delIdx} 留#${p.keepIdx}(id=${b.messageId}) ${p.text.slice(0, 26)}`);
}

if (!APPLY) {
  console.log('\n试跑模式，未写文件。加 --apply 才落地。');
  process.exit(0);
}
if (!plan.length) {
  console.log('\n没有可清理的东西，不动文件。');
  process.exit(0);
}

// 按 index 倒序删，避免删一条后下标整体前移
const byKey = new Map();
for (const p of plan) {
  if (!byKey.has(p.key)) byKey.set(p.key, []);
  byKey.get(p.key).push(p.delIdx);
}
let removed = 0;
const before = {};
for (const [key, idxs] of byKey) {
  const st = conv[key];
  before[key] = st.recentMessages.length;
  // 复核：真要删的那条确实是空的 messageId（防止上面扫描后状态被并发改写）
  for (const i of idxs) {
    const m = st.recentMessages[i];
    if (!m || (m.messageId != null && String(m.messageId) !== '')) {
      console.error(`✗ 复核失败：${key} #${i} 现在带 messageId 了，整批放弃。`);
      process.exit(1);
    }
  }
  idxs.sort((x, y) => y - x);
  for (const i of idxs) { st.recentMessages.splice(i, 1); removed++; }
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const bak = `${FILE}.bak-dupclean-${stamp}`;
fs.copyFileSync(FILE, bak);
fs.writeFileSync(FILE, JSON.stringify(db, null, 2));

console.log(`\n✓ 已删除 ${removed} 条`);
for (const key of byKey.keys()) {
  console.log(`  ${key}: ${before[key]} → ${conv[key].recentMessages.length} 条`);
}
console.log(`备份：${bak}`);
