/**
 * 写入查重影子（2026-12-14 夜，ADR-0074 探路）
 *
 * 为什么做：写入侧本来就有「语义相似就去强化原条」的逻辑（`ecfg.dedupSimilarity`，
 * 默认 0.7），但它只有两种结局——并掉，或者当新条入库，中间那段「很像但没像到合并」
 * 是不可见的。要么阈值定高了（该并的并没并，库在悄悄变胖），要么定低了（两种不同
 * 教训被吞成一条），但现在两个方向都没有数。
 *
 * 这里只记账、绝不改行为：新条入库后若与同层同结论的老条相似度 ≥ `WRITE_CLASH_MIN`，
 * 就往 `state/experience/write-clash.jsonl` 写一行（相似度、命中哪条、两边场景长度）。
 * 攒够之后拿分布调阈值，是"先量后改"而不是拍脑袋。
 *
 * 落盘只记 id 与分数，不复制正文——账本是证据不是副本。
 */
import fs from 'node:fs';
import path from 'node:path';

export const WRITE_CLASH_MIN = 0.25; // 比 dedupe 默认 0.7 低一大截，专门看"差一点就合并"的那段
const KEEP_ROWS = 2000;

export function writeClashPath(stateDir) {
  return path.join(stateDir, 'experience', 'write-clash.jsonl');
}

export function recordWriteClash(stateDir, entry = {}, { keep = KEEP_ROWS } = {}) {
  try {
    const p = writeClashPath(stateDir);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, JSON.stringify(entry) + '\n', 'utf8');
    // 有界：超了丢最老的（只保留窗口，长史在审计口径里用不着）
    const txt = fs.readFileSync(p, 'utf8');
    const lines = txt.split('\n').filter(Boolean);
    if (lines.length > keep) fs.writeFileSync(p, lines.slice(-keep).join('\n') + '\n', 'utf8');
    return { ok: true };
  } catch {
    return { ok: false }; // 观测失败绝不影响写入
  }
}

export function writeClashStats(stateDir) {
  let rows = [];
  try {
    rows = fs.readFileSync(writeClashPath(stateDir), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return { n: 0, near: 0, avg: 0, max: 0, buckets: {} }; }
  const sims = rows.map((r) => Number(r.sim)).filter((x) => Number.isFinite(x)).sort((a, b) => b - a);
  const near = sims.filter((x) => x >= 0.35).length;
  const buckets = { '<0.35': 0, '0.35~0.5': 0, '0.5~0.7': 0, '≥0.7': 0 };
  for (const s of sims) {
    if (s < 0.35) buckets['<0.35'] += 1;
    else if (s < 0.5) buckets['0.35~0.5'] += 1;
    else if (s < 0.7) buckets['0.5~0.7'] += 1;
    else buckets['≥0.7'] += 1;
  }
  const avg = sims.length ? sims.reduce((a, b) => a + b, 0) / sims.length : 0;
  return {
    n: sims.length, near,
    avg: Number(avg.toFixed(3)), max: sims.length ? Number(sims[0].toFixed(3)) : 0,
    buckets
  };
}
