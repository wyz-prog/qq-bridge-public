// 把「这条发现已经处理了」记进 resolved.jsonl，让回执的「待你定」能做减法。
//
// 用法：
//   node scripts/mark-resolved.mjs --sha=a45e6288 --file=drain-recycle-bin.mjs --line=338 --status=fixed --note="已修：非 ENOENT 才收索引"
//   node scripts/mark-resolved.mjs --sha=* --file=x.mjs --line=* --status=false-positive --note="整文件级误报"
//   node scripts/mark-resolved.mjs --list            # 看已登记的处理结论
//   node scripts/mark-resolved.mjs --selftest        # 跑匹配器用例
//
// 为什么不让它直接改账本：reviews-handoff.jsonl 是历史记录，改了就没人能复核审查器当时说了什么。
// 减负只能发生在**展示层**（回执），原账本一行不动。
import fs from 'node:fs';
import path from 'node:path';
import { RESOLVED_FILE, loadResolved, lineKey, covers, selftest, makeMatcher, isLiveClaim, CLAIM_TTL_MS, collectOpenSuggestions } from './lib-review-resolved.mjs';

const argv = process.argv.slice(2);
const arg = (k, d = '') => {
  const hit = argv.find((a) => a === `--${k}` || a.startsWith(`--${k}=`));
  if (!hit) return d;
  const i = hit.indexOf('=');
  return i === -1 ? 'true' : hit.slice(i + 1);
};

if (argv.includes('--selftest')) process.exit(selftest() === 0 ? 0 : 1);

if (argv.includes('--list')) {
  const rows = loadResolved();
  if (!rows.length) { console.log(`（${RESOLVED_FILE} 还是空的）`); process.exit(0); }
  const by = {};
  for (const r of rows) by[r.status || '?'] = (by[r.status || '?'] || 0) + 1;
  console.log(`已登记 ${rows.length} 条：` + Object.entries(by).map(([k, v]) => `${k} ${v}`).join('｜'));
  for (const r of rows) {
    const tag = r.status === 'claimed' ? (isLiveClaim(r) ? '（别人正在弄）' : '（claim 已过期）') : '';
    console.log(`  ${String(r.at || '').slice(5, 16)}  ${r.sha}  ${r.file}:${r.line}  ${r.status}${tag}${r.note ? '  ' + r.note : ''}`);
  }
  process.exit(0);
}

// 2026-12-23 加（会话间协调）：--open 打出「真·还没处理的发现」，一律用同一套匹配器算，
// 不许各会话自己拿 sha+行号手搓键（现场：有人照原始字段比，把已修的 139 条又算成待办，
// 结果同一批活被两个会话各做一遍）。claimed 且有 TTL 的单独标出来，表示别人正在弄。
if (argv.includes('--open')) {
  const ledger = path.join(process.env.REVIEW_HOME || '/srv/\agent-data\\mcp-review', 'reviews-handoff.jsonl');
  const m = makeMatcher();
  let rows = [];
  try {
    rows = fs.readFileSync(ledger, 'utf8').split('\n').filter((s) => s.trim())
      .map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
  } catch { console.error(`读不到账本：${ledger}`); process.exit(2); }
  const open = [];
  const claimed = [];
  for (const r of rows) {
    for (const f of Array.isArray(r.findings) ? r.findings : []) {
      if (m.resolved(r.commit, f)) continue;
      const c = m.claim(r.commit, f);
      (c ? claimed : open).push({ commit: String(r.commit || '').slice(0, 7), f, by: c });
    }
  }
  console.log(`真·待处理 ${open.length} 条｜别人正在弄 ${claimed.length} 条（claim 未过期，不重复做）`);
  for (const x of open) console.log(`  · ${x.commit} [${x.f.severity || '?'}] ${x.f.file}:${x.f.line} — ${String(x.f.trigger || '').slice(0, 70)}`);
  for (const x of claimed) console.log(`  ~ ${x.commit} ${x.f.file}:${x.f.line} — 由 ${x.by?.by || x.by?.sha || '?'} 认领（${String(x.by?.at || '').slice(5, 16)}）`);
  process.exit(0);
}

// 2026-12-23 加（用户原话「审查器给优化建议，会话根本懒得做」）：
// 建议原来只在「产生它的那一笔」的回执里出现一次，下一笔就彻底消失 —— 消失就等于不用做，
// 所以必然烂尾（上线到现在 2 条建议、0 条被动过）。这里给它一本能看到底的清单，
// 配合回执里的「累计未处理 N 条」，让没做的建议每次都重新露头，而不是靠自觉。
if (argv.includes('--suggestions')) {
  const ledger = path.join(process.env.REVIEW_HOME || '/srv/\agent-data\\mcp-review', 'reviews-handoff.jsonl');
  const m = makeMatcher();
  let rows = [];
  try {
    rows = fs.readFileSync(ledger, 'utf8').split('\n').filter((s) => s.trim())
      .map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
  } catch { console.error(`读不到账本：${ledger}`); process.exit(2); }
  // 2026-12-24（审查 54b4c077，成立）：这里原来和回执各写一份「遍历账本 → 过滤 → 收集」，
  // 而且只有回执那份去重，于是两个入口报出的「未处理」数不一样。现在共用 lib 里的一份。
  const { total, open } = collectOpenSuggestions(rows, m);
  console.log(`可选改进：累计出现 ${total} 条｜未处理 ${open.length} 条（不影响任何提交的通过判定）`);
  for (const x of open) {
    const tag = `${x.s.kind || '?'}·耗${x.s.effort || '?'}/收${x.s.reward || '?'}`;
    console.log(`  · ${String(x.commit || '').slice(0, 7)} ${x.s.file}:${x.s.line}［${tag}］${String(x.s.what || x.s.why || '').slice(0, 80)}`);
  }
  if (open.length) {
    console.log('  做完/决定不做就登记：node scripts/mark-resolved.mjs --sha=<提交> --file=<文件> --line=<行> --status=fixed|wontfix --trigger="<那条 what 原话>"');
  }
  process.exit(0);
}

const sha = arg('sha');
const file = arg('file');
const line = arg('line', '*');
const status = arg('status');
const note = arg('note', '');
const trigger = arg('trigger', ''); // 可选：登记原话，行号漂了也能认得出是同一条（指纹匹配）
const ttlMin = Number(arg('ttl-min', String(CLAIM_TTL_MS / 60000)));

const STATUSES = new Set(['fixed', 'false-positive', 'wontfix', 'stale', 'claimed']);
if (!sha || !file || !status) {
  console.error('缺参数：--sha= --file= --status=（--line= 默认 *）');
  process.exit(2);
}
if (!STATUSES.has(status)) {
  console.error(`--status 只能是 ${[...STATUSES].join(' / ')}`);
  process.exit(2);
}

const entry = { at: new Date().toISOString(), sha, file, line: String(line), status, note, by: process.env.USERNAME || '' };
if (trigger) entry.trigger = trigger;
if (status === 'claimed') {
  // 认领不是结论：到点自动失效，别人可以接手（免得一个会话崩了，这条永远标着「有人在弄」）
  entry.expiresAt = new Date(Date.now() + Math.max(1, ttlMin) * 60 * 1000).toISOString();
}
const prev = loadResolved();
// 认领撞车：别人已经在弄同一条（claim 未过期）就直接告诉他，别再从头做一遍。
if (status === 'claimed') {
  // 撞车判定必须把 trigger 一起传：只传 file+line 时，行号漂了 1 行就认不出是同一条，
  // 同一发现会被两句会话各登记一条 live claim，协调直接失效（审查 3e32d220 挑出来的）。
  const holder = prev.find((e) => e.status === 'claimed' && isLiveClaim(e) && covers(e, sha, { file, line, trigger }));
  if (holder) {
    console.log(`已被 ${holder.by || '别的会话'} 认领（${String(holder.at || '').slice(5, 16)}，到 ${String(holder.expiresAt || '').slice(5, 16)} 过期）：${sha} ${file}:${line}`)
    console.log('⚠️ 这条有人在弄，别重复做；确实要接手就换个 --sha=*/--line=* 的粒度，或等它过期。');
    process.exit(0);
  }
}
// 同一 key（sha+文件+首行号）重复登记就覆盖最后一条的意思：这里改成跳过，保持只追加。
// claimed 例外：已过期的旧认领不算重复——到点失效后接手者/原持有者要能重新认领续期，
// 否则旧过期记录会把新 claim 挡在追加之外，接手路径无声失败（审查 e866015/db5fded）。
const dup = prev.find((e) => e.sha === sha && String(e.file).toLowerCase() === String(file).toLowerCase()
  && lineKey(e.line) === lineKey(line) && e.status === status
  && (status !== 'claimed' || isLiveClaim(e)));
if (dup) {
  console.log(`已登记过（${dup.status}），跳过：${sha} ${file}:${line}`);
  process.exit(0);
}
fs.appendFileSync(RESOLVED_FILE, JSON.stringify(entry) + '\n', 'utf8');
console.log(`✓ 已登记 ${status}：${sha} ${file}:${line}${note ? '  「' + note + '」' : ''}`);
