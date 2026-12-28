#!/usr/bin/env node
/**
 * 变更风险分级闸（2026-12-18）
 *
 * 变更治理这一维此前的短板是「闸只管体量和格式，不管**这一笔动了什么**」：
 * 改一行文档、和改 pre-commit 闸本身，走的是同一套检查、留下同样的记录。
 * 但两者出错的代价差一个量级——闸改错会让之后所有提交的检查失效。
 *
 * 所以按路径分三级，只对高风险要「说明」：
 *   R2 高风险：`.githooks/**`（钩子）、`scripts/*gate*.mjs` / `lease-*` / `secret-scan*`（闸本体）、
 *              `docs/*.spec.json`（阈值声明）—— 必须带 COMMIT_BATCH 说明（why / how / verify 都非空）
 *   R1 中风险：`src/**`、其它 `scripts/**` —— 只记账，不额外要求
 *   R0 低风险：文档、handoff、测试数据 —— 不记账
 * 每一次 R1/R2 都写进 `state/change-ledger.jsonl`（批次名、风险级、文件），事后能回答
 * 「上个月谁动过闸、动的时候怎么验的」——这才是变更治理要的证据，而不是又一条提交规范。
 *
 * 用法：
 *   node scripts/change-risk-gate.mjs --staged           pre-commit 调用（staged）
 *   node scripts/change-risk-gate.mjs --files a.js b.js  手动对指定文件判
 *   node scripts/change-risk-gate.mjs --explain a.js     解释某个文件落在哪一级
 *   --root <dir> 指定仓库；--no-ledger 只判不记账（测试用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { repoRootOf } from './lib/git-bin.mjs';

// 仓根：先问 git，问不到才退回脚本相对位置（装成 npm 包时脚本上一级是 node_modules/<包名>）
const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = repoRootOf() || SCRIPT_ROOT;

const R2_PATTERNS = [
  /^\.githooks\//,
  /^scripts\/(?!.*\/).*gate.*\.mjs$/i,
  /^scripts\/lease-[^/]*\.mjs$/,
  /^scripts\/secret-scan[^/]*\.mjs$/,
  /^docs\/[^/]*\.spec\.json$/,
];
const R1_PATTERNS = [/^src\//, /^scripts\//];

/** 归一化路径（git 在 Windows 上给的是 / 分隔，这里统一） */
export const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

/** 单个文件的风险级：R2 > R1 > R0 */
export function classifyFile(file) {
  const f = norm(file);
  if (R2_PATTERNS.some((re) => re.test(f))) return 'R2';
  if (R1_PATTERNS.some((re) => re.test(f))) return 'R1';
  return 'R0';
}

export function classify(files) {
  const out = { R0: [], R1: [], R2: [] };
  for (const f of files) out[classifyFile(f)].push(norm(f));
  return out;
}

/** COMMIT_BATCH 说明是否齐全：三段都要有实词，不是占位。 */
export function validateBatchDoc(doc) {
  const missing = [];
  for (const k of ['why', 'how', 'verify']) {
    const v = String(doc?.[k] ?? '').trim();
    if (v.length < 10) missing.push(k);
  }
  return { ok: missing.length === 0, missing };
}

/** 说明里点名的仓库路径（src/x.js、scripts/y.mjs 这种）。 */
export const REF_PATH = /\b((?:src|scripts|docs|handoff|config|state|test|tests)\/[\w.\-\u4e00-\u9fa5/]+?\.(?:m?js|cjs|json|md|ps1|sh|bat|txt))\b/g;

export function referencedPaths(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(REF_PATH)) out.add(norm(m[1]));
  return [...out];
}

/**
 * 说明的「实在度」两条判据（2026-12-18，变更治理 4.5 → 4.7）：
 *   ① ghost：说明里点名的文件在仓库里根本不存在、也不在这一笔里 —— 说明是编的或从别处抄的；
 *   ② dup：why 和**已经落地的那一笔**的 why 一字不差 —— 复制粘贴上一笔的说明来糊闸。
 * 2026-12-22 修：原先不看基线 sha，于是「上一条闸把头一笔拦了、我改了别处重试」会被判成抄袭，
 * 而且越重试越锁死（台账已经记了这次 why，永远一字不差）。实证：private-path-gate 那笔
 * 先被租约闸拦，第二次提交就红在 dup 上，台账里也留着那条没落地的记录。
 * 现在台账行带 head（记账时的 HEAD sha）：同 sha 视为「同一基线上的重试」放行，
 * 只有跨基线（真的是上一笔已经落地了还抄同一段说明）才判红。老行没有 head，按跨基线算，保持原判据。
 */
export function validateSubstance(doc, { root = '.', files = [], ledgerRows = [], head = '' } = {}) {
  // 只看 why / how（这两段是「说清改了什么」）；verify 是命令串，里面点到别的脚本属正常，不判。
  const text = ['why', 'how'].map((k) => String(doc?.[k] ?? '')).join('\n');
  const staged = new Set(files.map(norm));
  const ghost = referencedPaths(text).filter((p) => !staged.has(p) && !fs.existsSync(path.resolve(root, p)));
  const why = String(doc?.why ?? '').trim();
  const dupRows = ledgerRows.filter((r) => String(r?.why ?? '').trim() === why && (!head || r?.head !== head));
  const dup = Boolean(why) && dupRows.length > 0;
  return { ok: ghost.length === 0 && !dup, ghost, dup, dupBatches: dupRows.map((r) => r?.batch).filter(Boolean) };
}

export function readLedger(root = '.', limit = 20) {
  const file = ledgerFileOf(root);
  if (!fs.existsSync(file)) return [];
  const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-limit);
  return rows.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/**
 * 「可追溯」判据（2026-12-19，变更治理 4.7 → 4.9）：
 * 社区对「说明写得好不好」的成熟做法不是点评文风，而是要求**引用**——
 * commitlint 的 references-empty 规则就是【每笔必须引用 ticket】(https://commitlint.nodejs.cn/reference/examples.html)。
 * 同一条逻辑搬到这里：R2 的 why / how 里必须有一个**能点开去核**的锚：
 *   ADR-NNNN（ADR 文件存在）、node scripts/x（脚本存在）、handoff/x.json（文件存在）、docs/x.md（文件存在）、#123（issue）。
 * 只判「有没有锚」，不判锚写得漂不漂亮——文风仍然是人的事。
 */
export function traceAnchors(text, root = '.') {
  const s = String(text || '');
  const found = [];
  for (const m of s.matchAll(/ADR-(\d{2,})/g)) {
    const n = m[1];
    const hit = fs.existsSync(path.resolve(root, 'docs/adr')) &&
      fs.readdirSync(path.resolve(root, 'docs/adr')).some((f) => f.startsWith(n));
    found.push({ kind: 'ADR', ref: `ADR-${n}`, ok: Boolean(hit) });
  }
  for (const m of s.matchAll(/node\s+scripts\/([\w.\-]+\.m?js)/g)) {
    found.push({ kind: 'cmd', ref: `scripts/${m[1]}`, ok: fs.existsSync(path.resolve(root, 'scripts', m[1])) });
  }
  for (const m of s.matchAll(/\b((?:handoff|docs)\/[\w.\-\u4e00-\u9fa5/]+?\.(?:json|md))/g)) {
    found.push({ kind: 'doc', ref: m[1], ok: fs.existsSync(path.resolve(root, m[1])) });
  }
  for (const m of s.matchAll(/(?:^|[\s(（])#(\d{1,6})\b/g)) found.push({ kind: 'issue', ref: `#${m[1]}`, ok: true });
  return found;
}

export function validateTrace(doc, { root = '.' } = {}) {
  const text = [doc?.why, doc?.how].map((v) => String(v ?? '')).join('\n');
  const anchors = traceAnchors(text, root);
  const good = anchors.filter((a) => a.ok);
  return { ok: good.length > 0, anchors, dead: anchors.filter((a) => !a.ok) };
}

export function ledgerFileOf(root) {
  return path.join(root, 'state', 'change-ledger.jsonl');
}

export function appendLedger(root, row) {
  const file = ledgerFileOf(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
  return file;
}

function stagedFiles(root) {
  // 2026-12-28 修（ghost 误判，纯删除提交不进去）：原来用 --diff-filter=ACMR，把「删除(D)」排除在
  // staged 之外，于是「本笔删了 src/xxx.js」这种唯一正确的说明必然被 ghost 判据判成「说明里点名的
  // 文件不存在、也不在这一笔里」——删掉的文件本来就查不到磁盘，又不在 staged，两头落空。结果这仓
  // 里任何纯删除都提交不进去（kb-commit-mine 那边同病）。带上 D 后判据更准而不是更松：说明点名的
  // 文件必须真在本笔暂存区里（新增/改/删都算），凭空点名一个既不在笔里、磁盘上也没有的路径照样拦。
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMRD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

/** 当前 HEAD sha（空仓/首次提交取不到就返回空串，dup 判据退回「跨基线一律判重」的旧行为）。 */
export function headShaOf(root = '.') {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch {
    return '';
  }
}

function main() {
  const argv = process.argv.slice(2);
  const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : null; };
  const root = path.resolve(argOf('--root') || ROOT);
  const noLedger = argv.includes('--no-ledger');
  const head = headShaOf(root);

  if (argv.includes('--explain')) {
    const f = argOf('--explain');
    console.log(`${norm(f)} → ${classifyFile(f)}`);
    return 0;
  }

  let files;
  if (argv.includes('--files')) {
    const i = argv.indexOf('--files');
    files = argv.slice(i + 1).filter((a) => !a.startsWith('--'));
  } else {
    files = stagedFiles(root);
  }
  if (!files.length) return 0;

  const byRisk = classify(files);
  const risky = [...byRisk.R2, ...byRisk.R1];
  if (!risky.length) return 0;

  let fail = 0;
  if (byRisk.R2.length) {
    const batchPath = String(process.env.COMMIT_BATCH ?? '').trim();
    let doc = null;
    if (batchPath) {
      const abs = path.isAbsolute(batchPath) ? batchPath : path.join(root, batchPath);
      try { doc = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch { doc = null; }
    }
    const v = validateBatchDoc(doc);
    if (!doc) {
      console.log('');
      console.log(`【变更风险闸】这一笔动到了高风险文件（${byRisk.R2.join(', ')}），但没有 COMMIT_BATCH 说明。`);
      console.log('高风险 = 钩子 / 闸本体 / 阈值声明 —— 改错会让之后所有提交的检查失效，必须留下 why / how / verify。');
      console.log('做法：node D:/agent-data/gen-batch.mjs "<标题>" "<为什么>" "<改了什么>" "<怎么验的>" "<批次名>" 后带 COMMIT_BATCH 提交。');
      fail = 1;
    } else if (!v.ok) {
      console.log('');
      console.log(`【变更风险闸】COMMIT_BATCH 说明不完整：缺 ${v.missing.join(' / ')}（各段至少 10 字，写实情不是占位）。`);
      fail = 1;
    } else {
      // 说明「实在度」：点名了不存在的文件、或 why 与上一笔一字不差，都算没交代
      const sub = validateSubstance(doc, { root, files, ledgerRows: readLedger(root), head });
      // 「可追溯」：why / how 里至少要有一个能点开去核的锚（ADR 文件 / 能跑的脚本 / 存在的文档 / issue 号）
      const tr = validateTrace(doc, { root });
      if (!sub.ok || !tr.ok) {
        console.log('');
        if (sub.ghost.length) {
          console.log(`【变更风险闸】说明里点名的文件不存在、也不在这一笔里：${sub.ghost.join(', ')}`);
          console.log('要么改成这一笔真改的文件，要么写清它是「参照」的既有模块（写全名并确认仓库里有）。');
        }
        if (sub.dup) {
          console.log(`【变更风险闸】why 与之前的变更台账一字不差——这是复制粘贴上一笔的说明，等于没交代这一笔为什么改。`);
          if (sub.dupBatches.length) console.log(`  撞的是：${sub.dupBatches.join(', ')}（同一基线 HEAD 上的重试不算，跨基线才算）`);
        }
        if (!tr.ok) {
          const dead = tr.dead.map((a) => `${a.ref}（不存在）`).join('、');
          console.log(`【变更风险闸】说明里没有可追溯的锚${dead ? `；写了但指向不存在：${dead}` : ''}。`);
          console.log('做法：why / how 里带一句能点开去核的东西——ADR 编号（如 ADR-0005）、能跑的脚本、handoff 里的交接单、或 issue 号。');
        }
        fail = 1;
      } else {
        console.log(`  [变更风险] R2 × ${byRisk.R2.length}（${byRisk.R2.slice(0, 3).join(', ')}${byRisk.R2.length > 3 ? ' …' : ''}）· 说明齐全 ✓`);
      }
    }
  }

  if (!noLedger && !fail) {
    let why = '';
    const bp = String(process.env.COMMIT_BATCH ?? '').trim();
    if (bp) {
      try { why = String(JSON.parse(fs.readFileSync(path.isAbsolute(bp) ? bp : path.join(root, bp), 'utf8'))?.why ?? '').trim(); } catch { why = ''; }
    }
    appendLedger(root, {
      at: Date.now(),
      iso: new Date().toISOString(),
      head,
      batch: path.basename(bp, '.json') || '',
      why,
      r1: byRisk.R1.length,
      r2: byRisk.R2,
      files: risky.length,
    });
  }
  return fail;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}