// 回执归属回归测试（2026-12-22）。
// 防的就是用户当场发现的那个洞：一轮活干完，回执拿**别人**的 PASS 摆在最前面，
// 看着像「本轮已经审过」。根因是回执以前用 `git rev-parse HEAD` 去账本里认领结论，
// 而 HEAD 是共享的，并行会话一提交就挪到别人那笔上。
// 这里不测格式，只测「结论归属」：
//   ① 账本里只有 HEAD 那笔（别人的）→ 没给号时必须说「本轮还没有已审的提交」；
//   ② 显式 --sha 给我这笔 → 结论必须挂在这个号上并标明「我这一笔」；
//   ③ 内置 --selftest（判据 + HEAD 回归点）也要绿。
// 用法：node scripts/test-review-receipt-own.mjs（已接入 npm run check:core）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBin } from './lib/git-bin.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECEIPT = path.join(ROOT, 'scripts', 'review-receipt.mjs');
const node = process.execPath;
let bad = 0;
const ok = (cond, name, extra) => {
  if (cond) console.log(`  ✓ ${name}`);
  else { bad += 1; console.log(`  ✗ ${name}${extra ? `\n      ${extra}` : ''}`); }
};

// ① 内置判据自检
{
  const r = spawnSync(node, [RECEIPT, '--selftest'], { encoding: 'utf8' });
  ok(r.status === 0, '内置 --selftest 通过', (r.stdout || '') + (r.stderr || ''));
}

const head = spawnSync(gitBin(), ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
if (!head) {
  console.log('  ! 取不到 HEAD，跳过假账本场景');
} else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-own-'));
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(tmp, 'reviews-handoff.jsonl'),
    JSON.stringify({ commit: head.slice(0, 7), verdict: 'PASS', model: 'other-session', account: 'other', secs: 9, at, findings: [] }) + '\n', 'utf8');
  fs.writeFileSync(path.join(tmp, 'queue.jsonl'), '', 'utf8');
  // RECEIPT_OWN_WINDOW_MS=0：关掉「commit-own 自记」兜底，让场景只取决于 HEAD 那条，结果稳定可复现。
  const env = { ...process.env, REVIEW_HOME: tmp, RECEIPT_OWN_WINDOW_MS: '0' };

  // ② 没给号：账本里明明有 HEAD 的 PASS，也绝不能当本轮
  const a = spawnSync(node, [RECEIPT], { encoding: 'utf8', env });
  const aOut = (a.stdout || '').trim();
  ok(a.status === 0 && aOut.includes('本轮还没有已审的提交') && !aOut.startsWith('审查回执｜PASS'),
    '账本只有别人那笔 → 不认领（说「本轮还没有已审的提交」）', aOut);
  ok(aOut.includes('属于别') || aOut.includes('不计入本轮'),
    '别人的结论被降级成附注并标明出处', aOut);

  // ③ 显式给我这笔的号：结论要挂在我的号上
  // 2026-12-23 随回执瘦身改断言：首行从「审查回执｜PASS（…）｜提交 <sha>（我这一笔）」
  // 压成「审查回执｜PASS｜<sha>｜…」，所以改为「首行以 审查回执｜ 开头且含该号」。
  const b = spawnSync(node, [RECEIPT, `--sha=${head.slice(0, 7)}`], { encoding: 'utf8', env });
  const bOut = (b.stdout || '').trim();
  const bFirst = bOut.split('\n')[0] || '';
  // 2026-12-24 收紧（审查建议 f811550，收中）：原来断言 bOut.includes(号) —— 附件行里也可能出现
  // 这个号（比如别人的结论、或「属于别的提交」那句），断言就白过了。改成只在首行找。
  ok(b.status === 0 && bFirst.startsWith('审查回执｜') && bFirst.includes(head.slice(0, 7)),
    '显式 --sha → 结论挂在给的那个号上', bOut);

  // ④ 显式给一个账本里没有的号：必须说「这笔还没结论」，不许退回去用 HEAD 那条
  const fake = '0'.repeat(7);
  const c = spawnSync(node, [RECEIPT, `--sha=${fake}`], { encoding: 'utf8', env });
  const cOut = (c.stdout || '').trim();
  ok(c.status === 0 && cOut.includes('还没有审查结论') && !cOut.startsWith('审查回执｜PASS'),
    '给号但账本没这条 → 说没结论，不拿 HEAD 顶', cOut);

  // ⑤ 分类口径回归：1 条已处理的「高」+ 3 条未处理的「中」，待办全是中低，文案不许顶成「缺陷」。
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-kind-'));
  const fHigh = { file: 'scripts/review-receipt.mjs', line: '430', severity: '高', trigger: '已处理的高' };
  const mids = [440, 441, 442].map((ln) => ({ file: 'scripts/review-receipt.mjs', line: String(ln), severity: '中', trigger: '未处理中' }));
  fs.writeFileSync(path.join(tmp2, 'reviews-handoff.jsonl'),
    JSON.stringify({ commit: head.slice(0, 7), verdict: 'NEED_HUMAN', model: 'x', account: 'acc1', secs: 5, at, findings: [fHigh, ...mids] }) + '\n', 'utf8');
  fs.writeFileSync(path.join(tmp2, 'resolved.jsonl'),
    JSON.stringify({ sha: head.slice(0, 7), file: 'scripts/review-receipt.mjs', line: '430', status: 'fixed' }) + '\n', 'utf8');
  const env2 = { ...process.env, REVIEW_HOME: tmp2, RECEIPT_OWN_WINDOW_MS: '0' };
  const d = spawnSync(node, [RECEIPT, `--sha=${head.slice(0, 7)}`], { encoding: 'utf8', env: env2 });
  const dOut = (d.stdout || '').trim();
  ok(d.status === 0 && dOut.includes('中低待办') && !dOut.includes('缺陷'),
    '已处理高 + 未处理中 → 文案叫「中低待办」，不顶成「缺陷」', dOut);

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响判据 */ }
  try { fs.rmSync(tmp2, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响判据 */ }
}

// ④ 两个入口必须同源（2026-12-24）：回执和 mark-resolved --suggestions 以前各写一份收集逻辑，
// 只有回执那份去重，于是「未处理」两个数对不上。现在共用 lib 的 collectOpenSuggestions，
// 这里直接对这份实现断言（也是 new-export 闸要求的「新导出必须在测试里被提到」）。
{
  const { collectOpenSuggestions } = await import('./lib-review-resolved.mjs');
  const s = { file: 'scripts/x.mjs', line: '5', what: '同样一条建议' };
  const rows = [
    { commit: 'aaaaaaa', at: 't1', suggestions: [s] },
    { commit: 'bbbbbbb', at: 't2', suggestions: [{ ...s }] },
  ];
  const r = collectOpenSuggestions(rows, { resolved: () => false });
  ok(r.open.length === 1 && r.open[0].commit === 'aaaaaaa' && r.total === 2,
    'collectOpenSuggestions：多笔重复只算 1 条（保留最早），累计次数仍为 2', JSON.stringify(r));
}

// ⑤ 建议按收益分级（2026-12-24）：只用「收中/收高」占版面，收低折叠成计数。
// 老大原话「可选改进你都看着做」+「回执太长」——69 条积压里绝大多数是收低，按账本顺序轮流露脸等于永远收不短。
{
  const { rankReward, pickWorthySuggestions } = await import('./lib-review-resolved.mjs');
  ok(rankReward('高') === 0 && rankReward('中') === 1 && rankReward('低') === 2 && rankReward(undefined) === 3,
    'rankReward：高<中<低，没标档位的排最后', [rankReward('高'), rankReward('中'), rankReward('低'), rankReward(undefined)].join(','));

  const list = [
    { s: { file: 'a.mjs', line: '1', what: '收低一', reward: '低' } },
    { s: { file: 'a.mjs', line: '2', what: '收中二', reward: '中' } },
    { s: { file: 'a.mjs', line: '3', what: '收低三', reward: '低' } },
    { s: { file: 'a.mjs', line: '4', what: '收高四', reward: '高' } },
    { s: { file: 'a.mjs', line: '5', what: '没标六' } },
    { s: { file: 'a.mjs', line: '6', what: '收中七', reward: '中' } },
  ];
  const r1 = pickWorthySuggestions(list, 2);
  ok(r1.picks.length === 2 && r1.picks[0].s.reward === '高' && r1.picks[1].s.reward === '中'
    && r1.worthy === 3 && r1.low === 3 && r1.total === 6 && r1.remain === 1,
    'pickWorthySuggestions：6 条里挑 2 条收中/收高，收中以上还剩 1 条（remain=worthy-picks，不是分母）', JSON.stringify({ w: r1.worthy, low: r1.low, remain: r1.remain, order: r1.picks.map((p) => p.s.reward) }));

  const r2 = pickWorthySuggestions([{ s: { reward: '低' } }, { s: { reward: '低' } }], 2);
  ok(r2.picks.length === 0 && r2.low === 2, 'pickWorthySuggestions：全是收低时一条都不展开', JSON.stringify(r2));

  const r3 = pickWorthySuggestions([], 2);
  ok(r3.picks.length === 0 && r3.total === 0, 'pickWorthySuggestions：空清单不炸', JSON.stringify(r3));
}

console.log(`test-review-receipt-own: ${bad === 0 ? '全部通过' : `${bad} 项失败`}`);
process.exit(bad === 0 ? 0 : 1);
