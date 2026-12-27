// 审查回执（2026-12-21 用户要求：「你这边每轮回复我的时候最后带一个审查回执」）。
//
// 只读，不改任何东西：把「本轮这笔提交的审查结论」和「当前工作树有没有没审的东西」拼成一行。
// 用法：node scripts/review-receipt.mjs [--sha=<提交号>] [--json] [--selftest]
//
// ── 归属口径（2026-12-22 修，用户原话：「有的时候一轮工作做完，它会拿着别人的回执来回复」）──
// 老实现：`git rev-parse HEAD` 的 sha 去账本里找同号记录，找到就认为「本轮已审」。
// 洞在这：HEAD 是共享的，会被并行会话推着走。别的会话在我之后提交并过审后，HEAD 就停在他那笔上，
// 账本里当然有他那条 → 回执照抄他的 PASS，而我这一轮其实什么都没审。这是「认错人」，不是格式问题。
// 现在的口径：只认「我这一笔」——
//   ① 显式给号 `--sha=`（commit-own 打印出来的那笔，最可靠）；
//   ② 没给号就查本机 commit-own 自己记下的 `state/own-commits.jsonl`，取最近一笔（默认 2 小时内）；
//   ③ 两条都没有 → 明说「本轮还没有已审的提交」，并把 HEAD 那笔的身份点明是别人的，绝不当本轮结论。
// 自检：node scripts/review-receipt.mjs --selftest（不需要真仓库/真账本，用注入数据跑判据）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';
// 每轮自动审「还没提交的改动」：逻辑在独立文件里（理由见该文件头注释——本文件是多会话热点，
// 塞进来的逻辑会被别人的写回整块吞掉，2026-12-22 实测丢过一次）。
import { autoReviewWip } from './review-wip-auto.mjs';
// 账本是只追加的历史：一条发现修完/证伪后那行还在，「待你定」如果照账本数，就会永远报同一批数字
// （2026-12-23 现场：26 条里至少 10 条早就修了或本来就是误报）。所以展示层做减法。
import { makeMatcher, collectOpenSuggestions, pickWorthySuggestions } from './lib-review-resolved.mjs';
import { sessionIdSync } from './lib-session-id.mjs';

const HOME = process.env.REVIEW_HOME || '/srv/\agent-data\\mcp-review';
const LOG = path.join(HOME, 'reviews-handoff.jsonl');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const OWN_LOG = path.join(ROOT, 'state', 'own-commits.jsonl');
// 没给号时，「我自己最近一笔提交」最多往回认多久。太长会把上一个会话的旧commit当成本轮。
const OWN_WINDOW_MS = Number(process.env.RECEIPT_OWN_WINDOW_MS || 2 * 60 * 60 * 1000);

function git(args) {
  const r = spawnSync(gitBin(), args, { cwd: ROOT, encoding: 'utf8' });
  return (r.stdout || '').trim();
}

function readJsonl(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((s) => s.trim())
      .map((s) => { try { return JSON.parse(s); } catch { return null; } })
      .filter(Boolean);
  } catch {
    return [];
  }
}
const all = () => readJsonl(LOG);
const ownCommits = () => readJsonl(OWN_LOG);

/** 账本/队列里的 sha 位数不统一（钩子 7~8 位、手工 add 可能 40 位），双向前缀比对。 */
function sameSha(a, b) {
  const x = String(a || '').toLowerCase();
  const y = String(b || '').toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  const n = Math.min(x.length, y.length);
  return n >= 7 && x.slice(0, n) === y.slice(0, n);
}

/** 账本里这个提交的记录；有多条（重审）取最后一条 = 最新结论。
 *  2026-12-22 修：重复点火会在真结论后补 SKIP，SKIP 不是结论，不能盖掉先前的 FAIL/PASS；
 *  先挑最近一条非 SKIP，全是 SKIP 才退回 SKIP。 */
function rowFor(rows, sha) {
  const hits = rows.filter((r) => sameSha(r.commit, sha));
  if (!hits.length) return null;
  const real = hits.filter((r) => String(r.verdict || '').toUpperCase() !== 'SKIP');
  return real.pop() || hits.pop();
}

/** COMMIT_BATCH 指向的批次，用 Bridge-Batch trailer 反查本会话那一笔。
 *  为什么加这层：own-commits.jsonl 是**全机共用**的，多会话并发时"最近一笔"经常是别人的，
 *  回执就认错了号（实测把别人的 a92ebc5 报成"我这一笔"）。批次 trailer 是按提交内容写的，
 *  谁提交都改不了，反查得到的一定是我这一批。 */
function shaFromBatchTrailer(batch) {
  const p = String(batch || '').replace(/\\/g, '/').trim();
  if (!p) return '';
  const out = git(['log', '--all', '--format=%H', `--grep=Bridge-Batch: ${p}`, '-1']) || '';
  const s = String(out).trim().split(/\r?\n/)[0] || '';
  return /^[0-9a-f]{7,40}$/.test(s) ? s : '';
}

/** 我这一笔是从哪来的：显式参数 > 批次 trailer > commit-own 自记账本 > 认不出。 */
function resolveMine({ argvSha, own, now, batch, mySid }) {
  if (argvSha) return { sha: argvSha, from: 'arg' };
  const byBatch = shaFromBatchTrailer(batch);
  if (byBatch) return { sha: byBatch, from: 'batch-trailer' };
  const inWindow = [];
  for (const r of own) {
    if (!r || !r.sha) continue;
    const t = Date.parse(r.at);
    if (!Number.isFinite(t)) continue;
    if (now - t > OWN_WINDOW_MS || now - t < -5 * 60 * 1000) continue;   // 过期或时间在未来（时钟歪）
    inWindow.push({ r, t });
  }
  // ① 先认「同一会话」的：账本从 2026-12-23 起记 sid（宿主进程 pid），这是唯一不会把别人的
  //    提交认成我这一笔的判据。之前只按时间窗取最新一条，别人刚提交完我读回执就报成他的号
  //    （实测把别人 16:52 的 553a35aa 报成「我这一笔」，而我自己的 1e453b65 压根没进账本）。
  if (mySid) {
    const same = inWindow.filter((x) => x.r.sid && String(x.r.sid) === String(mySid));
    if (same.length) {
      same.sort((a, b) => b.t - a.t);
      return { sha: same[0].r.sha, from: 'own-log', at: same[0].r.at, sidMatched: true };
    }
  }
  // ② 退回时间窗最新一条，但标记「没对上会话」——回执里必须写出来，不能当自己的报。
  if (inWindow.length) {
    inWindow.sort((a, b) => b.t - a.t);
    return { sha: inWindow[0].r.sha, from: 'own-log', at: inWindow[0].r.at, sidMatched: false };
  }
  return null;
}

const argvSha = (() => {
  const a = process.argv.find((x) => x.startsWith('--sha='));
  if (a) return a.split('=')[1].trim();
  const p = process.argv.slice(2).find((x) => !x.startsWith('--'));
  return p ? p.trim() : '';
})();

// ── selftest：把「拿别人回执」的场景做成判据，改坏了会当场红 ──
if (process.argv.includes('--selftest')) {
  const now = Date.now();
  const mk = (sha, verdict, at) => ({ commit: sha, verdict, at, model: 'm', account: 'a', secs: 60 });
  const other = '9d3c58d';   // 别人提交、已审、当前 HEAD 停在他身上
  const rows = [mk(other, 'PASS', new Date(now - 600e3).toISOString())];
  const cases = [];
  // ① 给了自己的号、账本里没有 → 必须说「我这一笔没结论」，不能拿 HEAD 那条
  cases.push(['--sha 给号但账本没这条', resolveMine({ argvSha: 'abc1234', own: [], now }), rowFor(rows, 'abc1234')]);
  // ② 没给号、自己也没记过 → 认不出，不能退化成 HEAD
  cases.push(['没号没自记 → 认不出', resolveMine({ argvSha: '', own: [], now }), null]);
  // ③ 自己记的那笔超窗口 → 不认
  cases.push(['自记过期 → 认不出', resolveMine({ argvSha: '', own: [{ sha: 'deadbee', at: new Date(now - 5 * 3600e3).toISOString() }], now }), null]);
  // ④ 自记那笔在窗口内 → 认自己，且账本里查不到 → 不覆盖
  const m4 = resolveMine({ argvSha: '', own: [{ sha: 'beef123', at: new Date(now - 60e3).toISOString() }], now });
  cases.push(['自记在窗口内 → 认自己', m4, rowFor(rows, 'beef123')]);
  let bad = 0;
  const e1 = cases[0]; if (e1[1].sha !== 'abc1234' || e1[2] !== null) { bad++; console.log(`  ✗ ${e1[0]}`); } else console.log(`  ✓ ${e1[0]}`);
  const e2 = cases[1]; if (e2[1] !== null) { bad++; console.log(`  ✗ ${e2[0]}`); } else console.log(`  ✓ ${e2[0]}`);
  const e3 = cases[2]; if (e3[1] !== null) { bad++; console.log(`  ✗ ${e3[0]}`); } else console.log(`  ✓ ${e3[0]}`);
  const e4 = cases[3]; if (!e4[1] || e4[1].sha !== 'beef123' || e4[2] !== null) { bad++; console.log(`  ✗ ${e4[0]}`); } else console.log(`  ✓ ${e4[0]}`);
  // ⑤ 关键回归：HEAD 那笔在账本里过审、我这笔不在 → 结论必须来自「我这笔（无）」而不是 HEAD 的 PASS
  const mineNone = resolveMine({ argvSha: '', own: [], now });
  const headRow = rowFor(rows, other);
  if (headRow && headRow.verdict === 'PASS' && mineNone === null) console.log('  ✓ HEAD 的 PASS 不会被我认成自己的（回归点）');
  else { bad++; console.log('  ✗ HEAD 的 PASS 被认成自己的（回归点）'); }
  // ⑥ 重复点火回归：同一笔先 FAIL 后补 SKIP，SKIP 不是结论，必须取先前的 FAIL
  const dup = [mk('c1deadb', 'FAIL', new Date(now - 120e3).toISOString()), mk('c1deadb', 'SKIP', new Date(now - 60e3).toISOString())];
  const dupRow = rowFor(dup, 'c1deadb');
  if (dupRow && dupRow.verdict === 'FAIL') console.log('  ✓ 后到的 SKIP 不覆盖先前的 FAIL（重复点火回归点）');
  else { bad++; console.log('  ✗ 后到的 SKIP 覆盖了先前的 FAIL（重复点火回归点）'); }
  console.log(`selftest: ${bad === 0 ? '5 场景 + 2 回归 全通过' : bad + ' 个失败'}`);
  process.exit(bad === 0 ? 0 : 1);
}

const rec = (() => {
  const a = all();
  return a.length ? a[a.length - 1] : null;
})();
const headSha = git(['rev-parse', 'HEAD']);
// HEAD 那一笔在账本里的记录：仅用于「点明当前 HEAD 是谁的」，绝不当作本轮结论。
const headRow = headRowOf(headSha);
function headRowOf(sha) { return sha ? rowFor(all(), sha) : null; }
// 工作树里没提交的改动：这些还没被审过（审查挂的是提交后钩子，工作树改动不在覆盖范围内）
const dirty = git(['status', '--porcelain', '-uall']).split('\n').filter(Boolean).length;

// 2026-12-21 补：回执要看得出「有没有排队没审的」。
// 原因：审查串行，排不上的以前直接被跳掉、谁都看不见（7cb9766、c94063b 就是这么漏的）。
function queueState() {
  try {
    const rows = readJsonl(path.join(HOME, 'queue.jsonl'));
    return {
      pending: rows.filter((r) => r.status === 'pending').length,
      dead: rows.filter((r) => r.status === 'dead').length,
    };
  } catch {
    return { pending: 0, dead: 0 };
  }
}
const q = queueState();

// ── 认「我这一笔」：显式号 > commit-own 自记账本；都没有就是没有 ──
// 今日汇总（2026-12-26 用户要求「想看到审查到底有没有用」）：按本地日聚合全机账本，
// findings 算问题、suggestions 单列；只读统计，不参与任何过闸判定。
function todayStats() {
  const now = new Date();
  const y = now.getFullYear(), mo = now.getMonth(), d = now.getDate();
  const sameDay = (iso) => { const t = new Date(iso); return t && t.getFullYear() === y && t.getMonth() === mo && t.getDate() === d; };
  let findings = 0, suggestions = 0;
  for (const r of all()) {
    if (!sameDay(r.at)) continue;
    findings += Array.isArray(r.findings) ? r.findings.length : 0;
    suggestions += Array.isArray(r.suggestions) ? r.suggestions.length : 0;
  }
  return { findings, suggestions };
}
// mySid 提出来单独放：认「我这一笔」要用它（认同一会话），建议归账也要用它（谁的方案谁做）。
const mySid = sessionIdSync().sid;
const mineRef = resolveMine({ argvSha, own: ownCommits(), now: Date.now(), batch: process.env.COMMIT_BATCH || '', mySid });
// 给的号先规整成完整 sha（给 7 位就补全），规整不了就按原样去账本里比对前缀。
const mineSha = mineRef
  ? (git(['rev-parse', '--verify', `${mineRef.sha}^{commit}`]) || mineRef.sha)
  : '';
const mineRow = mineSha ? rowFor(all(), mineSha) : null;
// HEAD 是不是就是我这笔（并发会话又提交了的话就不是）
const headIsMine = Boolean(mineSha && headSha && sameSha(mineSha, headSha));

const tokenPart = ''; // 2026-12-23 删：今日 N 笔 / ≈7.3M tokens 是运营账单，跟本笔该不该动无关，--open 里有
// 2026-12-24 改（老大原话「为什么每轮会话任务总是会带着别人的回执回来」）：
// 工作树未提交数在「本轮已经有结论」时纯属背景噪音——它统计的是整棵树，本来就混着别的会话。
// 只在还没有本笔结论时提示一句（那时它是真能解释「为什么没审到」的线索）。
const dirtyPart = dirty
  ? (mineRow ? '' : `未提交 ${dirty} 文件（含别的会话）`)
  : '';
// --selftest 用注入数据，不碰真仓库也不起审查
const wipPart = process.argv.includes('--selftest') ? '' : autoReviewWip();
const queuePart = [
  q.pending ? `排队待审 ${q.pending} 笔` : '队列空',
  q.dead ? `审失败 ${q.dead} 笔（看 .state/review-blocked.md）` : '',
].filter(Boolean).join('｜');

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({
    head: headSha,
    mine: mineSha || null,
    mineFrom: mineRef ? mineRef.from : null,
    covered: Boolean(mineRow),
    dirty,
    queue: q,
    last: rec,
  }, null, 2));
  process.exit(0);
}

function hhmmOf(at) {
  const t = new Date(at);
  return Number.isNaN(t.getTime()) ? String(at || '') : `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
}
const verdictText = (v) => {
  const verdict = String(v || '?').toUpperCase();
  return verdict === 'PASS'
    ? 'PASS（审过，没挑出缺陷）'
    : verdict === 'FAIL'
      ? 'FAIL（挑出缺陷，得修）'
      : verdict === 'NEED_HUMAN'
        ? 'NEED_HUMAN（审查器要人工确认，不等于有缺陷）'
        : verdict;
};
// 「当前 HEAD 是别人的」这句话得说清楚，否则人还是会以为回执说的是 HEAD。
const headNote = !headSha
  ? ''
  : headIsMine
    ? ''
    : `当前 HEAD ${headSha.slice(0, 7)} 不是我这笔${headRow ? `（它在账本里是 ${String(headRow.commit || '').slice(0, 7)} 的 ${String(headRow.verdict || '?').toUpperCase()}，属于别的会话，不计入本轮）` : '（也没进账本）'}`;

// 「待你定」：NEED_HUMAN 不等于有缺陷，但一股脑摊给人看会淹掉真问题。
// 现场（2026-12-22）：账本 45 条 NEED_HUMAN，其中 27 条零发现 —— 那 27 条按 gate 规则
// 本来就按通过记（审过了、没挑出毛病，只是审查器有几处没把握），根本不该进人的待办。
// 所以分两栏：要人拍板的（有具体发现）／不用管的（零发现），台面上只放前者的最后 2 条 ——
// 人的注意力只够看两条，列 18 条等于没列。
// 2026-12-23 加（会话间协调·用户原话「别的会话已经做完，这边还以为是个没处理的问题」）：
// 光靠「已处理账本 + claim」不够——别的会话修完了却忘了登记，账本里仍然是待办。
// 社区口径（SonarQube 关单、Dependabot 复查 alert、CodeQL 每次扫全量）都是同一招：
// **展示前拿当前 HEAD 再验一次**，发现所在文件在本笔之后又被改过，就标注「大概率已被后续提交动过」，
// 交给人一眼判断，而不是把陈年结论当成本轮新问题重做一遍。

// 审查 cd7a3d5 的建议（照做）：审查器有时给的是**本仓绝对路径**（D:/qq-bridge/scripts/x.mjs），
// 原来的写法一律 return 0，于是这种发现永远拿不到「后续已改 N 次」的提示，容易被当成新问题重做。
// 现在把本仓根前缀剥掉再查；仓外路径（如审查器自己的 D:/agent-data/...）仍然不判，那里 git log 查不到。


// 「文件:行」的短形态。审查 e588aade 的建议（照做）：这表达式原来在 humanPartOf / myDecisions /
// mySuggestions 三处各写一遍，抽成一处，改口径只改这里。
function whereOf(f) {
  return String(f.file || '?').replace(/^.*[\\/]/, '') + (f.line ? `:${f.line}` : '');
}

function humanPartOf() {
  const rows = all().filter((r) => String(r.verdict || '').toUpperCase() === 'NEED_HUMAN');
  if (!rows.length) return '';
  const matcher = MATCHER;
  // 每条发现先过一遍「已处理账本」：修完的、证伪的、被取代的都不该再占人的注意力。
  // 分级口径（2026-12-23）：只有「高」算待你定；中/低为非阻断发现，不进人的待办台面，
  // 留在 --open 详情里供后续会话顺手处理。
  const live = rows.map((r) => ({
    row: r,
    open: openHighOf(r.commit, r.findings),
  })).filter((x) => x.open.length);
  const quiet = rows.filter((r) => !Array.isArray(r.findings) || !r.findings.length).length;
  // 2026-12-23 加（会话间协调）：别的会话认领了（status=claimed，有 TTL）就不该再被当成本会话的活，
  // 现场就是「这边刚按账本重新查完，那边早改完提交了」——同一批活被做两遍。
  const claimedCount = live.reduce((n, { row, open }) => n + open.filter((f) => matcher.claim(row.commit, f)).length, 0);
  const claimedNote = claimedCount ? `｜别的会话正在弄 ${claimedCount} 条（claim，别重复做）` : '';
  // 2026-12-23 改（老大原话「做完的就不要再发给我了」）：以前这里会报「已处理 N 条从台面撤下」，
  // 等于每次回执都把已经做完的事又念一遍。已处理 = 不该再出现在回执里，只留在 --open 详情里。
  if (!live.length) {
    return `待你定 0 条${quiet ? `（${quiet} 条零发现，按通过记）` : ''}`;
  }
  // 2026-12-23 再压：原来每条还带 34 字正文，截出来全是半句（「…sendPrivate/sendGroup 在」），
  // 读了也不知道要干什么。现在只给「哪几处」，要正文跑 --open。位置本身就能定位。
  const top = live.slice(-2).map(({ row, open }) => whereOf(open[0] || {}));
  return `待你定 ${live.length} 条${claimedNote}｜最新：${top.join('、')}`;
}

// 2026-12-22 加（用户要求）：审查器回 NEED_HUMAN 时，把「这一笔要你定的具体事项」直接摊在回执里，
// 别只给一句「待你定 N 条 + 最新两条」——那两条还可能是别的会话的，本会话根本不知道自己该定什么。
// 只列本笔（mineRow）的发现，最多 5 条，每条给文件:行 + 严重度 + 一句影响，末尾给三选一的口令。
// 2026-12-24（审查 8e0a211d / 54b4c077 的建议，成立）：原来 humanPartOf / myDecisions /
// openSuggestions / 「本笔未处理的发现」各自 makeMatcher() 一次，等于把同一份 resolved.jsonl
// 读四遍、解析四遍；更要紧的是四处的「是否已处理」判定来自四个实例，永远无法保证同源。
// 现在模块级建一个，全用它。
const MATCHER = makeMatcher();

// 审查 45081f2 的建议（照做）：「未被 resolved 且严重度=高」是「这条发现要不要进人的台面」的
// 唯一判据。原来 humanPartOf 与 myDecisions 各写一遍同样的 filter —— 两次口径一旦分叉（比如
// 某处忘加 resolved 判定），同一份审查账会在两块回执里给出互相矛盾的结论，而且看不出来。
// 抽成一处，改判据只改这里。
function openHighOf(commit, findings) {
  return (Array.isArray(findings) ? findings : [])
    .filter((f) => !MATCHER.resolved(commit, f) && f.severity === '高');
}

function myDecisions(row) {
  // 只摊「高」给人定；中/低是非阻断待办，不进这块三选一口令。
  const list = openHighOf(row.commit, row.findings);
  if (!list.length) return '';
  const items = list.slice(0, 5).map((f, i) => {
    const where = whereOf(f);
    const sev = f.severity ? `[${f.severity}]` : '';
    const what = String(f.impact || f.trigger || '').replace(/\s+/g, ' ').slice(0, 60);
    return `${i + 1}) ${where}${sev} ${what}`;
  });
  const more = list.length > 5 ? `（另有 ${list.length - 5} 条同类，先说这 5 条）` : '';
  // 2026-12-23 改（老大原话「核实后确实有收益的，就让他们做一下，不要每次都要人工核」）：
  // 以前是要人回「1 改／2 不改／3 放着」，等于每条发现都排队等人。现在默认自办：
  // 能复现且修法唯一 → 直接改并登记 fixed；涉及取舍/改规则/删数据 → 才回到人这里。
  return ['', '【本笔要你定】', ...items, more, '我先核实：能复现且修法唯一就直接改并登记；涉及取舍、改规则、删数据的才列出来问你。'].filter(Boolean).join('\n');
}

// 2026-12-23 加（老大要求）：审查器除了挑错，还要能提「更好的实现方式」（suggestions）。
// 与 findings 严格分家：不进 verdict、不影响通过与否，所以单独一栏并明写「不影响通过」，
// 免得被当成新的拦路条件——一旦它能让 gate 变红，这套机制当天就会被所有人绕开。
//
// 2026-12-23 再改（老大原话「审查器给优化建议，会话根本懒得做」）：
// 第一版只显示「产生这条建议的那一笔」，下一笔回执里它彻底消失 —— 看不见就等于不用做，
// 所以 2 条建议 0 条被动手。现在改成：本笔的展开列，**外加跨所有笔的累计未处理数**，
// 没做的建议每次回执都重新露头；做完/明确不做就登记进 resolved.jsonl（复用 findings 那套台账），
// 登记过的才从累计里减掉。仍然不影响任何判定。
function openSuggestions(m) {
  // 2026-12-24（审查 54b4c077 / 8e0a211d，成立）：收集 + 去重逻辑搬到 lib 里，与
  // mark-resolved --suggestions 共用一份 —— 两个入口报的数必须同源，否则人看到对不上就不信。
  return collectOpenSuggestions(all(), m).open;
}

// 2026-12-23 加（老大原话「哪个会话提的方案，回执的建议就由哪个会话去做完」）：
// 账本是全仓共用的，建议以前只有 commit 没有归属，于是每条建议在每个会话里都能看见 ——
// 看着像「大家的」，实际谁都不认领。现在按 sid 分账：
//   · 有 sid 且等于本会话 → 展开给本会话（本笔的 + 本会话别的笔留下的都算）；
//   · 有 sid 但不是本会话 → 只在累计数里报一句「别的会话还有 N 条」，不展开、不催你；
//   · 没 sid（2026-12-23 之前的老账本行）→ 当公共建议照旧展开，别让历史建议凭空消失。
function mySuggestions(main, mySid) {
  const openAll = openSuggestions(MATCHER);
  if (!openAll.length) return '';
  // 审查 a613510 的建议（照做）：原来 isOpen 又对同一条调一次 m.resolved，而 openAll 已经算过一遍。
  // 直接用 openAll 的集合做本笔过滤，一次遍历够用（all() 读的是全账本，别读两遍）。
  const keyOf = (commit, s) => `${String(commit || '')}|${String(s.file || '')}|${String(s.line ?? '')}`;
  const openKeys = new Set(openAll.map((x) => keyOf(x.commit, x.s)));
  const sid = String(mySid || '');
  // 2026-12-24 改（口径纠正）：原来 `unowned` 把「没有 sid 的老账」也算进本会话，于是
  // 「本会话累计 67 条 / 收中以上还剩 27」里绝大多数根本不是本会话的活——数字虚高，
  // 看着像永远清不完，也盖住了真正该做的几条。现在三档分开：本会话 / 别会话 / 无主。
  // 2026-12-24 改（审查建议 93b146b，收低）：原来对 openAll 连做三遍 filter（others / orphan /
  // mineOlder），每遍都要重判同样的 sid；改成先一次遍历分好三组，后面只读分组结果。
  const { mineGroup, orphanGroup, othersCount } = (() => {
    const mineGroup = [];
    const orphanGroup = [];
    let othersCount = 0;
    for (const x of openAll) {
      if (!x.sid || !sid) orphanGroup.push(x);
      else if (String(x.sid) === sid) mineGroup.push(x);
      else othersCount += 1;
    }
    return { mineGroup, orphanGroup, othersCount };
  })();
  const orphanCount = orphanGroup.length;
  // 本会话该做的：本笔的（按 openKeys 判没登记）+ 本会话别的笔留下的
  // main 允许为空（2026-12-23 修：分支②「这笔还没结论」时也要出建议栏——提交后立刻跑回执，
  // 审查还在排队是常态，那时以前整个建议栏都不打印，于是「建议没人做」成了必然）。
  const mainSuggestions = main && Array.isArray(main.suggestions) ? main.suggestions : [];
  const mineOfThisCommit = mainSuggestions
    .filter((s) => openKeys.has(keyOf(main.commit, s)));
  const mineKeys = new Set(mineOfThisCommit.map((s) => keyOf(main.commit, s)));
  const mineOlder = mineGroup.filter((x) => !(String(x.commit || '') === String((main && main.commit) || '')
    && mineKeys.has(keyOf(x.commit, x.s))));
  // 2026-12-23 改（老大原话「你看审查回执多长」）：3 条 → 2 条，正文 60 → 48 字。
  // 宁可少列一条让人去 --suggestions 看全，也别把三条都截成「（class MockDate extends Da」这种半句 ——
  // 看不全的建议等于没给，还白占三行。
  // 2026-12-24 加（老大原话「回执不自动知道已修，这个缺口补一下」）：
  // 现状缺口是「建议/发现要人手动跑 mark-resolved 才算处理」，修完代码没人登记，回执就继续催——
  // 于是看着像「这活永远没人做」。这里不替人拍板标 fixed（误标 fixed 会让审查台账失去可信度），
  // 只做确定性提示：拿账本自己的 files 字段对账，看这条建议**提出之后**该文件被改过几次。
  // 有改动就在行尾标 `［之后改过×N］`，人一眼知道「可能已修，核实后登记」。
  // 纯账本计算（不调 git），所以不慢也不会被运行态影响。
  const editedSince = (x) => {
    const f = String((x && x.s && x.s.file) || '').replace(/^.*[\\/]/, '');
    if (!f) return 0;
    const t0 = Date.parse((x && x.at) || '') || 0;
    return all().filter((r) => (Date.parse(r.at || '') || 0) > t0
      && Array.isArray(r.files) && r.files.some((p) => String(p).replace(/^.*[\\/]/, '') === f)).length;
  };
  const pool = [
    ...mineOfThisCommit.map((s) => ({ s, at: (main && main.at) || '' })),
    ...mineOlder,
  ];
  // 2026-12-24 改（老大原话「可选改进你都看着做，不要每次都问我」+「回执太长」）：
  // 原来 slice(0,2) 按账本顺序取最老两条，不看 s.reward —— 69 条积压里绝大多数是「收低」，
  // 于是每轮换两条没价值的露脸、登记一条就冒一条。现在只展开「收中/收高」，收低折叠成一句计数。
  const { picks, worthy, low, remain } = pickWorthySuggestions(pool, 2);
  const items = picks.map((x, i) => {
    const s = x.s;
    const where = whereOf(s);
    // kind 几乎全是 robustness，写出来只是占位；留耗/收两档就能判断值不值得做。
    const tag = `耗${s.effort || '?'}/收${s.reward || '?'}`;
    // 切在第一个标点处，保住一句完整的话；只有整句都超 44 字才硬截并加 …
    const raw = String(s.what || s.why || '').replace(/\s+/g, ' ').trim();
    const m = raw.match(/^(.{8,58}?)[，。；、]/);
    const what = m ? m[1] : (raw.length > 56 ? raw.slice(0, 56) + '…' : raw);
    const touched = editedSince(x);
    return `${i + 1}) ${where}［${tag}］${what}${touched ? `［之后改过×${touched}，核实后登记］` : ''}`;
  });
  // 审查 a5c5575 的建议（照做）：这串里同一个累计数原来被打三遍（head 里一次、olderNote 一次、
  // 末尾收口一次）。2026-12-23 再合：head 和 tail 并成一行小标题，省一行版面。
  const mineAll = pool.length;
  const othersNote = othersCount ? `｜别会话 ${othersCount} 条` : '';
  const orphanNote = orphanCount ? `｜无主 ${orphanCount} 条（老提交没记 sid）` : '';
  // 2026-12-24 改（审查建议 a2a4c62，收低）：收低不再是「做不做都不影响」——建议闸的降额
  // 棘轮把收低也计进「每笔至少消 1 条」，所以这里不能再说它无所谓，改成说清它会攒成配额。
  const lowNote = low ? `｜另 ${low} 条收低折叠（也计入每笔至少消 1 条的配额，看全跑 node scripts\\mark-resolved.mjs --suggestions）` : '';
  // 露出来的只有 2 条，但「收中以上还剩多少」必须给分母，否则看着像总共就 2 条。
  const moreWorthy = remain > 0 ? `，收中以上还剩 ${remain}` : '';
  const head = worthy
    ? `【可选改进 ${picks.length} 条·不影响通过｜本会话累计 ${mineAll}${moreWorthy}${lowNote}${orphanNote}${othersNote}】`
    : `【可选改进｜本会话累计 ${mineAll} 条全是收低（也计入每笔至少消 1 条的配额），不影响通过${orphanNote}${othersNote}】`;
  return ['', head, ...items].filter(Boolean).join('\n');
}

if (!rec) {
  console.log(`审查回执｜还没有任何审查记录（账本 ${LOG} 是空的）｜${dirtyPart}${wipPart ? '｜' + wipPart : ''}`);
  process.exit(0);
}

// ① 认不出「我这一笔」：就明说本轮没审过，别拿任何人（包括 HEAD）的结论顶。
if (!mineRef) {
  const histSha = String(rec.commit || '').slice(0, 7);
  const hist = histSha
    ? `账本最近一条是 ${histSha} 的 ${verdictText(rec.verdict).split('（')[0]}（${hhmmOf(rec.at)}，属于别的会话/更早的提交）`
    : '账本里还没有可对应的提交';
  console.log([
    '审查回执',
    '本轮还没有已审的提交（查不到本机 commit-own 记下的我这一笔；要精确对号请用 --sha=）',
    hist,
    headNote,
    humanPartOf(),
    queuePart,
    tokenPart,
    dirty ? `全树未提交 ${dirty} 个文件（都没审）` : '工作树干净',
  ].filter(Boolean).join('｜'));
  process.exit(0);
}

// ② 有我这笔、但账本还没有结论：说「这笔还没结论」，别装成审过。
if (!mineRow) {
  console.log([
    '审查回执',
    `我这一笔 ${mineSha.slice(0, 7)} 还没有审查结论（账本里查不到）`,
    mineRef.from === 'own-log' ? `依据：commit-own 在 ${hhmmOf(mineRef.at)} 记下的提交${mineRef.sidMatched ? '' : '（**会话没对上，可能不是你这一笔**）'}` : '',
    headIsMine ? '' : headNote,
    q.pending ? `排队待审 ${q.pending} 笔` : '队列空（这笔还没排上，先跑 queue.mjs add 再 work）',
    tokenPart,
    dirtyPart,
  wipPart,
  ].filter(Boolean).join('｜'));
  // 2026-12-23 修：建议栏以前只在「这笔已有结论」时才打印，而提交后立刻看回执时审查大多还在排队，
  // 于是最需要看见建议的时刻恰好一条都不显示。现在没结论也出栏（main 传 null，只列本会话存量）。
  { const sg = mySuggestions(null, mySid); if (sg) console.log(sg); }
  process.exit(0);
}
// ③ 正常出回执：结论一定来自「我这一笔」，HEAD 只是附注。
const main = mineRow;
const n = Array.isArray(main.findings) ? main.findings.length : 0;
// 「本笔 N 条缺陷」里已经修掉的不再重复喊（否则照抄账本，人以为没修）。
// 仅中低的是非阻断待办，不叫缺陷，免得回执把人吓到。
const nOpenList = Array.isArray(main.findings)
  ? main.findings.filter((f) => !MATCHER.resolved(main.commit, f))
  : [];
const nOpen = nOpenList.length;
// 待办分类只看未处理项：已处理的高不该再把本笔顶成「缺陷」（1 条已处理高 + 3 条未处理中 → 仍叫中低待办）。
const highOpen = nOpenList.filter((f) => f.severity === '高').length;
const nKind = highOpen ? '缺陷' : '中低待办（非阻断）';
const nNote = n && nOpen !== n ? `${n} 条${nKind}（已处理 ${n - nOpen}）` : (n ? `${n} 条${nKind}` : '');
const sha = String(main.commit || '').slice(0, 7);
// 2026-12-23 再压（老大两次嫌长）：PASS 且零发现时，「（审过，没挑出缺陷）」「0 条缺陷」「（我这一笔）」
// 三处都在说同一件事——没毛病。合成一行短句，只留 verdict 词 + 提交号 + 耗时。
console.log([
  '审查回执',
  n ? `${String(main.verdict || '').toUpperCase()} · ${nNote}` : String(main.verdict || '').toUpperCase(),
  sha,
  `${Math.round(Number(main.secs) || 0)}s`,
  hhmmOf(main.at),
  // 2026-12-24 改（老大原话「为什么每轮会话任务总是会带着别人的回执回来」）：
  // 原来显式给了 --sha 也照打「HEAD=xxx（别人的）」——号都不是它了，纯噪音。只有「没给号、
  // 结论可能是拿 HEAD 顶的」那种情形才需要这行警示，现在只在没给号时出。
  !argvSha && !headIsMine ? (headSha ? `HEAD=${headSha.slice(0, 7)}（别人的）` : '') : '',
  // 审查 f8115507 的发现②（照做）：瘦身时把「会话没对上」这条警示一起删了，
  // 结果可能贴上别的会话的结论还一声不响。用三个字保住这个信号，不占版面。
  mineRef.from === 'own-log' && !mineRef.sidMatched ? 'sid没对上' : '',
  `模型 ${main.model || '?'}/${main.account || '?'}`,
].filter(Boolean).join('｜'));
// 2026-12-23 改（老大原话「这一大秃噜」）：一条 445 字的串谁也读不下去。
// 现在按「结论 / 要你动的 / 环境统计」拆三行，该动的浮上来，统计沉下去。
// 行2：要你动的（待你定的发现 + 最新两条），行3：环境统计。
{ const h = humanPartOf(); if (h) console.log(h); }
const today = todayStats();
const todayPart = `今日问题 ${today.findings} 条${today.suggestions ? `（建议 ${today.suggestions}）` : ''}`;
const queueLine = [queuePart, todayPart, tokenPart, dirtyPart, wipPart].filter(Boolean).join('｜');
if (queueLine) console.log(queueLine);
// NEED_HUMAN / FAIL 且本笔有「高」风险发现时，把决定项另起一块摊开（用户要求：带回所属会话）。
// 仅中/低的非阻断发现不摊口令，归到建议/待办区，不打扰人。
const highFindings = Array.isArray(main.findings)
  ? main.findings.filter((f) => f.severity === '高') : [];
if ((String(main.verdict || '').toUpperCase() === 'NEED_HUMAN'
  || String(main.verdict || '').toUpperCase() === 'FAIL')
  && highFindings.length) {
  console.log(myDecisions(main));
}
// 可选改进与 verdict 无关，必须在上面那个 if **之外**：最常见的场景恰恰是「PASS + 2 条建议」，
// 塞进 NEED_HUMAN/FAIL 分支里等于这种场景永远看不到（审查 e588aade 抓到的真 bug）。
{ const sg = mySuggestions(main, mySid); if (sg) console.log(sg); }




