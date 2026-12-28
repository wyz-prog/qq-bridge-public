// 覆盖率判定纯函数的直测（scripts/lib/coverage-judge.mjs）。
//
// 为什么补这个文件：2026-12-20 把 judgeLine/judgeFuncs 从 coverage-gate.mjs 抽成
// lib 时说「为了能单测」，但一直没写测试 —— 于是 2026-12-21 的判定改动只能靠
// 跑整轮三批（6 分钟）验，且 CI 红了也说不清是判据错还是数据错。
//
// 本文件锁的是「容差尺度」这几条，不是具体数字：
//   1. 有绝对行数时只比命中行数，差一行就是差一行（不给百分比容差糊过去）；
//   2. 没有绝对行数时，百分比容差按「1 个可执行行」折算 —— 装配壳文件改一行不再判红；
//   3. 折算有 0.5pp 上限，长文件也不会因此放过真退步；
//   4. 白盒批的 2pp 抖动容差仍然生效（不能被折算逻辑吃掉）。

import { judgeLine, judgeFuncs } from './lib/coverage-judge.mjs';

let pass = 0;
const fails = [];
const ok = (name, cond) => {
  if (cond) { pass += 1; return; }
  fails.push(name);
  console.error(`  ✗ ${name}`);
};

// ── 绝对行数口径：差一行就是差一行 ──────────────────────────────
{
  const r = judgeLine({ floor: { line: 7.52, lh: 50, lf: 666 }, cur: { line: 7.51, lh: 49, lf: 666 } });
  ok('abs: 命中行少 1 行 → fail（不给容差）', r.verdict === 'fail' && r.metric === 'abs');
}
{
  const r = judgeLine({ floor: { line: 7.52, lh: 50, lf: 666 }, cur: { line: 8.0, lh: 51, lf: 666 } });
  ok('abs: 命中行 +1 → win', r.verdict === 'win' && r.metric === 'abs');
}
{
  const r = judgeLine({ floor: { line: 7.52, lh: 50, lf: 666 }, cur: { line: 7.52, lh: 50, lf: 666 } });
  ok('abs: 一行不差 → same', r.verdict === 'same');
}
{
  // 文件变短（把代码搬出去，删了代码/搬走代码）→ 百分比不可比，改判「未覆盖行数」。
  // 2026-12-28 现场：dsh-client.js 可执行 799→735，覆盖行同步搬走，比率 51.69%→48.84% 被判红。
  const r = judgeLine({ floor: { line: 51.69, lh: 408, lf: 799 }, cur: { line: 48.84, lh: 359, lf: 735 } });
  ok('shrink: 搬走代码、未覆盖行没涨（391→376）→ 不判红', r.verdict === 'near' && r.metric === 'shrink');
}
{
  // 搬走一段 + 顺手加 1 行没被覆盖 → 容差内，仍不判红
  const r = judgeLine({ floor: { line: 51.69, lh: 408, lf: 799 }, cur: { line: 48.7, lh: 359, lf: 736 } });
  ok('shrink: 未覆盖行 +1（在 1 行容差内）→ near', r.verdict === 'near');
}
{
  // 真退步：文件变短但没被覆盖的行明显变多（删测试/放过分支）→ 必须红。
  // 本文件 391 行未覆盖，缩到 735 行后未覆盖涨到 400 → 多 9 行，超出 1 行容差。
  const r = judgeLine({ floor: { line: 51.69, lh: 408, lf: 799 }, cur: { line: 45.6, lh: 335, lf: 735 } });
  ok('shrink: 未覆盖行 391→400 涨 9 行 → fail', r.verdict === 'fail' && r.metric === 'shrink');
}

// ── 百分比口径：按 1 个可执行行折算 ─────────────────────────────
{
  // 现场 1：src/bridge-stage-01b.js 706 行，7bde3a4 加一行未覆盖代码 → 7.52→7.51
  const r = judgeLine({ floor: { line: 7.52 }, cur: { line: 7.51, lf: 706 } });
  ok('pct: 706 行文件跌 0.01pp（≈0.07 行）→ near，不判红', r.verdict === 'near');
}
{
  // 现场 2：src/mux/mux-turn-end-completed.js 398 行，0.81→0.75
  const r = judgeLine({ floor: { line: 0.81 }, cur: { line: 0.75, lf: 398 } });
  ok('pct: 398 行文件跌 0.06pp（≈0.24 行）→ near', r.verdict === 'near');
}
{
  // 同一文件跌 1 行以上（398 行时 1 行 = 0.251pp）→ 必须是红，不是 near
  const r = judgeLine({ floor: { line: 0.81 }, cur: { line: 0.50, lf: 398 } });
  ok('pct: 398 行文件跌 0.31pp（>1 行）→ fail', r.verdict === 'fail');
}
{
  // 长文件封顶：50 行文件 1 行 = 2pp，但上限 0.5pp，跌 0.8pp 仍要红
  const r = judgeLine({ floor: { line: 90 }, cur: { line: 89.2, lf: 50 } });
  ok('pct: 上限 0.5pp 封顶（50 行文件跌 0.8pp）→ fail', r.verdict === 'fail');
}
{
  // 没有 lf（老 node / 没 lcov）→ 兜底 0.15pp
  const near = judgeLine({ floor: { line: 50 }, cur: { line: 49.9 } });
  const fail = judgeLine({ floor: { line: 50 }, cur: { line: 49.7 } });
  ok('pct: 无 lf 兜底 0.15pp —— 跌 0.1 near', near.verdict === 'near');
  ok('pct: 无 lf 兜底 0.15pp —— 跌 0.3 fail', fail.verdict === 'fail');
}
{
  // 白盒批 2pp 容差不能被折算逻辑吃掉（max(tol, 折算) 的 tol 分支）
  const r = judgeLine({ floor: { line: 76.91 }, cur: { line: 75.5, lf: 4000 }, shaky: true, tol: 2.0 });
  ok('pct: 白盒批 2pp 容差仍生效', r.verdict === 'near');
}
{
  const r = judgeLine({ floor: { line: 50 }, cur: { line: 60, lf: 700 } });
  ok('pct: 涨了 → win', r.verdict === 'win');
}

// ── 函数覆盖：少一个被调函数是真退步 ──────────────────────────
{
  const r = judgeFuncs({ floor: { funcs: 80, fnh: 40, fnf: 50 }, cur: { funcs: 78, fnh: 39, fnf: 50 } });
  ok('funcs: 少一个被调函数 → fail', r.verdict === 'fail');
}
{
  const r = judgeFuncs({ floor: { funcs: 80 }, cur: { funcs: 80 } });
  ok('funcs: 持平 → same', r.verdict === 'same');
}
{
  // 2026-12-28 现场：bridge-wake-prompt.js 搬走注入审计段，函数 81.48%→80。
  const r = judgeFuncs({ floor: { funcs: 81.48, fnh: 22, fnf: 27 }, cur: { funcs: 80, fnh: 20, fnf: 25 } });
  ok('funcs shrink: 函数被搬走、没被调到的个数没涨（5→5）→ 不判红', r.verdict === 'near' && r.metric === 'shrink');
}
{
  const r = judgeFuncs({ floor: { funcs: 81.48, fnh: 22, fnf: 27 }, cur: { funcs: 72, fnh: 18, fnf: 25 } });
  ok('funcs shrink: 没被调到的函数涨到 7（5→7）→ fail', r.verdict === 'fail' && r.metric === 'shrink');
}

if (fails.length) {
  console.error(`\n✗ ${pass}/${pass + fails.length} 条通过`);
  process.exit(1);
}
console.log(`✓ ${pass}/${pass} 条通过`);
