#!/usr/bin/env node
/**
 * suggestion-gate.mjs —— 审查挑出的「收中/收高」建议不许无声无息烂在账本里。
 *
 * 用户口径（2026-12-24）：「就写进审查器相关的闸不就好了，不做不让它通过。」
 * 背景：这些建议原来只写在回执里，是软约束；实测台账积压 70+ 条，登记一条冒一条，
 * 会话照样提交、照样收工。规则写进提示词不管用，所以做成确定性闸挂进 pre-commit 第 ㉙ 道。
 *
 * 判据（四道收窄，缺一条就会误拦别人或卡死自己）：
 *   1. 只管自己名下：state/own-commits.jsonl 里 sid == 本会话 sid 的提交。
 *      sid 取 lib-session-id.mjs（对话级优先 conv:<id>，取不到才退回宿主级 host:<pid>）；认不出就**跳过并明说**，绝不假拦。
 *   2. 只管没处理的：走 lib-review-resolved 的 collectOpenSuggestions（已族去重、已扣登记过的）。
 *   3. 只管收中/收高：收低做了也白做，不进闸（否则又变成「每轮被没价值的建议拦住」）。
 *   4. 存量冻结：docs/suggestion-baseline.json 记基线，只拦之后新增的（棘轮）。
 *      登记某条后它不再出现在 open 里，基线项自然失效 —— 基线只减不增，不会变成豁免池。
 *   5. 降额棘轮（2026-12-24 补）：冻结只拦「以后」不管「以前」，13 条进基线就等于豁免。
 *      所以本会话段里还有未消的冻结项时，每笔提交至少消 1 条（登记三出口之一即算），
 *      记账放 state/suggestion-gate-state/<sid>.json（一会话一文件）并带上 HEAD —— 同一笔重复
 *      预检不重复收税，只有上一笔真落地、HEAD 变了才要求再消一条。写盘失败只警告放行。
 *      **计数含收低**（老大原话「低收益的就不值得做吗」）：收低不进拦截判据（新冒的收低不堵人），
 *      但算进「至少消 1 条」的配额，否则收低永远折叠、永远没人清，等于换个名字继续豁免。
 *
 * 出口（三选一，**都不要求你真改代码**）：
 *   node scripts/mark-resolved.mjs --sha=<出处提交> --file=<文件> --line=<行> --status=fixed --note="…"
 *   node scripts/mark-resolved.mjs … --status=wontfix --note="<收益为负 / 不划算 / 与当前设计冲突>"
 *   node scripts/mark-resolved.mjs … --status=false-positive --note="<为什么是误报>"
 * 老大的口径（2026-12-24）：「这个优化建议如果确认收益为负或者误报的话，就不要强制作。」
 * 所以闸拦的**不是「没改代码」**，而是「既没改、也没留一句为什么不做」——
 * 判据只要求「有个结论」，绝不替人拍板去做负收益的改动。
 *
 * 用法：
 *   node scripts/suggestion-gate.mjs                # 闸模式（pre-commit 调它）
 *   node scripts/suggestion-gate.mjs --json         # 机器可读
 *   node scripts/suggestion-gate.mjs --update-baseline   # 把「当前名下收中/收高」全部冻结进基线
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeMatcher, collectOpenSuggestions, rankReward } from './lib-review-resolved.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};

const REPO = path.resolve(opt('repo', ROOT));
const HOME = path.resolve(opt('home', 'D:/agent-data/mcp-review'));
const BASELINE = path.resolve(opt('baseline', path.join(REPO, 'docs', 'suggestion-baseline.json')));

function readJsonl(p) {
  try {
    return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; }
}

function readJson(p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return dflt; }
}

const base = (p) => String(p || '').replace(/\\/g, '/').split('/').pop();
const firstNum = (v) => {
  const m = String(v ?? '').match(/\d+/);
  return m ? m[0] : String(v ?? '');
};
/** 建议的身份：出处提交前 7 位 + 文件名 + 行号首个数字。与 lib 的 covers() 口径对齐 */
const keyOf = (o) => `${String(o.commit || '').slice(0, 7)}|${base(o.s?.file)}|${firstNum(o.s?.line)}`;

async function currentSid() {
  const given = opt('sid', '') || String(process.env.QQ_BRIDGE_SID || '');
  if (given) return given;
  try {
    const { sessionIdSync } = await import('./lib-session-id.mjs');
    return sessionIdSync().sid || '';
  } catch { return ''; }
}

const sid = await currentSid();
const own = readJsonl(path.join(REPO, 'state', 'own-commits.jsonl'));
const reviews = readJsonl(path.join(HOME, 'reviews-handoff.jsonl'));
// ── 基线：v2 按 sid 分段（v1 单 sid 兼容）──────────────────────────────────
// 2026-12-24 改 v2 的原因：v1 只有一份「sid + keys」，谁跑 --update-baseline 就把别人那段
// 整个覆盖掉 —— 于是别的会话第一次提交必然被闸拦，它们各自重建又互相踩。现在一段一个会话，
// 互不覆盖；而且某个会话第一次跑时自动给它建段（棘轮起点），不用谁记得先跑 --update-baseline。
function readBaseline() {
  const raw = readJson(BASELINE, null);
  if (!raw) {
    // 2026-12-24 修（审查 2d681bd 缺陷）：文件存在却解不出 JSON ≠ 首次运行。以前两者都回落
    // 空基线，接着 writeSid 一写，别的会话已冻结的段就被整段抹掉（它们的棘轮豁免凭空消失）。
    // 现在把「文件在、内容非空、但解析失败」单独标成 broken，写回前拒绝覆盖。
    let broken = false;
    try { broken = fs.existsSync(BASELINE) && fs.readFileSync(BASELINE, 'utf8').trim().length > 0; } catch { broken = true; }
    return { v2: {}, legacy: null, broken };
  }
  if (Array.isArray(raw.keys)) return { v2: {}, legacy: raw }; // v1：{ sid, keys[] }
  return { v2: raw.sids && typeof raw.sids === 'object' ? raw.sids : {}, legacy: null };
}
function keysFor(state, s) {
  if (state.v2[s]) return { keys: Array.isArray(state.v2[s].keys) ? state.v2[s].keys : [], present: true };
  if (state.legacy && String(state.legacy.sid || '') === String(s)) {
    return { keys: Array.isArray(state.legacy.keys) ? state.legacy.keys : [], present: true };
  }
  return { keys: [], present: false };
}
// 2026-12-24 改（审查建议 424778e，收低）：原来 writeSid 里自己再读一遍基线，读两次容易
// 拿到的不是同一份快照；改成由调用方把已读好的 state 传进来（不传才回落自读）。
function writeSid(s, keys, known = null) {
  // 坏基线由调用方（顶层 bstate.broken 那一处）提前 exit(1) 拦住；本函数只接受已校验过的
  // state，不再重复判断一次（审查建议 a6e720d:115：两处判同一件事，读代码时容易以为漏了一层）。
  const state = known || readBaseline();
  const sids = { ...state.v2 };
  if (state.legacy && state.legacy.sid) {
    sids[String(state.legacy.sid)] = { at: state.legacy.at || null, keys: Array.isArray(state.legacy.keys) ? state.legacy.keys : [] };
  }
  sids[String(s)] = { at: new Date().toISOString(), keys };
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
  fs.writeFileSync(BASELINE, `${JSON.stringify({
    version: 2,
    note: '建议闸基线（棘轮，按会话 sid 分段）：每段只记「该会话首次上线闸时就已存在」的收中/收高建议；新出现的必须做掉或登记结论，登记后本项自动失效。',
    sids,
  }, null, 2)}\n`, 'utf8');
}
const bstate = readBaseline();
// 基线坏了先喊停：读出来当空段会让已冻结的棘轮项全部失效（等于放行），写回去又会抹掉别人的段
// （丢数据）。两头都不能忍，所以解析失败时直接报错让人来修，别猜。
if (bstate.broken) {
  console.error(`[suggestion-gate] 基线文件存在但解不出 JSON，先修好或删掉它再跑：${BASELINE}`);
  process.exit(1);
}
const { keys: frozenKeys, present: sidPresent } = keysFor(bstate, sid);
const frozen = new Set(frozenKeys);

// 归属：sid 认不出就不判（宁可说认不出，也不拦别人的活）
if (!sid) {
  console.log('[suggestion-gate] 认不出本会话 sid，跳过（不假拦）');
  process.exit(0);
}
// CI / 新克隆：没有本机账本就无从判断
if (!own.length || !reviews.length) {
  console.log('[suggestion-gate] 没有本机账本（own-commits / reviews-handoff），跳过');
  process.exit(0);
}

const mineShas = new Set(
  own.filter((r) => String(r.sid || '') === String(sid)).map((r) => String(r.sha || r.short || '').slice(0, 7)),
);
const { open } = collectOpenSuggestions(reviews, makeMatcher(path.join(HOME, 'resolved.jsonl')));
// 2026-12-24 化简（审查建议 e59299b:188）：mineAll 与 mineWorthy 原来各对 open 过滤一遍，
// 前缀条件（mineShas 命中）完全相同；先取「名下全部」，worthy 从它里面再筛，两处口径不会再漂。
const mineAll = open.filter((o) => mineShas.has(String(o.commit || '').slice(0, 7)));
const mineWorthy = mineAll.filter((o) => rankReward(o.s?.reward) <= 1);

// 2026-12-24 加（审查建议 424778e，收低）：两处都要「当前次名下 worthy 的 key 集合」，
// 原来各算一遍；提上来算一次，顺带让两处口径不可能再漂。
const curKeys = new Set(mineWorthy.map(keyOf));

if (has('--update-baseline')) {
  // 棘轮：新基线 = 现有基线 ∩ 仍然 open 的（登记掉的自然消失）∪ 当前全部 worthy
  // 2026-12-24 化简（审查建议 e59299b:140）：(frozen ∩ curKeys) ∪ curKeys 恒等于 curKeys
  // （交集的每一项本来就在 curKeys 里），外层那圈展开+去重是空转。直接写 curKeys，
  // 语义正是注释那句「仍 open 的 ∪ 当前全部 worthy」。
  const next = [...curKeys].sort();
  // 2026-12-24 补：没有可冻结项时别写空段。写进去等于把该会话已冻结的棘轮键清空（账全免），
  // 与「棘轮只该咬得更紧」的方向相反。
  if (!next.length) {
    console.error('[suggestion-gate] 当前没有收中/收高可冻结项，基线不更新（避免把已有棘轮键清空）');
    process.exit(0);
  }
  writeSid(sid, next, bstate);
  console.log(`[suggestion-gate] 基线已更新（sid=${sid}）：${next.length} 项 → ${BASELINE}`);
  process.exit(0);
}

// 首次自愈：这个 sid 在基线里还没有段 → 把当前快照冻成起点，并留一行痕。
// 与 --update-baseline 同义，只是不用谁记得先跑；第二次起就只拦新增（棘轮真的会咬人）。
// 不给空清单写盘：名下本来就没有 worthy 的会话，不必在基线里留一段空壳。
if (!sidPresent && mineWorthy.length) {
  const keys = [...curKeys].sort();
  writeSid(sid, keys, bstate);
  console.log(`[suggestion-gate] 本会话首次建基线：冻结 ${keys.length} 条收中/收高当起点（棘轮，此后只拦新增）→ ${BASELINE}`);
  process.exit(0);
}

const fresh = mineWorthy.filter((o) => !frozen.has(keyOf(o)));

// ── 降额棘轮（2026-12-24 老大批的「口径 A」）────────────────────────────────
// 冻结只拦「以后」，不管「以前」：那 13 条一旦进基线就永远不会咬人，等于把账从"待办"变成
// "已豁免"。降额把「清账」也做成机械判据 —— 本会话段里还有未消的冻结项时，**每笔提交至少
// 要消掉 1 条**（登记 fixed / wontfix / false-positive 三选一都算），否则拦。
// 记分放 state/（gitignore，不进库、不脏工作树）；写不进去就只警告放行，绝不因为记账失败堵人。
// 2026-12-24 改（审查建议 9fb3866，收中）：原来是「单文件 + 按 sid 读-改-写」——两个会话同时跑会
// 互相覆盖对方那一段。改成**一个会话一个文件** state/suggestion-gate-state/<sid>.json，各写各的，
// 没有任何跨会话合并，读改写窗口消失。
const STATE_DIR = path.join(REPO, 'state', 'suggestion-gate-state');
const STATE_FILE = path.join(STATE_DIR, `${String(sid || 'unknown').replace(/[^\w.-]/g, '_')}.json`);
const st = readJson(STATE_FILE, {}) || {};
const pendingBefore = Number(st.pending);
// 同一笔的重复预检不该重复收税：手工跑一次、钩子里再跑一次，HEAD 都还是父提交。
// 所以记账带上 head —— 只有「上一笔已落地、HEAD 变了」才算新的一笔，才要求再消 1 条。
const HEAD = (() => {
  const given = opt('head', '');
  if (given) return given;
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8', windowsHide: true }).trim(); } catch { return ''; }
})();
const tracked = Number.isFinite(pendingBefore) && !!st.head;
const sameRound = !!HEAD && String(st.head || '') === HEAD;
// 2026-12-24 补（老大原话「低收益的就不值得做吗？照你这样做低收益的改进就完全忽视了」）：
// 棘轮原来只数收中/收高，收低在回执里永远折叠、在闸里永远不算，等于换个名字继续豁免。
// 现在棘轮数「本会话名下**全部**仍 open 的建议」：收低不进拦截判据（新冒的收低照样不堵人），
// 但计入「每笔至少消 1 条」的配额——消的是收低也算数，攒不到清零就一直要交。
// 2026-12-24 补（老大原话「闸要把存量也咬住」「低收益的就不值得做吗」）：
// 存量里那 44 条无主建议（老提交没记 sid）没有名分，按 sid 归属永远排不到任何人头上 → 谁也不做，
// 回执里天天挂着「无主 N 条」却没人被要求处理。补一条「触达即负责」：本笔暂存区改了哪个文件，
// 这个文件上还没结论的历史建议（含无主的）就并进本笔配额池 —— 不新增任何拦截条件，
// 只是让「每笔至少消 1 条」的棘轮有东西可咬，改到哪儿清到哪儿。
const staged = (() => {
  const given = opt('staged', '');   // 测试/人工复核可注入；正常由隔离索引现算
  if (given) return given.split(',').map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean);
  try {
    return execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
      cwd: REPO, encoding: 'utf8', windowsHide: true,
    }).split('\n').map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean);
  } catch { return []; }
})();
const stagedSet = new Set(staged);
const touchedOpen = stagedSet.size
  ? open.filter((o) => {
    const f = String(o.s?.file || '').replace(/\\/g, '/');
    return !!f && stagedSet.has(f) && !mineShas.has(String(o.commit || '').slice(0, 7));
  })
  : [];
// 去重：同一条建议可能既在名下又被触达命中（合并后按 key 唯一）
// 2026-12-24 改（审查建议 eed2679:239）：key 顺手存进 quotaKeys，下面判冻结直接复用，
// 不再对同一条建议重算一遍 keyOf。
const quotaKeys = new Map();
const quotaPool = (() => {
  const seen = new Set();
  const out = [];
  for (const o of mineAll.concat(touchedOpen)) {
    const k = keyOf(o);
    if (seen.has(k)) continue;
    seen.add(k);
    quotaKeys.set(o, k);
    out.push(o);
  }
  return out;
})();
// 名下项按原口径（收中以上一律数；收低只数已冻结的，新冒的收低不堵人）；
// 触达带出来的历史存量无条件计入 —— 它们本来就是"已经挂在账上没人做"的，没有"新增"可言。
const frozenOpen = quotaPool.filter((o) => {
  if (!mineShas.has(String(o.commit || '').slice(0, 7))) return true;
  return rankReward(o.s?.reward) > 1 ? true : frozen.has(quotaKeys.get(o));
});

if (!fresh.length) {
  const left = frozenOpen.length;
  if (tracked && !sameRound && pendingBefore > 0 && left >= pendingBefore) {
    if (!has('--json')) {
      const fromTouch = frozenOpen.filter((o) => !mineShas.has(String(o.commit || '').slice(0, 7))).length;
      console.error(`✘ 闸失败：本笔要消的还有 ${left} 条建议没动（降额棘轮：每笔至少消 1 条，收低也算${fromTouch ? `；其中 ${fromTouch} 条是本笔改到的文件上的历史建议` : ''}）`);
      for (const it of frozenOpen.slice(0, 3)) {
        console.error(`  · ${String(it.commit).slice(0, 7)}  ${it.s?.file}:${it.s?.line} ［收${it.s?.reward}］${String(it.s?.what || '').slice(0, 80)}`);
      }
      if (left > 3) console.error(`  …另有 ${left - 3} 条，跑 node scripts/mark-resolved.mjs --suggestions 看全`);
      console.error('  消一条的写法（改了 / 判定不做 / 判定误报，三选一都算）：');
      console.error('    node scripts/mark-resolved.mjs --sha=<出处提交> --file=<文件> --line=<行> --status=fixed|wontfix|false-positive --note="…"');
      // 2026-12-24 补（今天同一形状被拦三次的根因）：--line 不是代码行号，匹配器取的是
      // **上面那行列出的原文里第一个数字**。例如列出 `privacy-scan.mjs:const x = 15000;`
      // 就要填 --line=15000，填真实行号 350 永远匹配不上，登记了也不减账。
      console.error('    注：--line 要填上面某一行里出现的第一个数字（如 `…:const x = 15000;` 就填 15000），填代码行号不会被认。');
    }
    process.exit(1);
  }
  // 记账：首次跑只记起点不收税（否则上线第一笔就被自己堵死）；之后每次把剩余数写回。
  let noted = '';
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, `${JSON.stringify({ pending: left, head: HEAD, at: new Date().toISOString() }, null, 2)}\n`, 'utf8');
    noted = sameRound ? '（本笔已记过账，不重复收税）'
      : tracked && pendingBefore > left ? `（本笔消了 ${pendingBefore - left} 条）` : '（记账）';
  } catch { noted = '（记账写不进去，只提示不拦）'; }
  if (!has('--json')) {
    console.log(`[suggestion-gate] ✓ 名下 ${mineAll.length} 条建议（收中以上 ${mineWorthy.length}）都在账上；本笔改到的文件带出 ${touchedOpen.length} 条历史建议；降额棘轮还剩 ${left} 条${noted}`);
  }
  const out0 = {
    sid,
    mineCommits: mineShas.size,
    all: mineAll.length,
    worthy: mineWorthy.length,
    touched: touchedOpen.length,
    frozen: left,
    fresh: 0,
    pending: left,
    // --json 也要能看见「还欠哪几条」，否则只剩一个数字，没法判断该先消谁（2026-12-24 补）。
    items: frozenOpen.slice(0, 10).map((o) => ({ commit: String(o.commit || '').slice(0, 7), file: o.s?.file, line: o.s?.line, reward: o.s?.reward, what: String(o.s?.what || '').slice(0, 70) })),
  };
  if (has('--json')) console.log(JSON.stringify(out0, null, 2));
  process.exit(0);
}
const out = {
  sid,
  mineCommits: mineShas.size,
  all: mineAll.length,
  worthy: mineWorthy.length,
  frozen: mineWorthy.length - fresh.length,
  fresh: fresh.length,
  items: fresh.slice(0, 5).map((o) => ({ commit: String(o.commit || '').slice(0, 7), file: o.s?.file, line: o.s?.line, reward: o.s?.reward, what: String(o.s?.what || o.s?.why || '').slice(0, 90) })),
};
if (has('--json')) console.log(JSON.stringify(out, null, 2));

if (!has('--json')) {
  console.error(`✘ 闸失败：本会话名下有 ${fresh.length} 条「收中/收高」建议既没做也没登记（存量 ${out.frozen} 条已冻结，不计）`);
  for (const it of out.items) {
    console.error(`  · ${it.commit}  ${it.file}:${it.line} ［收${it.reward}］${it.what}`);
  }
  if (fresh.length > out.items.length) console.error(`  …另有 ${fresh.length - out.items.length} 条，跑 node scripts/mark-resolved.mjs --suggestions 看全`);
  console.error('  出口三选一（都不要求你真改代码，只要有个结论）：');
  console.error('    --status=fixed          做了');
  console.error('    --status=wontfix        收益为负 / 不划算 / 与当前设计冲突');
  console.error('    --status=false-positive 误报');
  console.error('  例：node scripts/mark-resolved.mjs --sha=<出处提交> --file=<文件> --line=<行> --status=false-positive --note="为什么是误报"');
}
process.exit(1);
