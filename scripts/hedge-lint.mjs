#!/usr/bin/env node
/**
 * 模糊断言闸（2026-12-19，agent 契约 18/18；v5.118 起覆盖代码注释与提交说明）。
 *
 * AGENTS.md 里有一条从 Day 1 就挂着、一直只能靠人：「应该 / 一般是 / 我记得」出现时先去查。
 * 「先去查」这个动作机器判不了；但它的**产物**能判：查过的话，那句话旁边一定有可核对的东西
 * （ADR 编号、能跑的命令、链接、实测数字）。没有锚的模糊断言 = 没查就敢说。
 *
 * 判据只落在新增行上（历史句子不动，避免为了过闸去改叙事）：
 *   一行同时满足「含模糊断言词」且「附近没有可核对锚」→ 红。
 * 三层判据（v5.118）：
 *   ① md 正文（docx/handoff/docs 里的新增行）；
 *   ② 代码注释（.js/.mjs 新增行里的行注释、块注释、块注释续行）——注释里的设计理由同样是断言；
 *   ③ 提交说明（.githooks/commit-msg 传进来，判 subject 与正文）——提交说明是最容易被顺手写糊的一处。
 * 已知的宽判风险用三条豁免压住：代码块里不算（那是示例/命令）、引文块（>）不算、
 * 同一句里带「不要/别/禁止」的不算（那是在禁止别人这么说，不是在断言）。
 *
 * 用法：
 *   node scripts/hedge-lint.mjs --staged            判暂存区新增的 md 行与代码注释行（pre-commit 用）
 *   node scripts/hedge-lint.mjs --msg <file>        判提交说明（commit-msg 用）
 *   node scripts/hedge-lint.mjs --all               全量扫（摸底/报表，不拦）
 *   node scripts/hedge-lint.mjs --root <dir> [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** 模糊断言（刻意收窄：只收「凭印象说话」的典型说法，不收「可能失败」这种技术判断） */
export const HEDGE_RE = /(我记得|一般是|应该是|大概是|大约(?:是|在)|好像是|似乎|估计是|按印象|印象里)/;

/** 可核对锚：查过的痕迹 */
export const CITE_RE = /(ADR-\d{2,}|node\s+scripts\/|https?:\/\/|依据[:：]|来源[:：]|实测|命令[:：]|输出[:：]|证据|见\s*(?:docs|scripts|src|handoff|state)\/)/;

/** 在禁止别人这么说，不是在断言 */
export const NEGATION_RE = /(不要|别|禁止|不许|不能|勿)/;

export function isHedged(line) {
  // 引号里的词是在「引用这条规矩」，不是在断言（全量摸底里 4 处命中全属此类）
  const s = String(line || '').replace(/「[^」]*」/g, '').replace(/“[^”]*”/g, '').replace(/"[^"]*"/g, '');
  if (!HEDGE_RE.test(s)) return false;
  if (CITE_RE.test(s)) return false;
  if (NEGATION_RE.test(s)) return false;
  return true;
}

/**
 * 扫一段 markdown 文本，返回没锚的模糊断言行。
 * 代码块（```）与引用块（>）内不算；行内 `code` 里的词也算正文（保守起见，照样判）。
 */
export function findHedges(text, file = '') {
  const out = [];
  let fence = false;
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (/^```/.test(line)) { fence = !fence; return; }
    if (fence) return;
    if (!line || /^>/.test(line)) return;
    if (isHedged(line)) out.push({ file, line: i + 1, text: line.slice(0, 140) });
  });
  return out;
}

/**
 * 从一行代码里抠出注释文本；没有注释返回 null。
 * 只认「整行或行尾的 //」「/* 开头或续行 *」；字符串里的 // 用简单启发式避开（前面带 http 的跳过）。
 */
export function commentOf(rawLine) {
  const t = String(rawLine || '').trim();
  if (!t) return null;
  if (t.startsWith('//')) return t.replace(/^\/+/, '').trim();
  if (t.startsWith('/*')) return t.replace(/^\/\*+/, '').replace(/\*\/\s*$/, '').trim();
  if (/^\*+(\s|$)/.test(t)) return t.replace(/^\*+\s?/, '').trim(); // 块注释续行
  const i = t.indexOf('//');
  if (i > 0 && !/https?:$/.test(t.slice(0, i))) {
    const before = t.slice(0, i);
    const quotes = (before.match(/['"`]/g) || []).length;
    if (quotes % 2 === 0) return t.slice(i + 2).trim(); // 行尾注释，且 // 不在字符串里
  }
  return null;
}

/** 扫一个代码文件的所有注释，返回命中（摸底用） */
export function findHedgesInCode(text, file = '') {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const c = commentOf(raw);
    if (c && isHedged(c)) out.push({ file, line: i + 1, text: c.slice(0, 140) });
  });
  return out;
}

/** 只取 diff 里新增的行（`+` 开头，排除 `+++`），并跳过新增行里的代码块内容 */
export function addedLines(diffText) {
  const out = [];
  let fence = false;
  for (const raw of String(diffText || '').split(/\r?\n/)) {
    if (raw.startsWith('+++') || raw.startsWith('---')) continue;
    if (!raw.startsWith('+')) continue;
    const line = raw.slice(1).trim();
    if (/^```/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    if (!line || /^>/.test(line)) continue;
    out.push(line);
  }
  return out;
}

/** 只取 diff 里新增的原始行（代码用：不能用 trim 后的 md 规则过滤注释标记） */
export function addedRawLines(diffText) {
  const out = [];
  for (const raw of String(diffText || '').split(/\r?\n/)) {
    if (raw.startsWith('+++') || raw.startsWith('---')) continue;
    if (!raw.startsWith('+')) continue;
    out.push(raw.slice(1));
  }
  return out;
}

const isMd = (f) => /\.md$/i.test(f);
const isCode = (f) => /\.(m?js)$/i.test(f);

export function stagedFiles(root = '.') {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd: path.resolve(root), encoding: 'utf8', windowsHide: true });
  return out.split(/\r?\n/).map((s) => s.trim()).filter((s) => isMd(s) || isCode(s));
}

/** 兼容旧名：只列 md */
export function stagedMarkdown(root = '.') {
  return stagedFiles(root).filter(isMd);
}

export function diffOf(root, file) {
  return execFileSync('git', ['diff', '--cached', '-U0', '--', file], { cwd: path.resolve(root), encoding: 'utf8', windowsHide: true });
}

/** staged：只看新增行（md 正文 + 代码注释） */
export function runStaged(root = '.') {
  const files = stagedFiles(root);
  const bad = [];
  const byKind = { md: 0, code: 0 };
  for (const f of files) {
    const d = diffOf(root, f);
    if (isMd(f)) {
      byKind.md++;
      for (const l of addedLines(d)) if (isHedged(l)) bad.push({ file: f, text: l.slice(0, 140) });
    } else {
      byKind.code++;
      for (const l of addedRawLines(d)) {
        const c = commentOf(l);
        if (c && isHedged(c)) bad.push({ file: f, text: c.slice(0, 140) });
      }
    }
  }
  return { ok: bad.length === 0, scanned: files.length, byKind, bad };
}

/** 提交说明：跳过 git 的 # 注释行，正文照 md 规则判 */
export function runMessage(file) {
  const text = fs.readFileSync(file, 'utf8');
  const body = text.split(/\r?\n/).filter((l) => !/^#/.test(l.trim())).join('\n');
  const bad = findHedges(body, path.basename(file));
  return { ok: bad.length === 0, bad };
}

/** all：全量摸底盘（不拦，只报） */
export function runAll(root = '.') {
  const base = path.resolve(root);
  const hits = [];
  const walk = (dir, code = false) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, code); continue; }
      const rel = path.relative(base, p).replace(/\\/g, '/');
      const txt = fs.readFileSync(p, 'utf8');
      if (!code) {
        if (!/\.md$/i.test(e.name)) continue;
        if (!/(^|[\\/])(docs|handoff)([\\/]|$)/.test(path.relative(base, dir))) continue;
        hits.push(...findHedges(txt, rel));
      } else {
        if (!isCode(e.name)) continue;
        hits.push(...findHedgesInCode(txt, rel));
      }
    }
  };
  for (const d of ['docs', 'handoff']) {
    const p = path.join(base, d);
    if (fs.existsSync(p)) walk(p, false);
  }
  for (const d of ['src', 'scripts']) {
    const p = path.join(base, d);
    if (fs.existsSync(p)) walk(p, true);
  }
  const byFile = {};
  for (const h of hits) byFile[h.file] = (byFile[h.file] || 0) + 1;
  return { total: hits.length, files: Object.keys(byFile).length, byFile, hits };
}

function argOf(name, fallback) {
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}

if (path.basename(process.argv[1] || '') === 'hedge-lint.mjs') {
  const root = argOf('--root', process.cwd());
  const json = process.argv.includes('--json');
  if (process.argv.includes('--msg')) {
    const r = runMessage(argOf('--msg', process.argv[process.argv.indexOf('--msg') + 1] || ''));
    if (json) console.log(JSON.stringify(r, null, 2));
    else if (r.ok) console.log('[模糊断言] ✓ 提交说明里没有「没查就敢说」的句子');
    else {
      console.error(`[模糊断言] ✗ 提交说明里 ${r.bad.length} 行是凭印象说的：`);
      for (const b of r.bad) console.error(`  · 第 ${b.line} 行  ${b.text}`);
      console.error('  做法：写成确定句，或补上能核对的东西（ADR 编号 / 命令 / 链接 / 实测数字）。');
    }
    process.exit(r.ok ? 0 : 1);
  }
  if (process.argv.includes('--all')) {
    const r = runAll(root);
    if (json) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(`[模糊断言] 全量 ${r.total} 处 / ${r.files} 个文件（md 正文 + 代码注释，报表用，不拦）`);
      Object.entries(r.byFile).sort((a, b) => b[1] - a[1]).slice(0, 8).forEach(([f, c]) => console.log(`  ${c}  ${f}`));
    }
    process.exit(0);
  }
  const r = runStaged(root);
  if (json) console.log(JSON.stringify(r, null, 2));
  else if (r.ok) console.log(`[模糊断言] ✓ 新增 ${r.scanned} 个文件（md ${r.byKind.md} / 代码 ${r.byKind.code}）里没有「没查就敢说」的句子`);
  else {
    console.error(`[模糊断言] ✗ ${r.bad.length} 行是凭印象说的，旁边没有可核对的东西：`);
    for (const b of r.bad) console.error(`  · ${b.file}  ${b.text}`);
    console.error('  做法：要么真去查（把 ADR 编号 / 能跑的命令 / 链接 / 实测数字写进去），要么把话说准（改成有依据的确定句）。');
  }
  process.exit(r.ok ? 0 : 1);
}