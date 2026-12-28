// 动态更新稳健性 drill（2026-12-14，ADR-0063）：同一件事写了三版，召回给哪一版？
// 这是 ADR-0061 里写入维 4.0 的判据缺口——社区 RQ3「dynamic update robustness」，此前从未测过。
//
// 做法：沙盒里造 v1(30 天前, imp .80) / v2(7 天前, .78) / v3(1 小时前, .75) 三条同题经验，
// 模拟"写入没合并、不同 outcome 并存"的最坏情况（真实库里 `outcome` 不同确实不合并）。
// 判据：top1 必须是 v3。
//
// 用法：node scripts/memory-update-drill.mjs [--json]
// 退出码：0 = 通过（关乘子时就对，或开乘子后修好）；1 = 都不对（旧版仍排第一）
import fs from 'node:fs';
import path from 'node:path';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { recallExperiences } from '../src/experience/experience-lib.js';

const args = process.argv.slice(2);
const JSON_OUT = args.includes('--json');
const root = path.resolve(import.meta.dirname, '..');
const sandbox = path.join(root, 'tmp', 'upd-drill');
fs.rmSync(sandbox, { recursive: true, force: true });
fs.mkdirSync(path.join(sandbox, 'experience'), { recursive: true });

const day = 86400000;
const now = Date.now();
const SCENE = '记忆库体检报 slow-recall 告警时怎么处理';
const mk = (id, ver, ageDays, imp, hit) => ({
  id,
  scene: SCENE,
  action: `按第 ${ver} 版做法处理：${['先重启桥接', '先调高 queryTimeoutMs', '先看 recall.jsonl 的 degrade 分桶'][ver - 1]}`,
  outcome: 'good',
  evidence: `第${ver}版验证记录`,
  tags: ['记忆', '排障'],
  weight: 0.8,
  hitCount: hit,
  createdAt: now - ageDays * day,
  lastUsedAt: now - ageDays * day,
  importance: imp,
  layer: 'strategy',
  conf: 0.9,
  source: { kind: 'manual', ref: 'drill', trust: 0.9 },
  validAt: null,
  invalidAt: null,
  expiredAt: null
});

const items = [
  mk('drill-v1', 1, 30, 0.80, 12),
  mk('drill-v2', 2, 7, 0.78, 6),
  mk('drill-v3', 3, 1 / 24, 0.75, 1),
  // 一条不相关的干扰，确保不是"只有它自己所以必中"
  { ...mk('drill-noise', 1, 5, 0.6, 2), scene: '同事问我要不要一起去吃饭', action: '看心情决定，不勉强' }
];
fs.writeFileSync(path.join(sandbox, 'experience', 'policy.json'), JSON.stringify({ version: 1, items }, null, 0), 'utf8');

const q = '记忆库体检报 slow-recall 告警该怎么处理';
const run = (recency) => {
  process.env.EXPERIENCE_RECENCY = recency ? '1' : '0';
  return recallExperiences(sandbox, q, { ecfg: EXPERIENCE_DEFAULTS, limit: 5 })
    .map((h) => ({ id: h.id, score: Number((h._score ?? h.score ?? 0).toFixed(3)) }));
};

const off = run(false);
const on = run(true);
delete process.env.EXPERIENCE_RECENCY; // 默认档：不设 env，跑一次确认线上默认真的选了新版
const dflt = (() => {
  return recallExperiences(sandbox, q, { ecfg: EXPERIENCE_DEFAULTS, limit: 5 })
    .map((h) => ({ id: h.id, score: Number((h._score ?? h.score ?? 0).toFixed(3)) }));
})();
const out = {
  at: new Date().toISOString(),
  query: q,
  recencyOff: { top: off, top1: off[0]?.id ?? null },
  recencyOn: { top: on, top1: on[0]?.id ?? null },
  default: { top1: dflt[0]?.id ?? null },
  verdict: dflt[0]?.id === 'drill-v3' ? (off[0]?.id === 'drill-v3' ? 'off-already-ok' : 'recency-fixes')
    : (on[0]?.id === 'drill-v3' ? 'default-not-applied' : 'recency-not-enough')
};

if (JSON_OUT) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
else {
  process.stdout.write([
    `动态更新 drill · ${out.verdict}`,
    `  关乘子 top1=${out.recencyOff.top1} · 开乘子 top1=${out.recencyOn.top1} · 默认 top1=${out.default.top1}（期望 drill-v3）`,
    `  ${out.verdict === 'off-already-ok' ? '关乘子已经选最新的' : out.verdict === 'recency-fixes' ? '旧版因 importance 高被选中，默认乘子修好了排序' : out.verdict === 'default-not-applied' ? '默认没生效，只有显式开才修好' : '乘子不够，旧版仍排第一'}`
  ].join('\n') + '\n');
}
process.exit((out.verdict === 'recency-not-enough' || out.verdict === 'default-not-applied') ? 1 : 0);
