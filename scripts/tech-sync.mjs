#!/usr/bin/env node
// 把案例库的技术复盘做成"可注入的候选池"（2026-12-13，ADR-0049 第一步落地）
//
// 为什么单独一个池：现网注入池（state/experience/policy.json）203 条里零技术经验，
// 全是待人话术；而群里聊的全是代码。技术知识沉在 knowledge-base/cases 244 篇里，
// 从来没进过注入路径。硬塞进主池会让两边混在一起没法回退，所以先落一个独立池，
// 由 experience-semantic.js 按开关（shadow/on）决定要不要参与。
//
// 收料的硬条件（防止话术类混进来）：正文或 frontmatter 里必须出现技术专名
// （带扩展名的路径，或 node/npm/git/pwsh/python 开头的命令）。纯叙述型案例（"说好要发表情-结果没发"）
// 一条都进不来 —— 这条闸是 ADR-0046 之前"图抽不出边"教的那一课。
//
// 用法：node scripts/tech-sync.mjs [--dry-run]
// 输出：state/experience/tech-policy.json（gitignore 的 state 下，不进库）

import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

const ROOT = path.resolve(import.meta.dirname, '..');
const CASES = path.join(ROOT, 'knowledge-base', 'cases');
const OUT = path.join(ROOT, 'state', 'experience', 'tech-policy.json');
const DRY = process.argv.includes('--dry-run');

const TECH_RE = /[\w.-]+\.(?:js|mjs|cjs|ts|json|md|yml|yaml|db|html|css|txt|ps1|py)|\b(?:node|npm|npx|pnpm|git|python|python3|pwsh|powershell|sqlite3?|redis|ollama|curl)\b/i;

/** 从「# 解法」段抽一句做法；抽不到退到根因；再退到标题。 */
function pickAction(body, title) {
  const sec = (name) => {
    const lines = body.split(/\r?\n/);
    const i = lines.findIndex((l) => new RegExp(`^#{1,4}\\s*${name}`).test(l));
    if (i < 0) return '';
    const buf = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (/^#{1,4}\s/.test(lines[j])) break;
      const t = lines[j].replace(/^[-*\d.、\s]+/, '').trim();
      if (t && !t.startsWith('|') && t.length > 6) buf.push(t);
    }
    return buf.join(' ').replace(/\s+/g, ' ').trim();
  };
  const fix = sec('解法') || sec('修法') || sec('怎么修');
  const cause = sec('根因') || sec('原因');
  const src = fix || cause || title;
  const first = src.split(/(?<=[。；;])\s*/)[0] || src;
  return first.slice(0, 120).replace(/^["'「]+|["'」]+$/g, '');
}

const out = [];
const skipped = [];
for (const f of fs.readdirSync(CASES).filter((n) => n.endsWith('.md'))) {
  const raw = fs.readFileSync(path.join(CASES, f), 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  let fm = {};
  try { fm = m ? (yaml.load(m[1]) || {}) : {}; } catch { fm = {}; }
  const body = m ? raw.slice(m[0].length) : raw;
  const title = String(fm.title || path.basename(f, '.md')).replace(/^["']|["']$/g, '').trim();
  const caseId = path.basename(f, '.md');
  if (!TECH_RE.test(body) && !TECH_RE.test(title) && !TECH_RE.test(String(fm.anchors || ''))) {
    skipped.push(caseId);
    continue;
  }
  const symptoms = Array.isArray(fm.symptom) ? fm.symptom.map(String) : (fm.symptom ? [String(fm.symptom)] : []);
  out.push({
    id: `tech:${caseId}`,
    scene: [title, ...symptoms].join(' ').replace(/\s+/g, ' ').trim().slice(0, 160),
    action: pickAction(body, title),
    outcome: 'good',
    tags: ['技术', '案例'],
    layer: 'candidate',           // 进候选层：可被召回，但不会跳进 strategy
    weight: 0.6,
    conf: 0.6,
    source: { kind: 'file', ref: `knowledge-base/cases/${f}`, trust: 0.6 },
    caseId,
    when: '同类技术故障重现时'
  });
}

const payload = { version: 1, updatedAt: Date.now(), items: out };
if (DRY) {
  console.log(`[tech-sync] dry-run：可入池 ${out.length} 篇 · 跳过 ${skipped.length} 篇（无技术专名）`);
  console.log(out.slice(0, 4).map((x) => `  · ${x.scene.slice(0, 40)} → ${x.action.slice(0, 50)}`).join('\n'));
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload), 'utf8');
  console.log(`[tech-sync] 已写入 ${path.relative(ROOT, OUT)}：${out.length} 条（跳过 ${skipped.length} 篇无技术专名）`);
}
