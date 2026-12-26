// 结构维实测（2026-12-18 加，同日改口径）
//
// 为什么加：结构 3.3 从 v5.2x 起就是手感估的。起因很具体——拆完 live-check（1096→606）
// 和 taste-lib（811→728）两个巨石，结构分一分没动，说明这个数字跟"实际结构有没有变好"无关。
//
// 为什么只量 HEAD、不量工作区（2026-12-18 改）：第一版直接读文件系统，结果同一份 HEAD
// 在两处跑出两个分——主仓工作区 2.88，干净 worktree 3.13。原因是并行线正在改的
// scripts/restart-dsh-when-idle.mjs 工作区已经 1504 行（HEAD 里是 1430），跨过了
// 「最大文件 1.2 倍」那档。成熟度应该量**已提交的事实**，不是某个人工作区的一瞬间；
// 否则别人写一半的代码会实时改我的分数，这个分就不可复算。所以改成从 HEAD 的 blob 读。
//
// 量四件事：
//   1. 超线文件数（相对本仓自己的 cap：src 800 / scripts 1200）
//   2. 最大文件超线倍数
//   3. 超线行占受管线（src+scripts）的比例
//   4. 层归属错位：src 运行时依赖 scripts 下的库（src 是主体，它的库不该住在 scripts）
//
// 档位为什么这么定：本仓 cap 800/1200 已比社区标尺（ESLint max-lines 300、CodeClimate 500、
// CodeScene 1000）宽 1.6~4 倍。按社区绝对行数打分，全仓 p90=352 都会判红，等于一次性否掉
// 整个仓的既有口径，那不是度量而是作秀。所以档位一律按"我们自己承诺的线"算。
//
// 用法：node scripts/maturity-structure.mjs        人读
//       node scripts/maturity-structure.mjs --json 机器读（maturity-check 用）

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CAP = { src: 800, scripts: 1200 };
const EXT = /\.(js|mjs|cjs)$/;

// git 不一定在 PATH（本机是 /srv/…），两种环境都要能用
const resolveBin = (cands) => {
  for (const bin of cands) {
    if (!bin) continue;
    if (spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0) return bin;
  }
  return cands.filter(Boolean).pop();
};
const GIT = resolveBin([process.env.GIT_BIN, 'git', 'D:/Tools/Git2/cmd/git.exe', 'C:/Program Files/Git/cmd/git.exe']);

const listHeadFiles = () => {
  const r = spawnSync(GIT, ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return null;
  return r.stdout.split('\n')
    .map((s) => s.trim())
    .filter((f) => /^(src|scripts)\//.test(f) && EXT.test(f));
};

// git cat-file --batch：输入写 `HEAD:<path>`（只写 path 会被当成对象名而回 missing）。
// 命中时输出 ` <sha> blob <size>` —— 回的是 sha 不是路径，所以文件名只能按**输入顺序**对齐；
// missing 项（header 不足三段）也要占一个位置，否则后面全错位。
const readHeadBlobs = (files) => {
  const r = spawnSync(GIT, ['cat-file', '--batch'], {
    cwd: ROOT,
    input: files.map((f) => `HEAD:${f}`).join('\n') + '\n',
    maxBuffer: 1024 * 1024 * 1024
  });
  if (r.status !== 0 || !r.stdout) return null;
  const buf = r.stdout;
  const out = [];
  let pos = 0;
  let idx = 0;
  while (pos < buf.length && idx < files.length) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const header = buf.slice(pos, nl).toString('utf8').trim().split(/\s+/);
    if (header.length < 3) { pos = nl + 1; idx += 1; continue; }  // missing 等，占位后跳过
    const size = Number(header[2]);
    const content = buf.slice(nl + 1, nl + 1 + size);
    let lines = 1;
    for (let i = 0; i < content.length; i += 1) if (content[i] === 10) lines += 1;
    out.push({ rel: files[idx], lines, text: content.toString('utf8') });
    pos = nl + 1 + size + 1;
    idx += 1;
  }
  return out;
};

const files = listHeadFiles();
const rows = files && readHeadBlobs(files);
if (!rows || !rows.length) {
  console.error('[structure] ✗ 读不到 HEAD 的文件清单（git 不可用？）。这一维不做估算，宁可失败也不给假数。');
  process.exit(2);
}

const totalLines = rows.reduce((a, r) => a + r.lines, 0);
const over = rows.filter((r) => r.lines > CAP[r.dir || r.rel.split('/')[0]])
  .map((r) => {
    const dir = r.rel.split('/')[0];
    return { rel: r.rel, lines: r.lines, cap: CAP[dir], over: r.lines - CAP[dir] };
  })
  .sort((a, b) => b.over - a.over);
const overLines = over.reduce((a, r) => a + r.over, 0);
const maxRatio = rows.reduce((a, r) => Math.max(a, r.lines / CAP[r.rel.split('/')[0]]), 0);
const overPct = totalLines ? (overLines / totalLines) * 100 : 0;

// 层归属错位：src 里的文件 import 了 ../scripts/ 下的库
const misplaced = new Set();
for (const r of rows) {
  if (!r.rel.startsWith('src/')) continue;
  for (const m of r.text.matchAll(/from\s+['"][^'"]*\.\.\/scripts\/([\w.-]+)['"]/g)) misplaced.add(`scripts/${m[1]}`);
}

const steps = (v, table) => {
  for (const [limit, score] of table) if (v <= limit) return score;
  return table[table.length - 1][1];
};

const items = [
  {
    name: '超线文件数',
    value: over.length,
    score: steps(over.length, [[0, 5], [1, 4.5], [2, 4], [3, 3.5], [4, 3], [5, 2.5], [6, 2], [7, 1.5], [8, 1], [Infinity, 0.5]]),
    detail: over.map((r) => `${r.rel} ${r.lines}/${r.cap}`).join('、') || '无'
  },
  {
    name: '最大文件倍数',
    value: Number(maxRatio.toFixed(3)),
    score: steps(maxRatio, [[1, 5], [1.2, 4], [1.5, 3], [2, 2], [Infinity, 1]]),
    detail: over[0] ? `${over[0].rel} 是线的 ${(over[0].lines / over[0].cap).toFixed(2)} 倍` : '无线内文件'
  },
  {
    name: '超线行占比(%)',
    value: Number(overPct.toFixed(3)),
    score: steps(overPct, [[0, 5], [0.1, 4.5], [0.3, 4], [0.5, 3], [1, 2], [Infinity, 1]]),
    detail: `${overLines} 行 / 受管 ${totalLines} 行`
  },
  {
    name: '层错位库数',
    value: misplaced.size,
    score: steps(misplaced.size, [[0, 5], [1, 4], [3, 3], [6, 2], [Infinity, 1]]),
    detail: [...misplaced].join('、') || '无'
  }
];

const score = Number((items.reduce((a, i) => a + i.score, 0) / items.length).toFixed(2));

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ score, items, over, overLines, totalLines, maxRatio, source: 'HEAD' }, null, 1));
} else {
  console.log('[structure] 结构 = ' + score + ' / 5（量的是 HEAD 的 ' + rows.length + ' 个文件，不读工作区）');
  for (const i of items) console.log(`  · ${i.name} = ${i.value} → ${i.score} 分（${i.detail}）`);
  console.log(`[structure] 受管 ${rows.length} 个文件 / ${totalLines} 行；超线 ${over.length} 个，共超 ${overLines} 行`);
}
