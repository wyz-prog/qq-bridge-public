// 记忆质量只读诊断（2026-12-14，ADR-0061 落地）：补社区四层评估栈的 Layer 2 缺口——
// 「陈旧分布 staleness distribution」与「矛盾率 contradiction rate」，此前两项我们一个字都没量过。
//
// 为什么值得单独一个脚本：可观测维原来只量"延迟/条数/token"（Layer 3 效率），
// 记忆质量（Layer 2）完全空白——库里有没有互相打架的结论、有多少条早该退场的旧结论，
// 只能靠人翻。这里两条都算成数，挂进 memory-upkeep 日检，不再靠人回头看。
//
// 只读：不写盘、不改条目、不删任何东西。--json 给面板用，默认给人看。
import fs from 'node:fs';
import path from 'node:path';
import { bigrams, overlapScore } from '../src/experience/experience-core.js';

const args = process.argv.slice(2);
const JSON_OUT = args.includes('--json');
const root = path.resolve(import.meta.dirname, '..');
const stateDir = (() => {
  const p = args.find((a) => a.startsWith('--state='));
  return p ? path.resolve(p.slice(8)) : path.join(root, 'state');
})();
// 陈旧分桶边界（天）就放在注释里，不再留常量：两套分布都用固定 7/30/90，
// 留着未使用的 BUCKETS 只会被 lint 抓（第一版就吃了这个）。
// 草稿层 TTL 是 14 天，长期层没有 TTL，所以 90 天以上只是"该复核"不是"该删"。
// 同题判定：场景相似度达到这个值才算"说的是同一件事"。0.6 是 DIVERSITY 那档（0.85 太严、0.5 太松），
// 用它在 244 条语料上目测过：0.6 能把"QQ 发不出消息"的几种说法并在一起，又不会把"发消息"和"发表情"混。
const SAME_TOPIC = Number(process.env.MEMORY_QUALITY_SAME_TOPIC || 0.6);

function loadItems() {
  const p = path.join(stateDir, 'experience', 'policy.json');
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  return Array.isArray(d.items) ? d.items : [];
}

const items = loadItems();
const now = Date.now();
const day = 86400000;
const touchOf = (it) => Number(it.lastUsedAt) || Number(it.validAt) || Number(it.createdAt) || 0;

// ① 陈旧分布
const buckets = { lt7: 0, d7_30: 0, d30_90: 0, gt90: 0, unknown: 0 };
// 内容年龄另算一套（based on createdAt/validAt）：只按 lastUsedAt 会把"老但天天被用"的条目算成新的，
// 社区说的 staleness 是"内容旧了、可能已经不再成立"，所以两套都要看——触摸分布看活跃度，内容年龄看保鲜度。
const ageBuckets = { lt7: 0, d7_30: 0, d30_90: 0, gt90: 0, unknown: 0 };
const bornOf = (it) => Number(it.validAt) || Number(it.createdAt) || 0;
for (const it of items) {
  const born = bornOf(it);
  if (!born) ageBuckets.unknown++;
  else {
    const d = Math.max(0, (now - born) / day);
    if (d < 7) ageBuckets.lt7++;
    else if (d < 30) ageBuckets.d7_30++;
    else if (d < 90) ageBuckets.d30_90++;
    else ageBuckets.gt90++;
  }
}
const staleHigh = []; // 高价值但很旧：importance 高、又超过 30 天没动
for (const it of items) {
  const t = touchOf(it);
  if (!t) { buckets.unknown++; continue; }
  const days = Math.max(0, (now - t) / day);
  if (days < 7) buckets.lt7++;
  else if (days < 30) buckets.d7_30++;
  else if (days < 90) buckets.d30_90++;
  else buckets.gt90++;
  if (days >= 30 && Number(it.importance) >= 0.8) staleHigh.push({ id: it.id, days: Math.round(days), imp: Number(it.importance) });
}

// ② 矛盾率：同题（场景相似度高）但结论相反（good vs bad）
// 为什么用 outcome 而不是"正文冲突检测"：outcome 是写入时就定下的"这条经验管用/不管用"，
// 同一件事一会儿 good 一会儿 bad，就是最硬的一种矛盾；文本级冲突靠相似度判不出来，
// 强行用 LLM 判每对会烧钱且日检跑不起。
const pairs = [];
const conflicts = [];
const updates = [];
for (let i = 0; i < items.length; i++) {
  for (let j = i + 1; j < items.length; j++) {
    const a = items[i]; const b = items[j];
    if (!a.scene || !b.scene) continue;
    const sim = overlapScore(bigrams(a.scene), bigrams(b.scene));
    if (sim < SAME_TOPIC) continue;
    const ta = touchOf(a); const tb = touchOf(b);
    pairs.push({ a: a.id, b: b.id, sim: Number(sim.toFixed(3)) });
    const oa = String(a.outcome || ''); const ob = String(b.outcome || '');
    // 只有 good ↔ bad 才算"结论相反"：neutral 是"不好不坏"，和 good 并存只说明同一件事有强弱两种记录，
    // 不是互相打架（第一版把 good/neutral 也报成矛盾，实测那 1 对是同日两条、同场景，纯误报）。
    const opposed = (oa === 'good' && ob === 'bad') || (oa === 'bad' && ob === 'good');
    if (opposed) {
      conflicts.push({ a: a.id, b: b.id, sim: Number(sim.toFixed(3)), older: ta < tb ? 'a' : 'b', aOut: oa, bOut: ob, gapDays: Math.round(Math.abs(ta - tb) / day) });
    } else if (Math.abs(ta - tb) >= 7 * day) {
      // 同题、同结论、但相隔一周以上：不是矛盾，是"同一件事被重复记了两遍"（更新/重复候选）
      updates.push({ a: a.id, b: b.id, gapDays: Math.round(Math.abs(ta - tb) / day) });
    }
  }
}

// ③ recency 乘子折损（2026-12-14，ADR-0065）：drill 只能证明"同题三版时新版胜出"，
// 证明不了"地板 0.5 会不会把老但唯一正解的条目压掉"。这里按真实库逐条算 recFactor，
// 看有多少条被压到低档——库里 age 都 <90 天时因子 ≥0.8，地板永不触发，风险就是理论值而不是实测值。
// 公式必须与 src/experience-lib.js 的 recFactor 一致（clamp(1/(1+age/90), 0.5, 1.25)），改一处要同步另一处。
const recFactorOf = (it) => {
  const t = touchOf(it);
  if (!t) return 1;
  const age = Math.max(0, (now - t) / day);
  return Math.min(1.25, Math.max(0.5, 1 / (1 + age / 90)));
};
const recBins = { boosted: 0, untouched: 0, mild: 0, deep: 0, floor: 0 };
for (const it of items) {
  const r = recFactorOf(it);
  if (r > 1.0001) recBins.boosted++;
  else if (r >= 0.95) recBins.untouched++;
  else if (r >= 0.8) recBins.mild++;
  else if (r >= 0.6001) recBins.deep++;
  else recBins.floor++;
}

const out = {
  at: new Date().toISOString(),
  total: items.length,
  recency: recBins,
  staleness: {
    buckets,
    ageBuckets,
    staleHighCount: staleHigh.length,
    staleHighTop: staleHigh.sort((x, y) => y.imp - x.imp || y.days - x.days).slice(0, 5)
  },
  contradiction: {
    sameTopicPairs: pairs.length,
    conflicts: conflicts.length,
    // 分母用"同题对"，不用全量 n²：与不相关的条目谈不上矛盾
    rate: pairs.length ? Number((conflicts.length / pairs.length).toFixed(4)) : null,
    updates: updates.length,
    top: conflicts.sort((x, y) => y.sim - x.sim).slice(0, 5)
  }
};

if (JSON_OUT) {
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
} else {
  const s = out.staleness.buckets;
  const a2 = out.staleness.ageBuckets;
  const c = out.contradiction;
  const lines = [
    `记忆质量 · ${stateDir} · 共 ${out.total} 条`,
    `  触摸分布：<7天 ${s.lt7} · 7~30天 ${s.d7_30} · 30~90天 ${s.d30_90} · >90天 ${s.gt90}${s.unknown ? ` · 无时间 ${s.unknown}` : ''}`,
    `  内容年龄：<7天 ${a2.lt7} · 7~30天 ${a2.d7_30} · 30~90天 ${a2.d30_90} · >90天 ${a2.gt90}${a2.unknown ? ` · 无时间 ${a2.unknown}` : ''}`,
    `  高价值且 ≥30 天未动：${out.staleness.staleHighCount} 条`,
    `  recency 折损：未压 ${out.recency.untouched + out.recency.boosted} · 轻度 ${out.recency.mild} · 深压 ${out.recency.deep} · 触地板 ${out.recency.floor}`,
    `  同题对 ${c.sameTopicPairs} · 结论相反 ${c.conflicts}（矛盾率 ${c.rate === null ? '-' : (c.rate * 100).toFixed(1) + '%'}）· 重复记录 ${c.updates}`,
    '  只读诊断，不写盘。'
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

// 见 ADR-0064：文本级矛盾抽检——0.0% 要分清是真空还是测不到。
