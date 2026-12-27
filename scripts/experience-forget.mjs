// 主动遗忘（2026-12-12，对标 mem0 的 delete by id / filter 与「删除必须留痕」）。
//
// 我们有 GC（自动淘汰），但没有"人说了算"的删除。社区把这件事当一等公民：
// mem0 支持按 id、按元数据过滤删，且不给过滤条件就拒绝全清；删除要能审计。
// 这个脚本补的就是这条：默认只预览，--yes 才真删，删掉之前先归档（archive.jsonl）。
//
//   node scripts/experience-forget.mjs --id a1b2c3d4           预览（默认不动）
//   node scripts/experience-forget.mjs --id a1b2c3d4 --yes     真删
//   node scripts/experience-forget.mjs --scene "415 报错" --yes 按场景关键词删
//
// 安全边界：没有 --id / --scene 一律拒绝执行（不提供"全清"）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExperiences, persist, archiveItems } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (name, d = '') => {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return d;
  const v = argv[i];
  return v.includes('=') ? v.slice(v.indexOf('=') + 1) : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true');
};
const has = (n) => argv.some((a) => a === `--${n}` || a.startsWith(`--${n}=`));

const stateDir = path.resolve(flag('state', path.resolve(HERE, '..', 'state')));
const idWant = flag('id', '');
const sceneWant = flag('scene', '');
const apply = has('yes');

if (!idWant && !sceneWant) {
  console.error('✗ 必须给 --id 或 --scene（不提供"全清"，那是 GC 的活）');
  process.exit(2);
}

const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
const hit = items.filter((i) => {
  if (idWant && idWant !== 'true') return String(i.id).startsWith(idWant);
  return String(i.scene || '').includes(sceneWant) || String(i.action || '').includes(sceneWant);
});

if (!hit.length) {
  console.log('没有匹配的条目，什么都没做。');
  process.exit(0);
}

console.log(`匹配 ${hit.length} 条：`);
for (const i of hit) {
  console.log(`  · ${String(i.id).slice(0, 8)} [${i.layer}] ${String(i.scene).slice(0, 50)}`);
}

if (!apply) {
  console.log('\n这是预览。确认要删就加 --yes（会先归档再删，删了可在 archive.jsonl 里查到）。');
  process.exit(0);
}

const ids = new Set(hit.map((i) => i.id));
// 双时态（2026-12-12）：删之前给归档快照补上 expiredAt（记录在这一刻停止算数）。
// 条目本体仍会从库里消失（用户要求「遗忘」就是真删），但 archive.jsonl 里留下
// validAt / invalidAt / expiredAt 三个时间点，事后能回答「它当时算不算数」。
const at = Date.now();
for (const it of hit) if (!it.expiredAt) it.expiredAt = at;
const archived = archiveItems(stateDir, hit, { at, reason: 'forget', ecfg: EXPERIENCE_DEFAULTS });
const rest = items.filter((i) => !ids.has(i.id));
// readIds 要给「这次读到的全部 id」（含要删的）：给少了 persist 会把刚删的条目当成
// 「别人在我读完之后新写的」重新并回来——第一版就是这么删不掉的。
const saved = persist(stateDir, { items: rest, updatedAt: Date.now(), readIds: new Set(items.map((i) => i.id)) }, EXPERIENCE_DEFAULTS, {
  action: 'forget', note: `forget ${ids.size}`
});
if (!saved?.ok) {
  console.error(`✗ 写盘失败：${saved?.error || 'unknown'}（归档已写，库里没删）`);
  process.exit(1);
}
const left = loadExperiences(stateDir, EXPERIENCE_DEFAULTS).items.length;
console.log(`✓ 已遗忘 ${ids.size} 条（归档 ${archived?.archived ?? 'ok'}）· 库里剩 ${left} 条`);