/**
 * pending-topics-audit.mjs — 待续话题表自检 + 自动清理（2026-11-22）
 *
 * ## 为什么需要它
 * 这张表被灌满过一次：80 条顶格，七成是群聊玩笑（「明早揭盖你们自己数」），
 * 真正该回访的事一条都没进来。根因是抽取判据太松（2026-11-22 已修），
 * 但判据修好只挡住**新增**，存量不会自己消失——`pruneTopics` 只按 TTL 与容量淘汰，
 * 不认识"这句话现在不该算待续"。
 *
 * ## 它做什么
 *   ① 体检：用当前判据重放表里每一条（纯正则，零 token），列出该清掉的；
 *   ② 清理：默认 dry-run，`--apply` 才真删（删前留 .bak-<ts>）；
 *   ③ 汇报：会话分布、年龄分布、容量水位，供控制台/日志查看。
 *
 * ## 它不做什么
 * 不抽取、不发消息、不改判据。判据只在 `src/pending-topics.js` 一处。
 *
 * 用法：
 *   node scripts/pending-topics-audit.mjs            # 只体检
 *   node scripts/pending-topics-audit.mjs --apply    # 体检并清理
 *   node scripts/pending-topics-audit.mjs --json     # 机器可读（维护脚本用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { revalidateTopics, topicFilePath, loadTopics, saveTopics, TOPIC_DEFAULTS } from '../src/pending-topics.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const stateDir = path.join(root, 'state');
const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply');
const JSON_OUT = args.has('--json');

const file = topicFilePath(stateDir);
let raw = null;
try {
  raw = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch {
  raw = null;
}

if (!raw) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: true, exists: false, total: 0 }));
  else console.log(`待续话题：${file} 不存在或读不动 —— 视为空表，无需清理。`);
  process.exit(0);
}

const items = Array.isArray(raw.items) ? raw.items : [];
const now = Date.now();
const { kept, dropped } = revalidateTopics(items, { now });

// 会话分布与年龄分布（体检报告用）
const byKey = {};
for (const t of items) {
  const k = String(t.key || 'unknown');
  byKey[k] = (byKey[k] || 0) + 1;
}
const ageDays = (t) => Math.max(0, (now - (Number(t.createdAt) || now)) / 86400000);
const oldest = items.length ? Math.max(...items.map(ageDays)) : 0;
const cap = Number(TOPIC_DEFAULTS.maxItems ?? 80);
const waterline = items.length / cap;

const report = {
  ok: true,
  exists: true,
  total: items.length,
  keep: kept.length,
  drop: dropped.length,
  cap,
  waterline: Math.round(waterline * 100) / 100,
  oldestDays: Math.round(oldest * 10) / 10,
  byKey,
  droppedSamples: dropped.slice(0, 10).map((d) => ({ key: d.key, topic: String(d.topic).slice(0, 40), reason: d.dropReason })),
  applied: false,
  backup: null
};

if (APPLY && dropped.length) {
  const backup = `${file}.bak-${Date.now()}-audit`;
  try {
    fs.copyFileSync(file, backup);
    report.backup = backup;
    saveTopics(stateDir, kept);
    report.applied = true;
  } catch (error) {
    report.ok = false;
    report.error = error?.message ?? String(error);
  }
}

if (JSON_OUT) {
  console.log(JSON.stringify(report));
  process.exit(report.ok ? 0 : 1);
}

console.log('=== 待续话题表自检 ===');
console.log(`条目：${report.total} / 上限 ${report.cap}（水位 ${Math.round(waterline * 100)}%），最老 ${report.oldestDays} 天`);
console.log(`会话分布：${Object.entries(byKey).map(([k, v]) => `${k}=${v}`).join('  ') || '（空）'}`);
console.log(`判据重放：保留 ${report.keep}，应清 ${report.drop}`);
if (dropped.length) {
  console.log('  应清样例（最多 10 条）：');
  for (const d of report.droppedSamples) console.log(`    - ${d.key} | ${d.topic} （${d.reason}）`);
}
if (APPLY) {
  if (report.applied) console.log(`\n已清理：删 ${report.drop} 条，备份 ${path.basename(backup)}`);
  else console.log('\n无需清理。');
} else if (dropped.length) {
  console.log('\n（dry-run：加 --apply 才真删，删前自动留 .bak）');
}
console.log('提醒：这张表只做「主动开口的话题源」，条数掉到 0 是正常状态，不是故障——');
console.log('      宁可无话可说，也不要拿玩笑去起话头。');
