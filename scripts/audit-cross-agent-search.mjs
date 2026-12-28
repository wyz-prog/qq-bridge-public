// 跨 agent 检索合规审计（2026-11-20，补 kb-gate.js 收尾指令 3b 的缺口）
//
// 背景：3b 原本只是 kb-gate.js 里的一段 PowerShell 文字指令（"若当天有代码文件被改、
// 但检索戳不是今天 → 简报点名"），靠 agent 自觉执行，从未固化成可一键跑的检查；
// 监察组 w-mwkut1v9-bixf 观察期 0 次命中，判据本身写明"需改成强制跑"。
//
// 本脚本 = 3b 的可执行版，纯只读：只 stat 代码文件 mtime + 读 search-stamp*.json，
// 不写任何文件、不发请求、不碰在途桥接。三个 agent（trae/minimax/workbuddy）
// 各有 search-stamp.<agent>.json；某 agent 当天改了代码却没有当天戳 → 点名违规。
//
// 用法：
//   node scripts/audit-cross-agent-search.mjs                 # 审计（默认目录）
//   node scripts/audit-cross-agent-search.mjs --json          # 控制台友好 JSON
//   node scripts/audit-cross-agent-search.mjs --selftest      # 哨兵自检（喂合成样本）
//   node scripts/audit-cross-agent-search.mjs --root D:/x --stamp-dir D:/y
//
// 出口码：全合规 0 / 有违规 1 / 自检失败 1。永远绿的检查等于没有检查（经验第 8 条）。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const DEFAULT_ROOTS = [path.join(REPO, 'src'), path.join(REPO, 'scripts')];
const CODE_EXT = new Set(['.js', '.mjs', '.cjs']);
const AGENTS = ['trae', 'minimax', 'workbuddy'];
const STAMP_FILES = ['search-stamp.json', ...AGENTS.map((a) => `search-stamp.${a}.json`)];

function dayOf(d = new Date()) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

function parseArgs(argv) {
  const o = { _: [] };
  for (const a of argv) {
    const m = /^--([^=]+)=?(.*)$/.exec(a);
    if (m) o[m[1]] = m[2] === '' ? true : m[2];
    else o._.push(a);
  }
  return o;
}

/** 扫 roots 下当天（本地日）改动过的代码文件；只读 stat，不读正文。 */
export function scanChangedCode(roots, day, now = Date.now()) {
  const changed = [];
  const seen = new Set();
  for (const root of roots) {
    let st;
    try { st = fs.statSync(root); } catch { continue; }
    if (!st.isDirectory()) continue;
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (e.name === 'node_modules' || e.name === '.git' || e.name.startsWith('.trash')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { stack.push(p); continue; }
        if (!CODE_EXT.has(path.extname(e.name))) continue;
        // 备份文件（.bak-*）不算有效代码改动
        if (/\.bak(-|$)/.test(e.name)) continue;
        let s;
        try { s = fs.statSync(p); } catch { continue; }
        if (dayOf(new Date(s.mtimeMs)) !== day) continue;
        if (seen.has(p)) continue;
        seen.add(p);
        changed.push({ file: p, mtime: s.mtimeMs });
      }
    }
  }
  changed.sort((a, b) => b.mtime - a.mtime);
  return changed;
}

/** 读某 agent 的检索戳日期；缺失/损坏返回 null。 */
export function stampDate(stampDir, agent) {
  const file = path.join(stampDir, agent === 'default' ? 'search-stamp.json' : `search-stamp.${agent}.json`);
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    return String(o?.date ?? '');
  } catch { return null; }
}

/**
 * 审计核心。返回 { ok, day, changedCount, agents:[{agent,stampDate,compliant,reason}], violations }。
 * 合规定义：当天没有代码改动 → 无需戳（compliant=true, reason='no-code-change'）；
 *           有代码改动且戳日期==今天 → compliant=true；
 *           有代码改动但戳缺失/过期 → compliant=false（违规，需点名）。
 */
export function audit({ roots = DEFAULT_ROOTS, stampDir, day = dayOf(), changedOverride } = {}) {
  const stampBase = stampDir || path.join(os.homedir(), '.workbuddy', 'kb', '.state');
  const changed = Array.isArray(changedOverride) ? changedOverride : scanChangedCode(roots, day);
  const changedCount = changed.length;
  const agents = AGENTS.map((a) => {
    const sd = stampDate(stampBase, a);
    let compliant, reason;
    if (changedCount === 0) { compliant = true; reason = 'no-code-change'; }
    else if (sd === day) { compliant = true; reason = 'stamp-today'; }
    else if (sd === null) { compliant = false; reason = 'stamp-missing'; }
    else { compliant = false; reason = `stamp-stale:${sd}`; }
    return { agent: a, stampDate: sd, compliant, reason };
  });
  const violations = agents.filter((a) => !a.compliant);
  return { ok: violations.length === 0, day, changedCount, changed: changed.slice(0, 8), agents, violations };
}

function fmt(r) {
  const lines = [];
  lines.push(`跨 agent 检索合规（${r.day}）：当天改动代码 ${r.changedCount} 个文件`);
  if (r.changed.length) lines.push(`  改动样例：${r.changed.slice(0, 3).map((c) => path.basename(c.file)).join('、')}`);
  for (const a of r.agents) {
    const mark = a.compliant ? 'OK' : '违规';
    const detail = a.reason === 'no-code-change' ? '当天无代码改动'
      : a.reason === 'stamp-today' ? '戳是今天'
      : a.reason === 'stamp-missing' ? '无检索戳'
      : `戳过期（${a.stampDate || '无'}）`;
    lines.push(`  [${mark}] ${a.agent}：${detail}`);
  }
  if (r.violations.length) {
    lines.push(`→ ${r.violations.length} 个 agent 当天改了代码却没落今日检索戳，收尾简报需点名：` +
      r.violations.map((a) => a.agent).join('、'));
  } else {
    lines.push('→ 全部合规。');
  }
  return lines.join('\n');
}

/** 哨兵自检：合成 today/old-day 的样本，验证违规能判红、合规能判绿、无改动不误报。 */
export function selftest() {
  const results = [];
  const check = (name, cond) => results.push({ name, pass: !!cond });
  const today = dayOf();
  const old = dayOf(new Date(Date.now() - 3 * 86400000));
  const base = { roots: [], day: today };

  // ① 无代码改动：即使戳全缺，也不算违规（不误报）
  const r1 = audit({ ...base, stampDir: '/nonexistent', changedOverride: [] });
  check('无代码改动→全合规', r1.ok && r1.violations.length === 0);
  check('无代码改动→reason=no-code-change', r1.agents.every((a) => a.reason === 'no-code-change'));

  // ② 有改动 + 某 agent 戳缺失 → 必须判红（哨兵能变红）
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cas-selftest-'));
  try {
    fs.writeFileSync(path.join(tmp, 'search-stamp.trae.json'), JSON.stringify({ date: today }));
    fs.writeFileSync(path.join(tmp, 'search-stamp.minimax.json'), JSON.stringify({ date: old }));
    // workbuddy 戳故意不写
    const r2 = audit({ ...base, stampDir: tmp, changedOverride: [{ file: 'x.js', mtime: Date.now() }] });
    check('有改动→整体判红', r2.ok === false && r2.violations.length === 2);
    check('旧戳 minimax 被点名', r2.violations.some((a) => a.agent === 'minimax' && a.reason.startsWith('stamp-stale')));
    check('缺戳 workbuddy 被点名', r2.violations.some((a) => a.agent === 'workbuddy' && a.reason === 'stamp-missing'));
    check('今日戳 trae 未被点名', !r2.violations.some((a) => a.agent === 'trae'));
    check('违规清单只含真违规', r2.violations.length === 2 && r2.violations.every((a) => a.agent !== 'trae'));

    // ③ 三戳齐全且今天 → 全绿
    fs.writeFileSync(path.join(tmp, 'search-stamp.minimax.json'), JSON.stringify({ date: today }));
    fs.writeFileSync(path.join(tmp, 'search-stamp.workbuddy.json'), JSON.stringify({ date: today }));
    const r3 = audit({ ...base, stampDir: tmp, changedOverride: [{ file: 'x.js', mtime: Date.now() }] });
    check('三戳齐全→全绿', r3.ok && r3.violations.length === 0);
    check('全绿时每人 stamp-today', r3.agents.every((a) => a.reason === 'stamp-today'));

    // ④ 损坏的戳 JSON 视为缺失（不崩、判红）
    fs.writeFileSync(path.join(tmp, 'search-stamp.trae.json'), '{bad json');
    const r4 = audit({ ...base, stampDir: tmp, changedOverride: [{ file: 'x.js', mtime: Date.now() }] });
    check('坏戳不崩且判红', r4.ok === false && r4.violations.some((a) => a.agent === 'trae' && a.reason === 'stamp-missing'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const pass = results.filter((r) => r.pass).length;
  const fail = results.length - pass;
  for (const r of results) console.log(`  ${r.pass ? 'PASS' : 'FAIL'} ${r.name}`);
  console.log(`哨兵自检：${pass} PASS / ${fail} FAIL`);
  return { ok: fail === 0, pass, fail, results };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selftest) {
    const r = selftest();
    process.exitCode = r.ok ? 0 : 1;
    return;
  }
  const opts = {};
  if (args.root) opts.roots = String(args.root).split(',').map((p) => path.resolve(p));
  if (args['stamp-dir']) opts.stampDir = path.resolve(String(args['stamp-dir']));
  const r = audit(opts);
  if (args.json) console.log(JSON.stringify(r, null, 1));
  else console.log(fmt(r));
  process.exitCode = r.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
