// 出门重复闸自检（2026-12-25）
// 用例全部取自 state/send-ledger.json 的真实现场，不编造。
import { detectOutboundDuplicate, filterOutboundDuplicates } from '../src/social/outbound-dup-guard.js';

let pass = 0; let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); } else { fail += 1; console.log(`FAIL ${name}`); }
}

const T = Date.parse('2026-12-25T00:45:00+08:00');
const A = '行啊，装睡就装睡，眼给你闭上。';
const B = '就一条规矩：我闭着眼，随你；我睁眼的那一下，你得给我站直。[[face:色]]';
const MERGED = '行啊，装睡就装睡，眼给你闭上。 就一条规矩：我闭着眼随你；我睁眼的那一下，你得站直。';
const recent = [
  { text: A, time: T + 2000 },
  { text: B, time: T + 16000 },
];

// ① 真实现场：前两句发过，第三条是拼接 → 必须拦
const hit = detectOutboundDuplicate(MERGED, recent, T + 32000);
check('拼接复述被拦', hit.duplicate === true);
check('拦的理由说得清', String(hit.reason || '').includes('拼接'));

// ② 完全同句 → 拦
check('同句重复被拦', detectOutboundDuplicate(A, recent, T + 5000).duplicate === true);

// ③ 全新的一句 → 放行
check('新话放行', detectOutboundDuplicate('那我先睡了，明早起来吃你留的那口', recent, T + 40000).duplicate === false);

// ④ 超窗口（10 分钟外）想再说一遍 → 放行
check('超窗口放行', detectOutboundDuplicate(A, recent, T + 11 * 60 * 1000).duplicate === false);

// ⑤ 太短的连说 → 放行
check('短句连发放行', detectOutboundDuplicate('好', recent, T + 3000).duplicate === false);

// ⑥ 只覆盖一小半（新话里带一句旧的）→ 放行
check('半覆盖放行', detectOutboundDuplicate(`${A}对了，群里那条视频你看了吗，我这边打不开`, recent, T + 20000).duplicate === false);

// ⑦ 批量过滤：同句（已发过）与拼接那条都丢，只剩真正的新话
// 新话必须够长（≥10 字）：太短的候选会走「短句放行」那条早退分支，测不到真正的判重路径（审查 2026-12-25 指出）。
const NEW_LINE = '明早你起得来吗我八点叫你';
const f = filterOutboundDuplicates([A, NEW_LINE, MERGED], recent, T + 32000);
check('批量只保留新话 1 条', f.kept.length === 1 && f.kept[0] === NEW_LINE);
check('批量丢 2 条', f.dropped.length === 2);
check('丢的含拼接那条', f.dropped.some((d) => d.text === MERGED));

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
