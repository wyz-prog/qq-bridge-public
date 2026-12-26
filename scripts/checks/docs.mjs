// 决策文档域（2026-12-15 从 verify.mjs 搬出）。
//
// 判的是「决策库有没有烂」：ADR 四段齐全、编号不撞车、被取代的指向真实存在、索引与磁盘一致；
// 外加 AGENTS.md 不许长成百科全书（超 130 行就红，细则该搬 docs/）。
// 依赖只有 fs / path / ROOT / sh（sh 用来问 git 某个路径是不是被 .gitignore 吃掉的运行时产物）。
import fs from 'node:fs';
import path from 'node:path';
import { relatedPaths } from '../lib/adr-related.mjs';

export function registerDocsCheck(steps, ctx) {
  const { ROOT, sh } = ctx;
  const push = (step) => steps.push(step);

// ADR 关联路径的存在性：被 .gitignore 吃掉的路径（`.task-state/`、`state/`）在本机存在、
// 在 CI 的干净检出里必然不存在。第一版只在本地验过，CI 一跑就红在 ADR-0003 的 `.task-state/` 上
// —— 又是一种"本地绿、CI 红"。所以取证要问 git：被忽略的路径不算脱钩，只有"跟踪过却删了"才算。
function existsForCheck(relPath) {
  if (fs.existsSync(path.join(ROOT, relPath))) return true;
  const ign = sh('git', ['check-ignore', '-q', '--', relPath]);
  return ign.status === 0; // 被忽略＝运行时产物，不参与"决策是否脱钩"的判断
}

// 本笔提交改过哪些 ADR。2026-12-21：src 按域搬家（01c2f3e 搬走 20 个文件）后，60 多处历史
// ADR 的「关联：」全指向旧路径，判据每天把 CI 弄红一遍——而 ADR 是历史记录，正文不该为了搬家回溯。
// 社区 ADR 工具（adr-tools / log4brain / MADR）同款做法：失效链接记账报，不阻塞主线；
// 只有"这一笔新写/新改的 ADR 引了不存在的路径"才拦。
//
// 2026-12-21 审查发现（b43f4f1 第 1 条）：只看 HEAD^..HEAD 等于「提交之后才看见本笔」，
// 本地 pre-commit 跑 verify 时新写的 ADR 还没进 HEAD，于是本地永远不拦、只能等 CI 红。
// 所以再把工作树/索引里的改动并进来：`git status --porcelain docs/adr` 覆盖「还没提交的那一篇」。
function adrsTouchedInThisCommit() {
  const files = new Set();
  let known = false;
  const committed = sh('git', ['diff', '--name-only', 'HEAD^', 'HEAD', '--', 'docs/adr']);
  if (committed.status === 0) {
    known = true;
    for (const p of String(committed.stdout || '').split(/\r?\n/).filter(Boolean)) files.add(path.basename(p));
  }
  const pending = sh('git', ['status', '--porcelain', '--', 'docs/adr']);
  if (pending.status === 0) {
    known = true;
    for (const line of String(pending.stdout || '').split(/\r?\n/)) {
      const p = line.slice(3).trim();
      if (p) files.add(path.basename(p.replace(/^.* -> /, '')));
    }
  }
  return { known, files };
}

// 5. 文档：ADR 存在且四段齐全；ARCHITECTURE.md 存在；AGENTS.md 别长成百科全书。
push({
  id: 'docs',
  label: '决策文档',
  async run() {
    const adrDir = path.join(ROOT, 'docs', 'adr');
    const problems = [];
    const notes = [];
    if (!fs.existsSync(path.join(ROOT, 'docs', 'ARCHITECTURE.md'))) problems.push('缺 docs/ARCHITECTURE.md');
    const adrs = fs.existsSync(adrDir) ? fs.readdirSync(adrDir).filter((f) => /^\d{4}-.*\.md$/.test(f)) : [];
    if (!adrs.length) problems.push('docs/adr/ 没有 ADR');
    const REQUIRED = [
      [/^##\s*(背景|Context)/m, '背景'],
      [/^##\s*(决策|Decision)/m, '决策'],
      [/^##\s*(后果|Consequences)/m, '后果'],
      [/^##\s*(验证|Confirmation)/m, '验证'],
    ];
    for (const f of adrs) {
      const text = fs.readFileSync(path.join(adrDir, f), 'utf8');
      const missing = REQUIRED.filter(([re]) => !re.test(text)).map(([, name]) => name);
      if (missing.length) problems.push(`${f} 缺 ${missing.join('/')}`);
    }
    notes.push(`ADR ${adrs.length} 篇`);
    // ADR 元数据：决策库会烂在两处——编号撞车、以及"被 0009 取代"指向一篇不存在的 ADR。
    // 再加一条：关联里写的路径必须真的还在（决策指向已删文件，等于决策已经脱钩）。
    // 2026-12-21 改口径：历史 ADR 的失效引用只记账（搬家是常态，不该每天红），
    // 只拦「本笔改过的 ADR 写了不存在的路径」——新写的别写错，旧的不再制造噪音。
    const touched = adrsTouchedInThisCommit();
    const staleRefs = [];
    const nums = new Map();
    for (const f of adrs) nums.set(f.slice(0, 4), (nums.get(f.slice(0, 4)) || 0) + 1);
    for (const [n, c] of nums) if (c > 1) problems.push(`ADR 编号重复：${n} 有 ${c} 篇`);
    for (const f of adrs) {
      const text = fs.readFileSync(path.join(adrDir, f), 'utf8');
      const status = (text.match(/^-\s*状态：(.+)$/m) || [])[1] || '';
      const replacedBy = status.match(/被\s*(\d{4})\s*取代/);
      if (replacedBy && !nums.has(replacedBy[1])) problems.push(`${f} 写着被 ${replacedBy[1]} 取代，但没有这篇 ADR`);
      const gone = relatedPaths(text).filter((p) => !existsForCheck(p));
      if (!gone.length) continue;
      if (touched.files.has(f)) problems.push(`${f} 的关联文件已不存在：${gone.join(', ')}（本笔改过这篇 ADR，链接必须写现行路径）`);
      else staleRefs.push(`${f.slice(0, 4)}:${gone.length}`);
    }
    if (staleRefs.length) notes.push(`陈旧关联 ${staleRefs.length} 篇（${staleRefs.slice(0, 8).join(' ')}${staleRefs.length > 8 ? ' …' : ''}；跑 node scripts/adr-relink.mjs --write 按搬家对齐）`);
    // 索引必须和磁盘一致：不然索引就成了"看起来有全景、其实早过期"的东西。
    try {
      const { listAdrs, renderIndex } = await import('../adr-index.mjs');
      const want = renderIndex(listAdrs()).trim();
      const idxFile = path.join(adrDir, 'README.md');
      const have = fs.existsSync(idxFile) ? fs.readFileSync(idxFile, 'utf8').trim() : '';
      if (!have) problems.push('缺 docs/adr/README.md 索引（跑 node scripts/adr-index.mjs --write）');
      else if (have !== want) problems.push('docs/adr/README.md 与磁盘上的 ADR 不一致（跑 node scripts/adr-index.mjs --write）');
    } catch (e) {
      notes.push(`索引检查跳过：${e.message}`);
    }
    // ADR 闭环（2026-12-18）：索引只回答「有哪些决策」，回答不了「还被人用着吗、有人复核吗」。
    // 判两条硬伤：① 「关联：」里写的路径断了（决策指向空气）；② 新增了没人引用的孤儿 ADR
    // （写的时候热闹、落地走偏）。陈旧只记账不拦——历史一次性全红没意义，靠 --review 慢慢清。
    try {
      const { auditAdrs } = await import('../adr-audit.mjs');
      const audit = auditAdrs({ root: ROOT });
      // 关联断链已由上面那一段按「本笔是否改过」判过，这里不再重复判红（同一件事两套口径正是噪音源）；
      // 只保留它拿不到的东西：新增孤儿 ADR。
      if (audit.broken.length) notes.push(`ADR 闭环：关联断链 ${audit.broken.length} 处（记账，不拦；跑 node scripts/adr-relink.mjs --write 对齐）`);
      if (audit.newOrphans.length) problems.push(`新增没人引用的 ADR：${audit.newOrphans.join(', ')}（补引用或标废弃；确实该留就 node scripts/adr-audit.mjs --baseline）`);
      notes.push(`ADR 闭环：孤儿 ${audit.orphans.length}/${audit.total}（基线 ${audit.baselineOrphans ? audit.baselineOrphans.length : '未记'}）、陈旧 ${audit.stale.length}`);
    } catch (e) {
      notes.push(`ADR 闭环检查跳过：${e.message}`);
    }
    // AGENTS.md 是「契约入口」不是百科全书（2026-12-11 从 344 行瘦到 80 行后加判据）：
    // ① 行数上限 130 —— 超了就说明又在往入口堆正文，细则该搬 docs/；
    // ② 索引里写的 docs/*.md 必须真的存在 —— 目录指向空气等于没有目录；
    // ③ docs/ 顶层篇数只记数不判红 —— 涨到 25 篇以上要归档，但不该卡住提交。
    const agents = path.join(ROOT, 'AGENTS.md');
    if (!fs.existsSync(agents)) {
      problems.push('缺 AGENTS.md（agent 进场契约）');
    } else {
      const text = fs.readFileSync(agents, 'utf8');
      const lines = text.split(/\r?\n/).length;
      if (lines > 130) problems.push(`AGENTS.md ${lines} 行，超 130 行上限 —— 细则搬 docs/，入口只留目录（见 ADR-0007 同款"一簇一簇往外搬"）`);
      const links = [...new Set([...text.matchAll(/docs\/[^\s`）),，。|]+?\.md/g)].map((m) => m[0]))];
      const dead = links.filter((p) => !fs.existsSync(path.join(ROOT, p)));
      if (dead.length) problems.push(`AGENTS.md 索引指向不存在的文件：${dead.join(', ')}`);
      const detailDir = path.join(ROOT, 'docs');
      const detail = fs.existsSync(detailDir) ? fs.readdirSync(detailDir).filter((f) => f.endsWith('.md')) : [];
      notes.push(`AGENTS.md ${lines} 行 / 索引 ${links.length} 条 / docs 顶层 ${detail.length} 篇`);
    }
    return { ok: problems.length === 0, note: [...problems, ...notes].join('；') };
  },
});
}
