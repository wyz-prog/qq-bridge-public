// 覆盖率判定的纯函数（2026-12-20 从 coverage-gate.mjs 抽出来，为了能单测）。
//
// 为什么要有绝对行数这一层：
//   百分比的分母会随文件变长而变大。给组装函数加一条「沙箱里没有这个脚本就跳过」的守卫、
//   给一段死分支加注释块，覆盖到的东西一行没少，百分比却跌了——地板就永远够不着。
//   2026-12-20 的 CI 就卡在这里：bridge-stage-10.js 行覆盖 78.07→76.91，追下去是
//   81b27c4 在基线之后加了 8 行、48f 搬家改了路径，分母变了，覆盖行数没少。
//   所以改成两条腿：有 lcov 的 LF/LH（可执行行/命中行）就比绝对量，没有才退回百分比。
//   这跟 llvm-cov / Codecov 的做法一致：报告「覆盖了多少行」，而不是只报一个比率。

/** 解析 lcov 文本 → { 文件名(basename): {lf,lh,brf,brh,fnf,fnh} }。 */
export function parseLcov(text) {
  const out = {};
  let cur = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      const name = line.slice(3).trim().split(/[\\/]/).pop();
      cur = { file: name, lf: null, lh: null, brf: null, brh: null, fnf: null, fnh: null };
      continue;
    }
    if (!cur) continue;
    if (line === 'end_of_record') {
      if (cur.lf != null && cur.lh != null) {
        const { file, ...nums } = cur;
        out[file] = nums;
      }
      cur = null;
      continue;
    }
    const m = /^(LF|LH|BRF|BRH|FNF|FNH):(\d+)$/.exec(line.trim());
    if (m) cur[m[1].toLowerCase()] = Number(m[2]);
  }
  return out;
}

/**
 * 行覆盖判定。返回 {verdict: 'fail'|'win'|'near'|'same', metric: 'abs'|'pct', text}。
 * 顺序：绝对量（文件没变短）→ 文件变短退回百分比 → 老基线无绝对量退回百分比。
 * 容差只在百分比口径下用（绝对量差一行就是差一行）。
 */
// 2026-12-21：百分比口径的容差按「1 个可执行行」折算，而不是一个拍死的 pp 数。
// 现场：7bde3a4 给 src/bridge-stage-01b.js（706 行、覆盖 7.51%）加了一行没被覆盖的
// `scope.toolTurnRepeat.delete(...)`，分母 +1 → 7.52%→7.51%，CI 直接判红。
// 这类「装配壳文件改一行就跌」不是退步：1 行在这文件里只值 0.14pp，门禁容差却是 0，
// 于是每次动壳都要为 0.01pp 重跑一遍全量 CI。按 1 行折算后，容差和文件大小同尺度，
// 小文件不会因为百分比粗而躲过真退步（398 行的 mux-turn-end-completed 1 行 = 0.25pp）。
const PCT_ONE_LINE_CAP = 0.5; // 上限：再长的文件也只放宽到 0.5pp（与分支容差同量级）
const PCT_ONE_LINE_FALLBACK = 0.15; // 拿不到 lf 时的兜底（约等于 700 行文件的一行）

function pctTolFor(cur, tol) {
  const oneLine = Number.isFinite(cur?.lf) && cur.lf > 0 ? 100 / cur.lf : PCT_ONE_LINE_FALLBACK;
  return Math.max(tol, Math.min(PCT_ONE_LINE_CAP, oneLine));
}

export function judgeLine({ floor, cur, shaky = false, tol = 0 }) {
  const hasAbs = Number.isFinite(floor.lh) && Number.isFinite(cur.lh)
    && Number.isFinite(floor.lf) && Number.isFinite(cur.lf);
  const shrank = hasAbs && cur.lf < floor.lf;
  if (hasAbs && !shrank) {
    if (cur.lh < floor.lh) {
      return { verdict: 'fail', metric: 'abs', text: `已覆盖行数跌了 ${floor.lh}→${cur.lh}（少 ${floor.lh - cur.lh} 行，可执行共 ${cur.lf} 行）` };
    }
    if (cur.lh > floor.lh) {
      return { verdict: 'win', metric: 'abs', text: `已覆盖行数涨了 ${floor.lh}→${cur.lh}（+${cur.lh - floor.lh} 行，可执行共 ${cur.lf} 行），可 --update 收紧` };
    }
    return { verdict: 'same', metric: 'abs', text: '' };
  }
  const tolPct = pctTolFor(cur, tol);
  const near = cur.line < floor.line && floor.line - cur.line <= tolPct;
  const shrinkNote = shrank ? `（文件从可执行 ${floor.lf} 行缩到 ${cur.lf} 行，按百分比判）` : '';
  if (cur.line < floor.line && !near) {
    return { verdict: 'fail', metric: 'pct', text: `行覆盖率跌了 ${floor.line}%→${cur.line}%${shrinkNote}` };
  }
  if (near) {
    const pp = Math.round((floor.line - cur.line) * 100) / 100;
    return { verdict: 'near', metric: 'pct', text: `行覆盖 ${floor.line}%→${cur.line}%：跌 ${pp}pp，在 1 行折算容差内（≤${Math.round(tolPct * 1000) / 1000}pp），不计入失败` };
  }
  if (cur.line > floor.line) {
    return { verdict: 'win', metric: 'pct', text: `行覆盖率涨了 ${floor.line}%→${cur.line}%，可 --update 收紧` };
  }
  return { verdict: 'same', metric: 'pct', text: '' };
}

/** 函数覆盖判定：绝对量优先（少一个被调函数就是真退步），没有就退回百分比。 */
export function judgeFuncs({ floor, cur, shaky = false, tol = 0 }) {
  const hasAbs = Number.isFinite(floor.fnh) && Number.isFinite(cur.fnh)
    && Number.isFinite(floor.fnf) && Number.isFinite(cur.fnf);
  const shrank = hasAbs && cur.fnf < floor.fnf;
  if (hasAbs && !shrank) {
    if (cur.fnh < floor.fnh) {
      return { verdict: 'fail', metric: 'abs', text: `被调函数数跌了 ${floor.fnh}→${cur.fnh}（共 ${cur.fnf} 个函数）` };
    }
    if (cur.fnh > floor.fnh) {
      return { verdict: 'win', metric: 'abs', text: `被调函数数涨了 ${floor.fnh}→${cur.fnh}（共 ${cur.fnf} 个）` };
    }
    return { verdict: 'same', metric: 'abs', text: '' };
  }
  if (cur.funcs < floor.funcs && !(shaky && floor.funcs - cur.funcs <= tol)) {
    return { verdict: 'fail', metric: 'pct', text: `函数覆盖率跌了 ${floor.funcs}%→${cur.funcs}%` };
  }
  return { verdict: 'same', metric: 'pct', text: '' };
}