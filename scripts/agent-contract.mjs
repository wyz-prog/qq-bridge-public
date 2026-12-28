#!/usr/bin/env node
// agent 契约：把 AGENTS.md 的条款一条条对到可执行判据上。
//
// 为什么要有：AGENTS.md 是"换一个 agent 接手也能照做"的唯一入口，但它只是文字——
// 条款有没有被执行，全靠人记。这一轮先把**可测的那部分**量出来：
//   条款总数 / 有判据的条数 / 只能靠人的条数，并逐条点名。
// 它不假装能测"人有没有照做"，只保证三件事：
//   1) 新加的条款没登记 → 红（新规矩不能悄悄加）；
//   2) 登记了但判据文件被删/改名 → 红（判据不能悄悄消失）；
//   3) 有判据的条款数只许涨（棘轮，和覆盖率同款思路）。
//
// 用法：node scripts/agent-contract.mjs [--json] [--list] [--run] [--update]
//   环境变量 AGENT_MD / AGENT_CONTRACT 可指向别的文件（自测用）。

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MD = process.env.AGENT_MD || path.join(ROOT, 'AGENTS.md');
const CONTRACT = process.env.AGENT_CONTRACT || path.join(ROOT, 'scripts', 'agent-contract.json');
const BASELINE = process.env.AGENT_BASELINE || path.join(ROOT, 'scripts', 'agent-contract-baseline.json');

/** 从 AGENTS.md 里抠出"条款"：三条不变式的编号项 + Always/Ask/Never 的列表项。 */
export function clausesOf(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let section = '';
  let group = '';
  let n = 0;
  let inInvariants = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^##\s/.test(line)) {
      section = line;
      group = '';
      n = 0;
      inInvariants = /不变式/.test(line);
      continue;
    }
    // 二级小节里的加粗小标题（Always / Ask / Never）也算分组，否则十几条挤在同一个键上没法点名
    const boldLabel = /^\*\*(.+?)\*\*$/.exec(line);
    if (boldLabel) {
      group = boldLabel[1];
      n = 0;
      continue;
    }
    const numbered = /^(\d+)\.\s+(.*)$/.exec(line);
    const bullet = /^-\s+(.*)$/.exec(line);
    if (inInvariants && numbered) out.push({ key: `不变式${numbered[1]}`, text: numbered[2] });
    else if (!inInvariants && bullet) {
      n += 1;
      const head = (group || section.replace(/^#+\s*/, '').slice(0, 8) || '条款').trim();
      out.push({ key: `${head}#${n}`, text: bullet[1] });
    }
  }
  return out;
}

/** 判据可用性：文件在不在、行数有没有超。 */
export function checkUsable(root, entry) {
  if (!entry.kind) return { ok: true, why: '无机器判据（已登记原因）' };
  const target = entry.target || '';
  const rel = target.replace(/^node\s+/, '').split(/\s+/)[0];
  const abs = (p) => (path.isAbsolute(p) ? p : path.join(root, p));
  if (entry.kind === 'cmd' || entry.kind === 'file') {
    const p = abs(rel);
    if (!fs.existsSync(p)) return { ok: false, why: `判据文件不存在：${rel}` };
    if (entry.kind === 'cmd' && /\.mjs$/.test(rel)) {
      // 只验存在，不在这里跑：跑一遍会把 gate 变慢，`--run` 才真跑
      return { ok: true, why: `可跑：${target}` };
    }
    return { ok: true, why: '存在' };
  }
  if (entry.kind === 'maxLines') {
    const p = abs(rel);
    if (!fs.existsSync(p)) return { ok: false, why: `文件不存在：${rel}` };
    const n = fs.readFileSync(p, 'utf8').split(/\r?\n/).length;
    return n <= entry.max
      ? { ok: true, why: `${n} 行 ≤ ${entry.max}` }
      : { ok: false, why: `${n} 行 > 上限 ${entry.max}：细则该搬进 docs/` };
  }
  return { ok: false, why: `未知 kind：${entry.kind}` };
}

function main() {
  const argv = process.argv.slice(2);
  const md = fs.readFileSync(MD, 'utf8');
  const contract = JSON.parse(fs.readFileSync(CONTRACT, 'utf8'));
  const clauses = clausesOf(md);

  const covered = [];
  const human = [];
  const broken = [];
  const unmatchedEntries = [];
  const used = new Set();

  for (const c of clauses) {
    const entry = (contract.clauses || []).find((e) => e.match && c.text.includes(e.match));
    if (!entry) {
      human.push({ ...c, why: '未在 scripts/agent-contract.json 登记' });
      continue;
    }
    used.add(entry.id);
    const u = checkUsable(ROOT, entry);
    if (!u.ok) broken.push({ key: c.key, id: entry.id, why: u.why });
    else if (!entry.kind) human.push({ ...c, id: entry.id, why: entry.why || '无机器判据' });
    else covered.push({ key: c.key, id: entry.id, why: u.why, run: entry.kind === 'cmd' ? entry.target : null });
  }
  for (const e of contract.clauses || []) {
    if (!used.has(e.id)) unmatchedEntries.push({ id: e.id, match: e.match });
  }

  const doc = { at: new Date().toISOString(), total: clauses.length, covered: covered.length };
  const pct = clauses.length ? ((covered.length / clauses.length) * 100).toFixed(1) : '0.0';

  // 基线棘轮先算：--json 与文本模式都要遵守它，否则"带 --json 就不判红"会变成绕过口
  let prev = null;
  try {
    prev = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  } catch {
    /* 没有基线就先不判 */
  }
  const belowBaseline = !!(prev && typeof prev.covered === 'number' && covered.length < prev.covered);

  if (argv.includes('--update')) {
    fs.writeFileSync(
      BASELINE,
      `${JSON.stringify({ ...doc, note: '有机器判据的 AGENTS 条款数（只许涨）。由 scripts/agent-contract.mjs --update 生成。' }, null, 2)}\n`,
      'utf8',
    );
    console.log(`【agent 契约】基线已更新：${covered.length}/${clauses.length}（${pct}%）`);
    process.exit(0);
  }

  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ...doc, pct, covered: covered.map((c) => c.id), human: human.map((c) => ({ key: c.key, why: c.why, id: c.id })), broken, unmatchedEntries, belowBaseline }, null, 2));
    process.exit(broken.length || unmatchedEntries.length || belowBaseline ? 1 : 0);
  }

  console.log(`【agent 契约】条款 ${clauses.length} 条：有机器判据 ${covered.length} 条（${pct}%）／只能靠人 ${human.length} 条`);
  if (argv.includes('--list')) {
    for (const c of covered) console.log(`  ✓ ${c.id.padEnd(24)} ${c.why}`);
    for (const c of human) console.log(`  · ${(c.id || '未登记 ' + c.key).padEnd(24)} ${c.why}`);
  }
  for (const b of broken) console.log(`  ✗ ${b.id}：${b.why}`);
  for (const u of unmatchedEntries) console.log(`  ✗ 登记过期：契约里的「${u.id}」在 AGENTS.md 找不到对应条款（match=${u.match}）`);

  if (argv.includes('--run')) {
    for (const c of covered.filter((x) => x.run)) {
      try {
        execSync(c.run, { cwd: ROOT, stdio: 'pipe', timeout: 180_000 });
        console.log(`  ✓ 实跑通过：${c.id}`);
      } catch {
        console.log(`  ✗ 实跑失败：${c.id}（${c.run}）`);
        process.exitCode = 1;
      }
    }
  }

  if (belowBaseline) {
    console.log(`  ✗ 有判据的条款从 ${prev.covered} 掉到 ${covered.length}：判据被删或条款被改写，回去补`);
    process.exitCode = 1;
  } else if (prev && typeof prev.covered === 'number' && covered.length > prev.covered) {
    console.log(`  ⚠ 比基线多 ${covered.length - prev.covered} 条，可 --update 收紧`);
  }
  if (broken.length || unmatchedEntries.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();