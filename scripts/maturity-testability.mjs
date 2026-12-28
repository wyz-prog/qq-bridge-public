#!/usr/bin/env node
/**
 * 可测试维度的分数由这里算，不再由人报。
 *
 * 为什么要这样一个脚本：2026-12-11 那次评估只看 7 个核心文件（行 99.9%/分支 86%），
 * 得出「可测试 4.6，已封顶」。后来覆盖率口径换成全仓 931 个文件，同一把尺子一量
 * 行覆盖只有 43%，4.6 就成了没人复核的历史高分。分项一旦靠手填，尺子一换就没人重算。
 *
 * 口径（全部来自实测，不接受参数）：
 *   广度   = 受测文件数 / src 下代码文件总数          （breadth.tested / 实测）
 *   行覆盖 = 受测文件行覆盖的算术平均                  （floors[*].line）
 *   分支   = 受测文件分支覆盖的算术平均                （branchAvg）
 *   大文件 = ≥300 行的受测文件里，行覆盖 ≥50% 的占比
 *
 * 每项按 SonarQube 覆盖率分档映射成 0-5（A≥80→5 / B≥70→4 / C≥50→3 / D≥30→2 / E<30→1），
 * 四项等权平均。为什么用 Sonar 档位而不是自定权重：这是社区现成标尺，别人能照着复核，
 * 自定权重等于又给自己留了一个拍脑袋的口子。
 *
 * 用法：node scripts/maturity-testability.mjs [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src');
// 2026-12-20：分数只认「入库的事实」——coverage-baseline.json 是入库的，coverage-current.json
// 是每次 check 现写的本地快照（.gitignore 掉了）。原来优先读快照，结果是同一个 HEAD 在两边算出
// 两个分：本机 5（快照新）、CI 4.8（没有快照，回落基线），`docs/maturity-score.json` 无论写哪个数，
// 总有一边报「成熟度分账不对」。判据改成：算分一律读基线；本地快照只打一行参考值，
// 要让它进分就跑 `coverage-gate --update` 把基线刷新（那一步是有意的、会入库的）。
const CURRENT = path.join(HERE, 'coverage-current.json');
const BASELINE = path.join(HERE, 'coverage-baseline.json');
const BIG_FILE_LINES = 300;
const BIG_FILE_OK = 50;

const grade = (pct) => {
  if (pct >= 80) return { band: 'A', score: 5 };
  if (pct >= 70) return { band: 'B', score: 4 };
  if (pct >= 50) return { band: 'C', score: 3 };
  if (pct >= 30) return { band: 'D', score: 2 };
  return { band: 'E', score: 1 };
};

const codeFiles = fs.readdirSync(SRC).filter((f) => /\.(js|mjs|cjs)$/.test(f));

const SOURCE = BASELINE;
const raw = JSON.parse(fs.readFileSync(SOURCE, 'utf8'));
const floors = raw.floors || {};
const names = Object.keys(floors);
if (!names.length) {
  console.error(`[testability] ${path.basename(SOURCE)} 里没有 floors，先跑 node scripts/coverage-gate.mjs`);
  process.exit(2);
}

// 2026-12-19：数据源过期保护。src 搬家期间（文件搬进子目录或删掉）会出现
// 「快照 floors 里有、当前 src 顶层没有」的文件，旧算法照样算，于是广度算出 108%——
// >100% 就是假数，会白送一个 A 档 5 分。现在封顶 100，并把过期文件数报出来，
// 提醒先重跑 coverage-gate，而不是拿过期快照谈分数。
const currentNames = new Set(codeFiles);
const stale = names.filter((n) => !currentNames.has(path.basename(n)));
const breadth = Math.min(1, names.length / codeFiles.length);
const avgLine = names.reduce((a, n) => a + Number(floors[n].line || 0), 0) / names.length;
const avgBranch = names.reduce((a, n) => a + Number(floors[n].branch || 0), 0) / names.length;

const lineOf = new Map();
for (const f of codeFiles) {
  try {
    lineOf.set(f, fs.readFileSync(path.join(SRC, f), 'utf8').split('\n').length);
  } catch { /* 读不动就算小文件，不参与大文件项 */ }
}
let big = 0;
let bigOk = 0;
let bigSkipped = 0;
for (const n of names) {
  const lines = lineOf.get(path.basename(n));
  if (!lines) { bigSkipped += 1; continue; } // 快照里有、当前 src 顶层找不到（多半已搬进子目录）
  if (lines < BIG_FILE_LINES) continue;
  big += 1;
  if (Number(floors[n].line || 0) >= BIG_FILE_OK) bigOk += 1;
}
const bigRatio = big ? bigOk / big : 0;

const items = [
  { key: '广度', value: breadth * 100, ...grade(breadth * 100) },
  { key: '行覆盖', value: avgLine, ...grade(avgLine) },
  { key: '分支', value: avgBranch, ...grade(avgBranch) },
  { key: '大文件', value: bigRatio * 100, ...grade(bigRatio * 100) },
];

const score = Number((items.reduce((a, i) => a + i.score, 0) / items.length).toFixed(1));

if (stale.length) {
  console.warn(`[testability] 警告：快照里有 ${stale.length} 个文件已不在当前 src 顶层（搬进子目录或删除），广度已封顶 100%。先重跑 coverage-gate 让数据跟上目录，再看分数。`);
}
if (bigSkipped) {
  console.warn(`[testability] 警告：${bigSkipped} 条 floors 条目在当前 src 顶层找不到文件，大文件项没把它们算进分母（否则会算出一个偏低的比例）。`);
}

const out = {
  score,
  method: 'SonarQube 覆盖率档位 A/B/C/D/E → 5/4/3/2/1，四项等权平均',
  inputs: {
    staleFiles: stale.length,
    bigSkipped,
    testedFiles: names.length,
    codeFiles: codeFiles.length,
    breadthPct: Number((breadth * 100).toFixed(1)),
    avgLinePct: Number(avgLine.toFixed(1)),
    avgBranchPct: Number(avgBranch.toFixed(1)),
    bigFiles: big,
    bigFilesOk: bigOk,
    bigRatioPct: Number((bigRatio * 100).toFixed(1)),
  },
  items: items.map((i) => ({ key: i.key, pct: Number(i.value.toFixed(1)), band: i.band, score: i.score })),
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  for (const i of out.items) {
    console.log(`  ${i.key.padEnd(4, '　')} ${String(i.pct).padStart(5)}%  ${i.band} 档 → ${i.score} 分`);
  }
  console.log(`[testability] 可测试 = ${score} / 5（${out.method}）`);
  console.log(`  数据源 ${path.basename(SOURCE)}（${raw.at || '无时间戳'}）；受测 ${out.inputs.testedFiles}/${out.inputs.codeFiles} 个文件；≥${BIG_FILE_LINES} 行的 ${big} 个里 ${bigOk} 个行覆盖到 ${BIG_FILE_OK}%`);
  // 本地快照只作参考：它不入库，进不了 CI 的分账，写进 docs/maturity-score.json 会让 CI 报红。
  if (fs.existsSync(CURRENT) && path.resolve(CURRENT) !== path.resolve(SOURCE)) {
    try {
      const cur = JSON.parse(fs.readFileSync(CURRENT, 'utf8'));
      console.log(`  参考（不入分）：${path.basename(CURRENT)}（${cur.at || '无时间戳'}）——要让本地实测进分，先跑 node scripts/coverage-gate.mjs --update 刷新基线`);
    } catch { /* 快照坏了就只当没看见，不拖累分数 */ }
  }
}