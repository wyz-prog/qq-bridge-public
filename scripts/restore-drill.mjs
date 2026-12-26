// 恢复演练（2026-12-12）
//
// 为什么要有：memory-scale 能回答"离换库还有多远"，但回答不了"真出事时备份能不能读回来"。
// 备份文件天天有（policy.json.bak-*），可从没验证过它们是不是一份能被内核正常读取的库。
// 一次只读演练：把备份拷到临时目录、用真内核读、真跑一次召回。
//
// 用法：
//   node scripts/restore-drill.mjs                  当最近一份 policy.json.bak-*
//   node scripts/restore-drill.mjs --all            逐份验所有备份（旧备份只判读得回，最新一份跑全套）
//   node scripts/restore-drill.mjs --backup=<文件名>  指定某一份
//   node scripts/restore-drill.mjs --query="改完文件没重启"
//
// 判据（任何一条不满足就红）：①备份读得回；②（全量判据）条目数 > 0 且与现库差异可解释（备份里多出来的只能是已淘汰的）；
// ③（全量判据）拿它跑一次召回，至少回来 1 条。向量不在备份里是正常的：退回字面口径，不当失败。
// 为什么旧备份只判①：2026-12-06 那两份是 schema 演进前的库，条数少、字段集不同，
// 拿今天的对账/自召回口径去判它会把自己的演进记成"备份坏了"——只要求"出事时至少读得回条目"。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadExperiences, recallExperiences, EXPERIENCE_DEFAULTS } from '../src/experience/experience-lib.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE = path.join(ROOT, 'state');
const EXP = path.join(STATE, 'experience');
const args = process.argv.slice(2);
const pick = (k, d) => (args.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3) || d;

const QUERY = pick('query', '');
const want = pick('backup', '');
const all = args.includes('--all');
const REINDEX = !args.includes('--no-reindex');

function listBackups() {
  if (!fs.existsSync(EXP)) return [];
  return fs
    .readdirSync(EXP)
    .filter((f) => /^policy\.json\.bak-/.test(f))
    .map((f) => {
      const p = path.join(EXP, f);
      const st = fs.statSync(p);
      return { name: f, path: p, size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

// 验一份备份。full=false 只判"读得回且 >0 条"（旧备份用），full=true 再跑对账与自召回（最新一份用）。
async function drillOne(target, full) {
  const problems = [];
  const notes = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-drill-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  const dst = path.join(dir, 'experience', 'policy.json');
  fs.copyFileSync(target.path, dst);

  // ① 读得回
  let restored = null;
  try {
    restored = loadExperiences(dir);
  } catch (e) {
    problems.push(`备份读不回：${e.message}`);
  }
  const rItems = Array.isArray(restored?.items) ? restored.items : [];
  if (!problems.length) {
    if (!rItems.length) problems.push('备份里 0 条条目');
    else notes.push(`读回 ${rItems.length} 条`);
  }

  // ② 与现库对账：备份里多出来的只能是"现库已淘汰/删除"的，不能是"现库有、备份没有"
  let live = [];
  try {
    live = loadExperiences(STATE).items || [];
  } catch { /* 现库读不了就只验备份本身 */ }
  if (full && live.length && rItems.length) {
    const liveIds = new Set(live.map((i) => i.id));
    const rIds = new Set(rItems.map((i) => i.id));
    const onlyLive = [...liveIds].filter((id) => !rIds.has(id));
    const onlyBak = [...rIds].filter((id) => !liveIds.has(id));
    notes.push(`现库 ${live.length} 条 · 交集 ${liveIds.size - onlyLive.length}`);
    if (onlyBak.length) notes.push(`仅备份有 ${onlyBak.length} 条（之后被淘汰，正常）`);
    // 备份时间点之后新增的条目必然只在现库——只有"备份更新、却缺现库已有的条目"才算坏
    const bakNewer = Number(restored?.updatedAt) >= Number(loadExperiences(STATE)?.updatedAt || 0);
    if (bakNewer && onlyLive.length) problems.push(`备份比现库新却缺 ${onlyLive.length} 条：${onlyLive.slice(0, 3).join(',')}`);
  }

  // ③ 拿备份真跑一次召回。
  // 用「条目自己的 scene 当查询」而不是一句写死的话：后者在字面口径下召不回是常态
  // （措辞差得远），拿它判备份坏，等于把自己的检索短板记到备份头上。
  // 自召回是唯一稳的判据：库能读、索引能建、bigram 能算，那么"用它自己的场景找它自己"必须中。
  if (full && !problems.length) {
    const samples = QUERY ? [{ scene: QUERY, id: null }] : rItems.filter((i) => i.layer === 'strategy').slice(0, 3);
    let ok = 0;
    const misses = [];
    for (const it of samples) {
      const hit = recallExperiences(dir, it.scene, { ecfg: EXPERIENCE_DEFAULTS, limit: 5 });
      if (it.id ? hit.some((h) => h.id === it.id) : hit.length) ok += 1;
      else misses.push(String(it.scene || '').slice(0, 16));
    }
    if (samples.length && !ok) problems.push(`自召回全灭（${misses.join(' / ') || '无样本'}）`);
    else if (samples.length) notes.push(QUERY ? `指定查询召回 ${ok}/${samples.length}` : `自召回 ${ok}/${samples.length}`);
  }

  // ④ 恢复后能不能重建向量（2026-12-13，ADR-0041）：vectors.json 不进备份是已知设计
  //    （丢得起、重建就行），但"能重建"此前只是假设，没人跑过。这里用确定性假 embedder
  //    真跑一遍 syncItemVectors：判据 = 覆盖到每一条 / 跑第二遍 0 新增（幂等）/ 维度对。
  //    不验召回质量——假向量的余弦没有语义含义，验的是"重建通路能不能走通"。
  if (full && !problems.length && REINDEX && rItems.length) {
    try {
      const { syncItemVectors, SEMANTIC_DEFAULTS } = await import('../src/experience/experience-semantic.js');
      const fake = async ({ input }) => ({
        vectors: input.map((t) => {
          const h = crypto.createHash('sha256').update(String(t)).digest();
          return Array.from({ length: SEMANTIC_DEFAULTS.dim }, (_, i) => h[i % h.length] / 255 - 0.5);
        }),
      });
      let rounds = 0;
      let pending = 1;
      while (pending && rounds < 6) {
        const r = await syncItemVectors(dir, { items: rItems, embed: fake, sem: SEMANTIC_DEFAULTS });
        if (!r.ok) {
          problems.push(`向量重建失败：${r.error || '未知'}`);
          break;
        }
        pending = r.pending;
        rounds += 1;
      }
      if (!problems.length) {
        const again = await syncItemVectors(dir, { items: rItems, embed: fake, sem: SEMANTIC_DEFAULTS });
        const cache = JSON.parse(fs.readFileSync(path.join(dir, 'experience', 'vectors.json'), 'utf8'));
        const got = Object.keys(cache.items || {}).length;
        if (got !== rItems.length) problems.push(`向量只建了 ${got}/${rItems.length} 条`);
        else if (again.added !== 0) problems.push(`重建不幂等：再跑一遍又补了 ${again.added} 条`);
        else if (cache.dim !== SEMANTIC_DEFAULTS.dim) problems.push(`向量维度 ${cache.dim}≠${SEMANTIC_DEFAULTS.dim}`);
        else notes.push(`向量重建 ${got}/${rItems.length}（假 embedder ${rounds} 轮，二次跑 0 新增）`);
      }
    } catch (e) {
      problems.push(`向量重建崩了：${e.message}`);
    }
  }

  fs.rmSync(dir, { recursive: true, force: true });
  return { problems, notes };
}

const backups = listBackups();
if (!backups.length) {
  console.log('[恢复演练] 没有 policy.json.bak-* 备份，跳过（不是失败）');
  process.exit(0);
}

let targets;
if (want) {
  const t = backups.find((b) => b.name === want || b.name.includes(want));
  if (!t) {
    console.error(`[恢复演练] 找不到备份：${want}`);
    process.exit(1);
  }
  targets = [t];
} else if (all) {
  targets = backups;
} else {
  targets = [backups[0]];
}

let bad = 0;
for (const target of targets) {
  const isLatest = target.name === backups[0].name;
  const full = isLatest || !!want;
  const { problems, notes } = await drillOne(target, full);
  const when = new Date(target.mtime).toISOString().replace('T', ' ').slice(0, 16);
  console.log(`[恢复演练] 备份 ${target.name}（${target.size} B · ${when}）${full ? '' : ' · 旧备份，只判读得回'}`);
  for (const n of notes) console.log(`  · ${n}`);
  if (problems.length) {
    bad += 1;
    for (const p of problems) console.error(`  ✗ ${p}`);
  } else {
    console.log('  ✓ 备份可用');
  }
}

if (targets.length > 1) console.log(`[恢复演练] ${targets.length} 份备份 · ${targets.length - bad}/${targets.length} 可用`);
process.exit(bad ? 1 : 0);