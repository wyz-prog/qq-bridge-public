// 信任复核的裁决入口（2026-12-12，补「队列没有裁决入口」那半分）。
//
// 背景：ADR-0013 之后低信任条目的改动会进 trust-review.jsonl 排队等裁决，但没人有
// 办法处理——面板只负责喊。这个脚本就是那只手：
//
//   node scripts/trust-review.mjs                  看排队里的东西（默认）
//   node scripts/trust-review.mjs --approve <id>   认这条来源：抬信任、清 needsReview
//   node scripts/trust-review.mjs --reject <id>    不认：信任压到 quarantine 以下，别再被改
//
// 只动两种情况：来源信任与 needsReview 标记。经验正文、权重、层都不碰——裁决的是
// 「这个来源能不能信」，不是「这条经验写得对不对」。改完都写一条 resolved 行进账本。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExperiences, persist, normalizeSource } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { trustOf, readTrustReviews, trustReviewStats, resolveTrustReview, appendTrustReview } from '../src/experience/experience-trust.js';
import { scanCorroboration } from '../src/experience/experience-corroboration.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.resolve(HERE, '..', 'state');

const argv = process.argv.slice(2);
const flag = (name, d = '') => {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return d;
  const v = argv[i];
  return v.includes('=') ? v.slice(v.indexOf('=') + 1) : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true');
};
const has = (name) => argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));

const stateDir = path.resolve(flag('state', STATE));
const asJson = has('json');
// 注意：Number('') 是 0 而不是 NaN，不显式挡一下会把"没传 --trust"当成"信任归零"。
const trustTo = flag('trust', '') === '' ? NaN : Number(flag('trust', ''));

function pendingReviews() {
  const rows = readTrustReviews(stateDir, { limit: 500 });
  const lastById = new Map();
  for (const r of rows) if (r?.id) lastById.set(r.id, r);
  return rows.filter((r) => r?.action === 'queue' && lastById.get(r.id) === r);
}

function withItems(reviews) {
  const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
  const byId = new Map(items.map((i) => [i.id, i]));
  return reviews.map((r) => {
    const it = byId.get(r.id);
    return {
      ...r,
      found: !!it,
      layer: it?.layer || '',
      trust: it ? trustOf(it) : null,
      scene: it?.scene || '',
      action: it?.action || '',
      kind: it?.source?.kind || '',
      ref: it?.source?.ref || ''
    };
  });
}

function decide(given, resolution) {
  const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
  // 允许用前缀（列表里印的就是前 8 位）；只有唯一命中才认，撞了就让用户补全。
  let it = items.find((i) => i.id === given);
  if (!it && given.length >= 6) {
    const hits = items.filter((i) => String(i.id).startsWith(given));
    if (hits.length > 1) { console.error(`✗ 前缀 ${given} 撞了 ${hits.length} 条，请给全 id`); process.exit(1); }
    it = hits[0];
  }
  const id = it?.id || given;
  if (!it) { console.error(`✗ 库里没有 id=${given}（可能已被 GC 或写错）`); process.exit(1); }
  const before = trustOf(it);
  const target = Number.isFinite(trustTo)
    ? Math.min(0.95, Math.max(0, trustTo))
    : (resolution === 'approve' ? 0.65 : 0.3);
  const src = normalizeSource(it.source || {});
  const next = normalizeSource({ ...src, trust: target });
  it.source = next;
  if (resolution === 'approve') {
    delete it.needsReview;
    // 认了这条来源就等于承认它在库里能站住：observe 往上抬一格，但不替代谢机制升到 strategy。
    if (it.layer === 'observe' && !it.noInject) it.layer = 'candidate';
  } else {
    it.needsReview = true;
  }
  it.trustReviewedAt = Date.now();
  const saved = persist(stateDir, { items, updatedAt: Date.now(), readIds: new Set(items.map((i) => i.id)) }, EXPERIENCE_DEFAULTS, { action: 'trust-review', id, note: resolution });
  if (!saved?.ok) { console.error(`✗ 写盘失败：${saved?.error || 'unknown'}`); process.exit(1); }
  const row = resolveTrustReview(stateDir, { id, resolution, note: `trust ${before.toFixed(2)}→${target.toFixed(2)}` }, { cfg: EXPERIENCE_DEFAULTS });
  if (asJson) console.log(JSON.stringify({ ok: true, id, resolution, before, after: target, row }, null, 2));
  else console.log(`✓ ${resolution === 'approve' ? '已认' : '已否'} id=${id.slice(0, 8)} · 信任 ${before.toFixed(2)}→${target.toFixed(2)}${resolution === 'approve' ? ' · 层已回 candidate' : ' · 标记 needsReview'}`);
}

const approveId = flag('approve', '');
const rejectId = flag('reject', '');

// 多来源交叉验证（2026-12-13，ADR-0044）：同一件事有几个独立来源在说。
// 默认 dry-run，--apply 才写回；只升不降、单次封顶 +0.2、信任封顶 0.85。
if (has('corroborate')) {
  const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
  const scan = scanCorroboration(items);
  const apply = has('apply');
  if (asJson) {
    console.log(JSON.stringify({ ...scan, applied: apply }, null, 2));
  } else {
    console.log(`交叉验证 · ${stateDir}`);
    console.log(`共 ${scan.total} 条 · 可抬升 ${scan.candidates.length} 条（合计 +${scan.boostedTrust.toFixed(2)}）· 单来源高信任 ${scan.risky.length} 条`);
    for (const c of scan.candidates.slice(0, 10)) {
      console.log(`  ↑ ${String(c.id).slice(0, 8)} [${c.layer}] ${c.n} 个来源 · ${c.baseTrust.toFixed(2)}→${c.nextTrust.toFixed(2)} · ${String(c.title || '').slice(0, 40)}`);
    }
    if (scan.candidates.length > 10) console.log(`  …还有 ${scan.candidates.length - 10} 条可抬升`);
    for (const r of scan.risky.slice(0, 8)) {
      console.log(`  ⚠ ${String(r.id).slice(0, 8)} 单来源 trust ${r.trust.toFixed(2)} · ${String(r.title || '').slice(0, 40)}`);
    }
    if (scan.risky.length > 8) console.log(`  …还有 ${scan.risky.length - 8} 条风险`);
    if (!apply) console.log('\ndry-run：加 --apply 才写回（只升不降，封顶 0.85；降信任走 --reject）');
  }
  if (apply && scan.candidates.length) {
    const byId = new Map(items.map((i) => [i.id, i]));
    let changed = 0;
    for (const c of scan.candidates) {
      const it = byId.get(c.id);
      if (!it || c.nextTrust === null) continue;
      const src = normalizeSource(it.source || {});
      it.source = normalizeSource({ ...src, trust: c.nextTrust });
      appendTrustReview(stateDir, { id: c.id, action: 'corroborate', beforeTrust: c.baseTrust, incomingTrust: c.nextTrust, reason: `${c.n} 个独立来源印证` }, { cfg: EXPERIENCE_DEFAULTS });
      changed += 1;
    }
    const saved = persist(stateDir, { items, updatedAt: Date.now(), readIds: new Set(items.map((i) => i.id)) }, EXPERIENCE_DEFAULTS, { action: 'corroborate', changed });
    if (!saved?.ok) { console.error(`✗ 写盘失败：${saved?.error || 'unknown'}`); process.exit(1); }
    if (!asJson) console.log(`✓ 已写回 ${changed} 条（明细进了 trust-review.jsonl）`);
  }
  process.exit(0);
}

if (approveId && approveId !== 'true') decide(approveId, 'approve');
else if (rejectId && rejectId !== 'true') decide(rejectId, 'reject');
else {
  const st = trustReviewStats(stateDir);
  const list = withItems(pendingReviews());
  if (asJson) {
    console.log(JSON.stringify({ state: st, pending: list }, null, 2));
  } else {
    console.log(`信任复核 · ${stateDir}`);
    console.log(`待处理 ${st.pending} 条 · 已降级 ${st.demoted} 条 · 账本 ${st.total} 行${st.days !== null ? ` · 最老 ${st.days} 天` : ''}`);
    if (!list.length) console.log('  （没有待裁决的条目）');
    for (const r of list) {
      const age = Math.round((Date.now() - (Number(r.at) || 0)) / 3600000);
      console.log(`  · ${String(r.id).slice(0, 8)} [${r.found ? r.layer : '库里没了'}] 信任 ${r.trust === null ? '—' : r.trust.toFixed(2)} ← 新证据 ${Number(r.incomingTrust || 0).toFixed(2)} · ${age} 小时前`);
      if (r.found) {
        console.log(`    场景：${String(r.scene).slice(0, 60)}`);
        console.log(`    做法：${String(r.action).slice(0, 70)}`);
      }
      console.log(`    处理：node scripts/trust-review.mjs --approve ${String(r.id).slice(0, 8)} | --reject ${String(r.id).slice(0, 8)}`);
    }
    if (list.length) console.log('\n提示：--approve/--reject 支持 id 前缀（前 8 位即可）。');
  }
}