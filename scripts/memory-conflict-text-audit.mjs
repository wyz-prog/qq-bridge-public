// 文本级矛盾抽检（2026-12-14，补 ADR-0062 的已知局限）：memory-quality-audit 只吃 outcome 标签，
// 「同题、outcome 都写 good、但正文彼此打架」这类判不出来。本脚本不烧模型，用可复算的两步筛：
//
//   第一步 同题：scene 的 bigram 相似度 ≥ --sim（默认 0.45，比 quality-audit 的 0.6 松，
//          因为库里同题对本来就少，0.6 只剩 11 对；0.45 能把"同一动作换说法"捞出来，代价是误报变多）。
//   第二步 极性：同一条 action 里出现"该做/不该做"的措辞（做/别做词表），并且两条命中了同一个动作词，
//          就算"文本级冲突候选"——例如一条写「必须加 --force」、另一条写「别加 --force」。
//
// 输出是给人抽检的清单，不是判决：脚本只把"最可能打架"的对排前面。只读，不写盘。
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
const SIM = Number((args.find((a) => a.startsWith('--sim=')) || '').slice(6) || process.env.MEMORY_CONFLICT_SIM || 0.45);
// 抽样上限：只给人看前 N 对，避免把小库全量倒出来
const LIMIT = Number((args.find((a) => a.startsWith('--limit=')) || '').slice(8) || 30);

// 该做 / 不该做 两类措辞。只收"祈使/规范"语气，不收描述性词（"删除时报错"是症状，不是指令）。
const NEG = ['不要', '别', '禁止', '避免', '勿', '不能', '不可', '禁用', '关掉', '关闭', '删掉', '去掉', '回退', '不要用', '不建议'];
const POS = ['要', '必须', '应该', '记得', '优先', '开启', '启用', '保留', '加上', '建议', '需要'];

// 动作词：用来判"两条说的是不是同一个动作"，取英文标识（路径/命令/参数/单词 ≥3 字符）与中文技术词
const ACTION_RE = /[A-Za-z_][A-Za-z0-9_./-]{2,}|[\u4e00-\u9fa5]{2,4}/g;

function actionWords(s) {
  const m = String(s || '').match(ACTION_RE) || [];
  const stop = new Set(['要', '必须', '应该', '记得', '优先', '开启', '启用', '保留', '加上', '建议', '需要', '不要', '禁止', '避免', '不能', '不可', '禁用', '关掉', '关闭', '删掉', '去掉', '回退', '时', '时候', '这个', '那个', '就是', '还是', '然后', '如果', '因为', '所以', '可以', '一下', '我们', '你们', '问题', '情况']);
  return new Set(m.filter((w) => w.length >= 2 && !stop.has(w)).map((w) => w.toLowerCase()));
}

function polarityOf(s) {
  const t = String(s || '');
  const neg = NEG.some((w) => t.includes(w));
  const pos = POS.some((w) => t.includes(w));
  return neg && !pos ? 'dont' : pos && !neg ? 'do' : neg && pos ? 'mixed' : 'none';
}

function loadItems() {
  const p = path.join(stateDir, 'experience', 'policy.json');
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  return Array.isArray(d.items) ? d.items : [];
}

const items = loadItems();
const now = Date.now();
const day = 86400000;
const touchOf = (it) => Number(it.lastUsedAt) || Number(it.validAt) || Number(it.createdAt) || 0;
const clip = (s, n = 90) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

const rows = [];
for (let i = 0; i < items.length; i++) {
  for (let j = i + 1; j < items.length; j++) {
    const a = items[i]; const b = items[j];
    if (!a.scene || !b.scene) continue;
    const sim = overlapScore(bigrams(a.scene), bigrams(b.scene));
    if (sim < SIM) continue;
    const pa = polarityOf(a.action); const pb = polarityOf(b.action);
    const wa = actionWords(a.action); const wb = actionWords(b.action);
    let shared = 0;
    for (const w of wa) if (wb.has(w)) shared++;
    const actionSim = overlapScore(bigrams(a.action), bigrams(b.action));
    const opposed = (pa === 'do' && pb === 'dont') || (pa === 'dont' && pb === 'do');
    // 判据（第二版）：一条说该做、一条说不该做，并且满足任一"同一动作"证据——
    //   ① 共享至少 1 个动作词；② action 文本本身 bigram 相似 ≥0.3（同一句话只把"开启"换成"关闭"这类同义不同词，
    //   共词可能为 0，只靠词表会漏）。第一版只认 ①，在 44 对同题对上候选 0，其中一部分是被 ① 挡掉的。
    const candidate = opposed && (shared >= 1 || actionSim >= 0.3);
    rows.push({
      a: { id: a.id, scene: clip(a.scene, 70), action: clip(a.action), out: a.outcome || '', pol: pa, days: Math.round((now - touchOf(a)) / day) },
      b: { id: b.id, scene: clip(b.scene, 70), action: clip(b.action), out: b.outcome || '', pol: pb, days: Math.round((now - touchOf(b)) / day) },
      sceneSim: Number(sim.toFixed(3)),
      actionSim: Number(actionSim.toFixed(3)),
      sharedWords: shared,
      candidate,
      // 同题同极性（多为 good/good）占了同题对的大头：这类是"同一场景存在多条不同话术"，属正常多样性，
      // 不是矛盾。单独计数，免得把"同题多答"看成"互相打架"。
      samePolarity: !opposed
    });
  }
}
rows.sort((x, y) => Number(y.candidate) - Number(x.candidate) || y.sceneSim - x.sceneSim || y.actionSim - x.actionSim);
const picked = rows.slice(0, LIMIT);
const out = {
  at: new Date().toISOString(),
  total: items.length,
  sim: SIM,
  sameTopicPairs: rows.length,
  textCandidates: rows.filter((r) => r.candidate).length,
  samePolarityPairs: rows.filter((r) => r.samePolarity).length,
  shown: picked.length,
  pairs: picked
};

if (JSON_OUT) {
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
} else {
  const lines = [
    `文本级矛盾抽检 · ${stateDir} · 共 ${out.total} 条 · 同题阈值 ${SIM}`,
    `  同题对 ${out.sameTopicPairs} · 极性冲突候选 ${out.textCandidates} · 下面列 ${out.shown} 对（按可疑度排序）`
  ];
  for (const r of picked) {
    lines.push(`  ${r.candidate ? '★' : '·'} 场景sim ${r.sceneSim} action ${r.actionSim} 共词 ${r.sharedWords}`);
    lines.push(`     A[${r.a.out || '-'}/${r.a.pol}] ${r.a.scene} ｜ ${r.a.action}`);
    lines.push(`     B[${r.b.out || '-'}/${r.b.pol}] ${r.b.scene} ｜ ${r.b.action}`);
  }
  lines.push('  只读抽检清单，不是判决：★ 表示"一条该做、一条不该做且共享动作词"，需人工读正文确认。');
  process.stdout.write(lines.join('\n') + '\n');
}
