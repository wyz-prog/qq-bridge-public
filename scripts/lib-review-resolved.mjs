// 「这条发现已经处理过了」的账本读写。给 review-receipt.mjs 与 mark-resolved.mjs 共用。
//
// 为什么需要：审查器的账本是**只追加**的历史，一笔提交被审出 2 条，人修完之后账本里那 2 条
// 还在原地不动 —— 回执每次照样报「待你定 26 条」，其中已经修掉、已经证伪的都混在里面。
// 人看到「已修的东西还在待办里」就不再信这张表了（2026-12-23 现场）。
//
// 口径：不改账本（历史不许篡改），另起一本 resolved.jsonl 记「某条发现被怎么处理了」，
// 回执在**展示层**做减法。这样任何一条结论都能追溯回原账本行，也不会有人靠删账本"修绿"。
import fs from 'node:fs';
import path from 'node:path';

export const RESOLVED_FILE = path.join(
  process.env.REVIEW_HOME || '/srv/\agent-data\\mcp-review',
  'resolved.jsonl',
);

// 账本里的 file 字段什么形态都有：`src/a.mjs`、`D:/qq-bridge/src/a.mjs`、
// `scripts/test-x.mjs（76-83 行）/ src/memory/a.mjs（250-254 行）`。
// 取 basename 之后还要切掉「（…行）」这类尾巴，否则登记成 memory-episode-store.mjs 的记录
// 永远盖不住带行号注释的那条发现，「待你定」就会一直挂着同一批数字（2026-12-23 实测）。
// 但只能切「行号样式」的括号：x(1).mjs 与 x(2).mjs 是真不同文件，不能都归一成 x（审查 90c63bb9）。
const LINE_SUFFIX_RE = /[(（]\s*\d+(?:\s*[-–~,、]\s*\d+)*\s*行?\s*[)）]\s*$/;
const base = (p) => String(p || '').replace(/\\/g, '/').split('/').pop().replace(LINE_SUFFIX_RE, '').trim().toLowerCase();

/** 行号字段在账本里什么形态都有：`348`、`338-346`、`~120（apply() 内 cfg.account = accOk）`。
 *  取第一段整数做归一，够稳（同文件同起点视为同一条）。 */
export function lineKey(line) {
  const m = String(line == null ? '' : line).match(/\d+/);
  return m ? String(Number(m[0])) : '*';
}

export function sameShaPrefix(a, b) {
  const x = String(a || '').toLowerCase();
  const y = String(b || '').toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  const n = Math.min(x.length, y.length);
  return n >= 7 && x.slice(0, n) === y.slice(0, n);
}

/** 指纹：同一文件 + 同一段话（去掉空白、截前 120 字）→ 视为同一条发现，哪怕行号漂了。
 *  依据社区口径（secpatrol 的 stableId 不含行号、WizNote 的「行号仅作辅助」）：
 *  插一行注释就让整份文件下面的发现全变成"新问题"，是这类账本最常见的假重复来源。 */
export function triggerKey(t) {
  return String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, 120).toLowerCase();
}

/** 一条已处理记录能盖住哪条发现。`*` 表示对所有提交/所有行生效（给"整文件级误报"用）。 */
export function covers(entry, commit, finding) {
  const f = finding || {};
  // 早期历史账本行没存 commit（空/undefined）：退化为 file+line 匹配，不再卡 sha；
  // 有 commit 的行仍按 sha 前缀比对，避免把 A 提交的登记错盖到 B 提交。
  if (entry.sha !== '*' && commit && !sameShaPrefix(entry.sha, commit)) return false;
  if (base(entry.file) !== base(f.file)) return false;
  const el = String(entry.line == null ? '*' : entry.line);
  if (el === '*') return true;
  if (lineKey(el) === lineKey(f.line)) return true;
  // 行号漂了但说的还是同一件事：按指纹认（entry.trigger 是 2026-12-23 起登记的）
  const et = triggerKey(entry.trigger);
  return Boolean(et) && et === triggerKey(f.trigger);
}

export function loadResolved(file = RESOLVED_FILE) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((s) => s.trim())
      .map((s) => { try { return JSON.parse(s); } catch { return null; } })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function makeMatcher(file = RESOLVED_FILE) {
  const entries = loadResolved(file);
  // 2026-12-23 加（会话间协调）：以前只看 fixed/false-positive/stale，两个会话同时读到同一条发现
  // 会各自从头查一遍、各自改一遍 —— 恰恰是「别的会话已经做完，这边还以为没处理」的来源。
  // 现在多一种 status=claimed：表示「有人在弄」，有 TTL（默认 2 小时，过期自动失效）。
  // claimed 不算 resolved（不替人拍板），只用来在回执/清单里标注「别人正在弄，别重复做」。
  const hit = (commit, finding) => entries.find((e) => e.status !== 'claimed' && covers(e, commit, finding)) || null;
  const claim = (commit, finding, now = Date.now()) => entries.find((e) => e.status === 'claimed' && isLiveClaim(e, now) && covers(e, commit, finding)) || null;
  return {
    entries,
    hit,
    claim,
    resolved: (commit, finding) => Boolean(hit(commit, finding)),
  };
}

/**
 * 把账本里所有「还没登记处置」的可选改进收出来 —— 回执和 mark-resolved --suggestions 共用这一份。
 *
 * 2026-12-24（审查 54b4c077 / 8e0a211d 的建议，成立）：原来两个脚本各写一份
 * 「遍历账本 → resolved 过滤 → 收集 open」，而且只有回执那份按 file|line|正文 去重。
 * 后果是同一件事两个入口报出两个数（mark-resolved 说「未处理 60 条」，回执说「累计 59」），
 * 人看到两个数对不上就不信这张表了。
 *
 * 去重口径：file|line|正文前 60 字。同一条建议会在多笔审查里重复出现（同 file/line、commit 不同），
 * 保留**最早出现**的那一笔 —— 谁先提的归谁，不是后来抄一遍的会话背锅。
 *
 * @param {Array<object>} rows 账本行（已 JSON 解析）
 * @param {{resolved:Function}} m makeMatcher() 的返回值
 * @returns {{total:number, open:Array<{commit:string,at:string,sid:string,s:object}>}}
 *   total = 所有出现的次数（含重复），给「累计出现」用；open = 去重后的未处理清单。
 */
export function collectOpenSuggestions(rows, m) {
  // 两阶段，顺序不能反：先按「内容」把同一条建议的多份拷贝合成一族，再判这一族有没有被登记。
  // 一阶段（边过滤边去重）有个致命顺序问题：把最早那条登记成 fixed 之后，抄它的副本会顶上来
  // 变成「新的最早一条」，同一件事每周换个 sha 复活一次 —— 2026-12-24 自检当场抓到。
  const families = new Map();
  let total = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    for (const s of Array.isArray(r.suggestions) ? r.suggestions : []) {
      total++;
      const k = `${String(s.file || '')}|${String(s.line ?? '')}|${String(s.what || s.why || '').slice(0, 60)}`;
      if (!families.has(k)) families.set(k, { commit: r.commit, at: r.at, sid: r.sid || '', s, copies: [] });
      families.get(k).copies.push({ commit: r.commit, s });
    }
  }
  const open = [];
  for (const fam of families.values()) {
    // 这一族里任意一份被登记过（fixed / false-positive / stale 都算处理过）→ 整族都不再露头
    const done = fam.copies.some((c) => m.resolved(c.commit, { file: c.s.file, line: c.s.line, trigger: c.s.what || c.s.why }));
    if (!done) open.push({ commit: fam.commit, at: fam.at, sid: fam.sid, s: fam.s });
  }
  return { total, open };
}

/**
 * 建议的「收」档（收高/收中/收低）换算成可排序的序。
 * 2026-12-24 加（老大原话「可选改进你都看着做，不要每次都问我」+「回执太长」）：
 * 台账里 69 条未处理建议，绝大多数是「耗低/收低」——做不做都不影响，却按账本顺序轮流占回执版面，
 * 于是登记一条就冒一条，永远收不短。社区口径同向：CodeRabbit 的 findings 用 Effort × Reward
 * 四象限标注，reviews.profile=quiet 时只内联最重要的、其余折叠进摘要（按收益决定展开还是折叠）。
 */
export const REWARD_RANK = { '高': 0, '中': 1, '低': 2 };
export function rankReward(reward) {
  const k = String(reward == null ? '' : reward).trim();
  return Object.prototype.hasOwnProperty.call(REWARD_RANK, k) ? REWARD_RANK[k] : 3;  // 没标档位的排最后
}

/**
 * 从候选里挑「值得占版面」的建议：只收「收中/收高」，最多 max 条；收低的只计数不展开。
 * @param {Array<{s:object,at?:string}>} list
 * @param {number} max
 * @returns {{picks:Array, worthy:number, low:number, total:number}}
 */
export function pickWorthySuggestions(list, max = 2) {
  const arr = Array.isArray(list) ? list : [];
  // 先按「收」档排序再截断：不排序就是按账本顺序取前两条，收高可能被收中挤掉（审查 a2a4c62 当场挑出）。
  // Array.prototype.sort 在 V8 是稳定排序，同档内仍保持账本顺序。
  const worthy = arr
    .filter((x) => x && x.s && rankReward(x.s.reward) <= 1)
    .sort((a, b) => rankReward(a.s.reward) - rankReward(b.s.reward));
  const picks = worthy.slice(0, Math.max(1, Number(max) || 1));
  return {
    picks,
    worthy: worthy.length,
    low: arr.length - worthy.length,
    total: arr.length,
    remain: worthy.length - picks.length, // 收中以上还没露脸的条数（不是分母 worthy）
  };
}

/** claimed 是否还没过期。TTL 用 expiresAt；老记录没有就按 at + CLAIM_TTL_MS 算。 */
export function isLiveClaim(entry, now = Date.now()) {
  if (!entry || entry.status !== 'claimed') return false;
  const exp = entry.expiresAt ? Date.parse(entry.expiresAt) : (entry.at ? Date.parse(entry.at) + CLAIM_TTL_MS : NaN);
  return Number.isFinite(exp) && exp > now;
}

export const CLAIM_TTL_MS = 120 * 60 * 1000;

// 自带用例，防"归一化把 338 和 383 认成一条"这类错。
export function selftest() {
  let bad = 0;
  const ok = (name, cond) => { console.log(`${cond ? '✓' : '✗'} ${name}`); if (!cond) bad++; };
  const E = { sha: 'a45e6288', file: 'drain-recycle-bin.mjs', line: '338-346', status: 'fixed' };

  ok('同文件同行（区间对单值）→ 盖住', covers(E, 'a45e6288', { file: 'scripts/drain-recycle-bin.mjs', line: '338' }));
  ok('sha 前缀双向可比 → 盖住', covers(E, 'a45e628', { file: 'D:/qq-bridge/scripts/drain-recycle-bin.mjs', line: '338-346' }));
  ok('不同行 → 不盖', !covers(E, 'a45e6288', { file: 'drain-recycle-bin.mjs', line: '383' }));
  ok('不同提交 → 不盖', !covers(E, 'd47c267', { file: 'drain-recycle-bin.mjs', line: '338' }));
  ok('不同文件同名行 → 不盖', !covers(E, 'a45e6288', { file: 'other.mjs', line: '338' }));
  ok('通配行 * → 盖住同文件任意行', covers({ sha: '*', file: 'x.mjs', line: '*' }, 'deadbee', { file: 'x.mjs', line: '999' }));
  ok('乱格式行号（~120（注释））→ 取 120', lineKey('~120（apply() 内 cfg.account = accOk）') === '120');
  // 账本 file 字段里带行号注释/多文件拼接时要能对上（否则登记过的发现永远不消）
  ok('file 带「（…行）」尾巴 → 按 basename 覆盖',
    covers({ sha: '*', file: 'memory-episode-store.mjs', line: '*' }, '458b9dfa',
      { file: 'scripts/test-episode-store.mjs（76-83 行）/ src/memory/memory-episode-store.mjs（250-254 行）', line: '250-254' }));
  // 但文件名里的合法括号不能被当成行号注释切掉（审查 90c63bb9：x(1).mjs 与 x(2).mjs 是两个文件）
  // 2026-12-24：假名带 probe，是因为 check-stale-test-refs 会把「src/ 下不存在的 .mjs」当搬家残留报红，
  // 而 NOISE 名单里 probe 类合成名本来就算测试夹具；语义不变（仍是「同 base、不同括号/扩展」）。
  ok('x-probe(1).mjs 的登记不盖 x-probe(2).mjs',
    !covers({ sha: '*', file: 'src/x-probe(1).mjs', line: '*' }, 'deadbee', { file: 'src/x-probe(2).mjs', line: '9' }));
  ok('x-probe(1).mjs 与 x-probe.mjs 不互相覆盖',
    !covers({ sha: '*', file: 'src/x-probe(1).mjs', line: '*' }, 'deadbee', { file: 'src/x-probe.mjs', line: '9' }));
  ok('没行号 → *', lineKey(undefined) === '*');
  ok('原行 commit 为空 → 退化按 file+line 盖住', covers(E, '', { file: 'scripts/drain-recycle-bin.mjs', line: '338' }));
  ok('原行 commit 为空 + 不同行 → 不盖', !covers(E, undefined, { file: 'scripts/drain-recycle-bin.mjs', line: '383' }));

  const tmp = path.join(process.env.TEMP || '.', `resolved-selftest-${process.pid}.jsonl`);
  fs.writeFileSync(tmp, JSON.stringify(E) + '\n' + JSON.stringify({ sha: '*', file: 'y.mjs', line: '*' }) + '\n', 'utf8');
  const m = makeMatcher(tmp);
  ok('loadResolved 读得到两条', m.entries.length === 2);
  ok('matcher 能命中', m.resolved('a45e6288', { file: 'drain-recycle-bin.mjs', line: '338' }));
  ok('matcher 不误命中', !m.resolved('a45e6288', { file: 'z.mjs', line: '1' }));

  // 2026-12-23 加：claim（别人正在弄）不能算 resolved，会替人拍板；过期后连 claim 都不算。
  const claim = { at: new Date().toISOString(), sha: 'a45e6288', file: 'drain-recycle-bin.mjs', line: '338', status: 'claimed', by: 'B' };
  fs.writeFileSync(tmp, JSON.stringify(claim) + '\n', 'utf8');
  const m2 = makeMatcher(tmp);
  ok('claimed 不算 resolved（不替人拍板）', !m2.resolved('a45e6288', { file: 'drain-recycle-bin.mjs', line: '338' }));
  ok('claimed 能被 claim() 看见（别的会话别重复做）', Boolean(m2.claim('a45e6288', { file: 'drain-recycle-bin.mjs', line: '338' })));
  const old = { ...claim, at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(), expiresAt: undefined };
  fs.writeFileSync(tmp, JSON.stringify(old) + '\n', 'utf8');
  ok('超过 TTL 的 claimed 自动失效', !makeMatcher(tmp).claim('a45e6288', { file: 'drain-recycle-bin.mjs', line: '338' }));

  // 行号漂移但原话相同 → 仍算同一条（否则每加一行注释就冒出一批"新问题"）
  const drifted = { sha: 'a45e6288', file: 'x/y/drain-recycle-bin.mjs', line: '500', status: 'fixed', trigger: '把退出码  2 当作「无需审查」' };
  ok('同文件同原话、行号不同 → 按指纹认同一条',
    covers(drifted, 'a45e6288', { file: 'drain-recycle-bin.mjs', line: '174-185', trigger: '把退出码 2 当作「无需审查」' }));
  ok('同文件不同原话、行号也不同 → 不误盖',
    !covers(drifted, 'a45e6288', { file: 'drain-recycle-bin.mjs', line: '174-185', trigger: '别的问题' }));

  // collectOpenSuggestions（2026-12-24）：两个入口共用这一份，口径必须是「去重后算未处理」。
  {
    // 假名一律带 probe：check-stale-test-refs 会把 scripts/ 下不存在的 .mjs 当搬家残留报红，
    // 而它的 NOISE 名单里 probe 类合成名本来就算测试夹具（2026-12-24 实测抓了 2 条）。
    const sug = { file: 'scripts/a-probe.mjs', line: '10', what: '把循环拆开', kind: 'simplify' };
    const rows = [
      { commit: 'aaa1111', at: 't1', sid: 's1', suggestions: [sug] },
      { commit: 'bbb2222', at: 't2', sid: 's2', suggestions: [{ ...sug }] }, // 同一件事，另一笔抄了一遍
      { commit: 'ccc3333', at: 't3', sid: 's3', suggestions: [{ ...sug, file: 'scripts/b-probe.mjs' }] },
      { commit: 'ddd4444', at: 't4', sid: 's4', suggestions: [{ ...sug, line: '20' }] },
    ];
    const fake = { resolved: () => false };
    const r1 = collectOpenSuggestions(rows, fake);
    ok('同一建议在多笔重复出现 → 只算 1 条，保留最早那笔', r1.open.length === 3 && r1.open[0].commit === 'aaa1111');
    ok('累计出现次数仍按原始条数报（不去重）', r1.total === 4);
    const r2 = collectOpenSuggestions(rows, { resolved: (c) => c === 'aaa1111' });
    ok('登记了最早的副本 → 抄它的那笔也不再顶上来（整族算处理过）', r2.open.length === 2 && r2.total === 4);
    ok('空账本/坏输入不炸', collectOpenSuggestions(undefined, fake).open.length === 0 && collectOpenSuggestions([{}], fake).total === 0);
  }
  try { fs.unlinkSync(tmp); } catch { /* 自测临时文件删失败忽略，不影响断言 */ }

  console.log(bad === 0 ? 'lib-review-resolved selftest: 全过' : `lib-review-resolved selftest: ${bad} 项失败`);
  return bad;
}

if (process.argv[1] && /lib-review-resolved\.mjs$/.test(process.argv[1]) && process.argv.includes('--selftest')) {
  process.exit(selftest() === 0 ? 0 : 1);
}
