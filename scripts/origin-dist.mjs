#!/usr/bin/env node
/**
 * 来源会话（origin）攒数看板（2026-12-14 深夜）
 *
 * 为什么单开一个脚本：scope 隔离的闸门早就建好，但 226 条经验全是 global——
 * 写入侧一条 scope/origin 都没带，闸门等于空转。现在 origin 补上了，要回答两个问题：
 *   ① 今天的写入有没有漏传（漏了就说明又有人新加了写入点没接线）；
 *   ② 攒够没有（够不够看"哪类会话的经验和别处不一样"）。
 * 只读 policy.json，不写盘、不打印群号/QQ 号（origin.ref 本来就是哈希）。
 *
 * 用法：node scripts/origin-dist.mjs [--json] [--state=<dir>]
 * 判据：累计带来源 ≥30 条，且今日新增全部带来源 → ready。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const stateDir = path.resolve(ROOT, arg('state', path.join('state')));
const asJson = process.argv.includes('--json');
const READY_AT = 30;
// origin 从这一刻起才有（2026-12-14 15:40 桥接重启生效）；之前的写入没有 origin 是历史，不算漏传。
const ORIGIN_SINCE = Number(arg('since', Date.parse('2026-12-14T15:40:00+08:00')));

const items = (() => {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'policy.json'), 'utf8'));
    return Array.isArray(p.items) ? p.items : [];
  } catch {
    return null;
  }
})();

if (!items) {
  console.log('读不到 policy.json（路径见 --state），不猜数据。');
  process.exit(2);
}

const dist = { group: 0, user: 0, channel: 0, none: 0 };
for (const it of items) {
  const k = it && it.origin && typeof it.origin.kind === 'string' ? it.origin.kind : '';
  if (k === 'group' || k === 'user' || k === 'channel') dist[k] += 1;
  else dist.none += 1;
}
const tagged = dist.group + dist.user + dist.channel;

// 今日新增按本地 0 点算（createdAt 是"记下这条的时间"）
const dayStart = new Date();
dayStart.setHours(0, 0, 0, 0);
const since = Math.max(dayStart.getTime(), ORIGIN_SINCE);
// 2026-12-23：createdAtUnknown 的旧条目时间戳曾被降级改写（GC 旧版把 createdAt 挪到退回时刻），
// 它们不是今天的写入，不能算漏传——否则一条 12-13 的老草稿会天天报"写入点没接线"。
const today = items.filter((it) => Number(it.createdAt) >= since && it.createdAtUnknown !== true);
const todayRewritten = items.filter((it) => Number(it.createdAt) >= since && it.createdAtUnknown === true).length;
const todayTagged = today.filter((it) => it && it.origin && ['group', 'user', 'channel'].includes(it.origin.kind)).length;
const todayMissing = today.length - todayTagged;

const ready = tagged >= READY_AT && todayMissing === 0;
const verdict = todayMissing > 0
  ? `今日有 ${todayMissing} 条写入漏传 origin → 查新增的 addExperience 调用点`
  : tagged >= READY_AT
    ? `来源分布已够（${tagged} 条 ≥ ${READY_AT}），可以看“哪类会话的经验该单独收紧 scope”`
    : `距 ${READY_AT} 条还差 ${READY_AT - tagged} 条带来源的写入`;

if (asJson) {
  console.log(JSON.stringify({ total: items.length, dist, tagged, since, today: { added: today.length, tagged: todayTagged, missing: todayMissing, rewritten: todayRewritten }, ready, verdict }));
} else {
  console.log(`来源会话 origin：总量 ${items.length}（group ${dist.group} / user ${dist.user} / channel ${dist.channel} / 未标注 ${dist.none}）`);
  console.log(`  今日新增 ${today.length}（带来源 ${todayTagged} / 漏传 ${todayMissing}；${new Date(since).toTimeString().slice(0, 5)} 起算）`);
  if (todayRewritten) console.log(`  （另有 ${todayRewritten} 条旧条目时间戳被降级改写，已标记，不计入漏传）`);
  console.log(`  结论：${verdict}`);
}
process.exit(0);
