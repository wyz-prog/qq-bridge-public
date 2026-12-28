// 技能库注册表漂移守卫（只读）：守护「注册表 index.json / 图书馆技能库目录 / 用户级 skills 目录」三者不漂移。
//
// 背景：本机有两套 skill 存储——
//   ① 用户级实际加载目录  ~/.workbuddy/skills/         （WorkBuddy 真正会 invoke 的）
//   ② 图书馆技能库 + 注册表 knowledge/.../技能库/ + index.json（三 agent 共用的知识沉淀）
// 用户约定「新增 skill 要登记技能库 index.json」，一旦漏登，三端就不同步且无人发现。
// 本命令把「有没有漏登 / 有没有幽灵条目 / 字段质量 / 命名不对称」变成一条只读可复跑的命令。
//
// ⚠ 头号坑（本脚本 v1 就踩过）：注册表 name 对应 SKILL.md frontmatter 的 name(slug)，
//   不是目录名！用目录名对比会产生大量假阳性。三源一律按 slug 对比。
//
// 纪律（沿用 audit-check-inventory 的口径）：
//   · 纯只读：只读目录与 index.json，不写、不删、不碰在途桥接。
//   · 元断言：关键文件/字段找不到 → 直接 FAIL 退出，绝不输出假绿报告。
//   · --strict：真漂移（幽灵/漏登/无SKILL.md/无frontmatter）→ 非 0；命名不对称只提示不算红。
//
// 用法：
//   node scripts/audit-skill-registry-drift.mjs            # 人类可读报告
//   node scripts/audit-skill-registry-drift.mjs --json     # 机读
//   node scripts/audit-skill-registry-drift.mjs --strict   # 真漂移则非 0

import fs from 'fs';
import path from 'path';
import os from 'os';

const HOME = os.homedir();
const WB = path.join(HOME, '.workbuddy').replace(/\\/g, '/');
const USER_ROOT = fs.existsSync(WB)
  ? (fs.readdirSync(WB).filter(n => n.startsWith('user-') &&
      fs.statSync(path.join(WB, n)).isDirectory())[0] || 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal')
  : 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal';
const U = `${WB}/skills`;
const KB = `${WB}/${USER_ROOT}/knowledge/00-图书馆自身/技能库`;
const IDX = `${KB}/index.json`;
const ROLES = 'D:/qq-bridge/roles';

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const strict = argv.includes('--strict');

// —— 元断言：任一关键源缺失即 FAIL ——
const missing = [U, KB, IDX].filter(p => !fs.existsSync(p));
if (missing.length) {
  const msg = `FAIL 关键源缺失：${missing.join(' | ')}`;
  if (asJson) console.log(JSON.stringify({ ok: false, error: msg }));
  else console.log(msg);
  process.exit(2);
}

let idx;
try { idx = JSON.parse(fs.readFileSync(IDX, 'utf8')); }
catch (e) {
  const msg = `FAIL index.json 解析失败：${e.message}`;
  if (asJson) console.log(JSON.stringify({ ok: false, error: msg }));
  else console.log(msg);
  process.exit(2);
}
if (!Array.isArray(idx.skills)) {
  const msg = 'FAIL index.json 缺 skills 数组（字段名不对称=静默失效）';
  if (asJson) console.log(JSON.stringify({ ok: false, error: msg }));
  else console.log(msg);
  process.exit(2);
}

const dirs = p => fs.readdirSync(p, { withFileTypes: true })
  .filter(d => d.isDirectory() && d.name !== 'node_modules').map(d => d.name);
// 用 frontmatter 的 name(slug) 作为唯一身份，绝不用目录名。
const slugOf = (dir, name) => {
  const f = `${dir}/${name}/SKILL.md`;
  if (!fs.existsSync(f)) return { slug: name, missingSk: true };
  const t = fs.readFileSync(f, 'utf8');
  const m = t.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return { slug: name, noFm: true };
  const nm = m[1].match(/^name:\s*['"]?([^\n'"\r]+)/m);
  return nm ? { slug: nm[1].trim() } : { slug: name, noName: true };
};
const rows = p => dirs(p).map(d => ({ dir: d, ...slugOf(p, d) }));
const userRows = rows(U);
const kbRows = rows(KB);
const userSlugs = userRows.map(r => r.slug);
const kbSlugs = kbRows.map(r => r.slug);
const reg = idx.skills.map(s => s.name);
const set = a => new Set(a);
const diff = (a, b) => a.filter(x => !set(b).has(x));

const r = {
  ok: true,
  counts: { registry: reg.length, kbSlugs: kbSlugs.length, userSlugs: userSlugs.length },
  regVsKb: { regNotOnDisk: diff(reg, kbSlugs), diskNotInReg: diff(kbSlugs, reg) },
  userVsReg: {
    installedNotReg: diff(userSlugs, reg),  // 真漏登：已装却没登记
    regNotInstalled: diff(reg, userSlugs),  // 登记了但本机没装（可能有意分离）
  },
  naming: {
    userDirNeSlug: userRows.filter(x => x.dir !== x.slug).map(x => `${x.dir}→${x.slug}`),
    kbDirNeSlug: kbRows.filter(x => x.dir !== x.slug).map(x => `${x.dir}→${x.slug}`),
    broken: [...userRows, ...kbRows].filter(x => x.missingSk || x.noFm || x.noName)
      .map(x => `${x.dir}(${x.missingSk ? '无SKILL.md' : x.noFm ? '无frontmatter' : '无name'})`),
  },
  quality: {
    emptyCases: idx.skills.filter(s => !s.cases || !s.cases.length).map(s => s.name),
    emptyCovers: idx.skills.filter(s => !s.covers || !s.covers.length).map(s => s.name),
    cnNames: reg.filter(n => /[\u4e00-\u9fa5]/.test(n)),
  },
  roles: {},
};

// 角色库：人格卡按 README 约定「只写人设、不写 frontmatter」，故无 frontmatter 不算缺陷。
if (fs.existsSync(ROLES)) {
  const files = fs.readdirSync(ROLES);
  r.roles = {
    cards: files.filter(f => f.endsWith('.md')),
    baks: files.filter(f => /\.bak/.test(f)).length,
    note: '人格卡无 frontmatter 属 README 既定契约，非缺陷；不套用角色库 frontmatter schema。',
  };
}

// 真漂移：幽灵 / 漏登 / 结构损坏。命名不对称、字段质量只提示不算红。
const hardDrift = r.regVsKb.regNotOnDisk.length + r.regVsKb.diskNotInReg.length
  + r.userVsReg.installedNotReg.length + r.naming.broken.length;
r.ok = hardDrift === 0;

if (asJson) {
  console.log(JSON.stringify(r, null, 2));
} else {
  const p = (label, arr) => console.log(`${label} (${arr.length}): ${arr.slice(0, 30).join(', ') || '（无）'}${arr.length > 30 ? ' …' : ''}`);
  console.log('=== 技能库注册表漂移守卫（按 frontmatter slug 对比）===');
  console.log(`注册表 ${r.counts.registry} | 图书馆 ${r.counts.kbSlugs} | 用户级 ${r.counts.userSlugs}（均按 slug）`);
  console.log('\n[注册表 ↔ 图书馆目录]');
  p('  幽灵条目（注册有/磁盘无）', r.regVsKb.regNotOnDisk);
  p('  漏登（磁盘有/注册无）', r.regVsKb.diskNotInReg);
  console.log('\n[用户级已装 ↔ 注册表]');
  p('  真漏登（已装未登记 → 需补登）', r.userVsReg.installedNotReg);
  p('  登记未装（可能有意分离，仅提示）', r.userVsReg.regNotInstalled);
  console.log('\n[命名不对称：目录名 ≠ slug，非漏登]');
  p('  用户级', r.naming.userDirNeSlug);
  p('  图书馆', r.naming.kbDirNeSlug);
  p('  结构损坏（无SKILL.md/无frontmatter/无name）', r.naming.broken);
  console.log('\n[字段质量（仅提示）]');
  p('  cases 为空', r.quality.emptyCases);
  p('  covers 为空', r.quality.emptyCovers);
  p('  中文 name（别名，非 slug）', r.quality.cnNames);
  console.log('\n[角色库]');
  console.log('  人格卡:', (r.roles.cards || []).join(', '), '| bak:', r.roles.baks);
  console.log('  ' + (r.roles.note || ''));
  console.log(`\n结论: ${r.ok ? 'GREEN 无真漂移' : `RED 真漂移=${hardDrift}`}`);
}

process.exit(strict && !r.ok ? 1 : 0);
