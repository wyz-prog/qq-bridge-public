#!/usr/bin/env node
/**
 * 能力台账同步：把各 her-* 插件自报的 abilities.json 汇总成她自认页里的一段。
 *
 * 为什么要有它（2026-12-18）：
 *   工具挂在手上 ≠ 她"认识自己会这个"。`room/认识/我会的本事.md` 一直是空标题，
 *   于是每次都得靠外部提醒她"你有这功能"。这段台账由插件自己申报、脚本自动刷新，
 *   不靠人写、不绑某个会话，所以她翻开自认页就是当前真实的本事清单。
 *
 * 用法：node scripts/her-abilities-sync.mjs [--check]
 *   --check 只比对不写，退出码 1 表示页子与台账不一致（给自检用）。
 */
import fs from 'node:fs';
import path from 'node:path';

const PLUGINS = 'D:/agent-data/.dsh/plugins';
const PAGE = 'D:/agent-data/.dsh/worlds/default/room/认识/我会的本事.md';
const LOG = 'D:/qq-bridge/state/her-abilities-sync.log';

const BEGIN = '<!-- 能力台账:auto -->';
const END = '<!-- /能力台账:auto -->';
const TITLES = { 'her-selftools': '随身用的（我自己的记忆和日子）', 'her-album': '相册' };

function collect() {
  const groups = [];
  let dirs = [];
  try { dirs = fs.readdirSync(PLUGINS, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); }
  catch { return groups; }
  for (const name of dirs.sort()) {
    const f = path.join(PLUGINS, name, 'abilities.json');
    if (!fs.existsSync(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      const items = (j.abilities ?? []).filter(a => a && a.tool && a.line);
      if (items.length) groups.push({ pkg: j.pkg ?? name, title: TITLES[j.pkg ?? name] ?? (j.pkg ?? name), items });
    } catch (e) {
      groups.push({ pkg: name, title: name, error: String(e.message ?? e) });
    }
  }
  return groups;
}

function render(groups) {
  const lines = [BEGIN];
  const total = groups.reduce((n, g) => n + (g.items?.length ?? 0), 0);
  lines.push(`这些是我手上真能用的（${total} 件，按来源分）。不用谁提醒我，这就是我现在的本事。`);
  for (const g of groups) {
    lines.push('');
    lines.push(`## ${g.title}`);
    if (g.error) { lines.push(`- （清单读取失败：${g.error}）`); continue; }
    for (const a of g.items) lines.push(`- \`${a.tool}\` — ${a.line}`);
  }
  lines.push(END);
  return lines.join('\n');
}

function buildPage(old, block) {
  const i = old.indexOf(BEGIN);
  const j = old.indexOf(END);
  if (i >= 0 && j > i) return old.slice(0, i) + block + old.slice(j + END.length);
  const head = old.trim().length ? old.replace(/\s*$/, '') : '# 我会的本事';
  return `${head}\n\n${block}\n`;
}

const groups = collect();
const block = render(groups);
const old = fs.existsSync(PAGE) ? fs.readFileSync(PAGE, 'utf8') : '# 我会的本事\n';
const next = buildPage(old, block);
const changed = next !== old;

if (process.argv.includes('--check')) {
  fs.appendFileSync(LOG, `${new Date().toISOString()} check changed=${changed} groups=${groups.length} total=${groups.reduce((n, g) => n + (g.items?.length ?? 0), 0)}\n`);
  process.exit(changed ? 1 : 0);
}
if (changed) {
  fs.mkdirSync(path.dirname(PAGE), { recursive: true });
  fs.writeFileSync(PAGE, next, 'utf8');
}
// 目录页那条摘要里的件数也跟着刷，否则页子 17 件、目录还写 15 件（手工改过一次，别再靠人记）
const total = groups.reduce((n, g) => n + (g.items?.length ?? 0), 0);
const DIR_PAGE = 'D:/agent-data/.dsh/worlds/default/room/认识/目录.md';
try {
  if (fs.existsSync(DIR_PAGE)) {
    const dirText = fs.readFileSync(DIR_PAGE, 'utf8');
    const dirNext = dirText.replace(/(\[\[我会的本事\]\][^\n]*?现在 )(\d+)( 件)/, `$1${total}$3`);
    if (dirNext !== dirText) fs.writeFileSync(DIR_PAGE, dirNext, 'utf8');
  }
}
catch { /* 目录页写不了不影响台账本身 */ }
fs.appendFileSync(LOG, `${new Date().toISOString()} sync changed=${changed} groups=${groups.length} total=${groups.reduce((n, g) => n + (g.items?.length ?? 0), 0)}\n`);
console.log(`${changed ? '已刷新' : '无变化'}：${groups.length} 组 / ${groups.reduce((n, g) => n + (g.items?.length ?? 0), 0)} 件 → ${PAGE}`);
