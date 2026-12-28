#!/usr/bin/env node
// scripts/agent-contract.mjs 的自测：判据必须能红，也必须能不红。
// 用 AGENT_MD / AGENT_CONTRACT / AGENT_BASELINE 指向临时文件，绝不碰仓库里的真契约。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, '')), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-contract-'));

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const write = (name, content) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, content, 'utf8');
  return p;
};

// 一份最小 AGENTS.md：一条不变式 + 三个列表项
const MD = `# 入口

## 一、三条不变式

1. **甲不变式**：说明一。
2. **乙不变式**：说明二。

## 二、Always / Ask / Never

- 改 \`src/\` 之后重启。
- 删文件先问。
- 别的都不许。
`;

const MD_PATH = write('AGENTS.md', MD);
const BASELINE = path.join(tmp, 'baseline.json');
const run = (contract, extraEnv = {}, args = []) => {
  const c = write(`c-${Math.random().toString(36).slice(2)}.json`, JSON.stringify(contract));
  const r = spawnSync(process.execPath, ['scripts/agent-contract.mjs', '--json', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, AGENT_MD: MD_PATH, AGENT_CONTRACT: c, AGENT_BASELINE: BASELINE, ...extraEnv },
  });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { j = null; }
  return { status: r.status, json: j, out: `${r.stdout}${r.stderr}` };
};

// 1) 全部未登记：解析出条款，但一条判据都没有（不红，只是很难看）
let r = run({ clauses: [] });
ok('条款被解析出来（2 条不变式 + 3 条列表项）', r.json?.total === 5, `total=${r.json?.total}`);
ok('全未登记时不判红（只是点名）', r.status === 0, r.out.slice(-300));
ok('未登记条目被点名', (r.json?.human || []).every((h) => /未在/.test(h.why)));

// 2) 登记了但判据文件不存在：必须红
r = run({ clauses: [{ id: 'x', match: '甲不变式', kind: 'cmd', target: 'node scripts/不存在的脚本.mjs' }] });
ok('判据文件不存在 → 红', r.status === 1);
ok('红的时候说清哪个文件不在', (r.json?.broken || []).some((b) => /不存在/.test(b.why)), r.out.slice(-300));

// 3) match 找不到条款：登记过期，必须红
r = run({ clauses: [{ id: 'ghost', match: '这句话不在文档里', kind: null, why: 'x' }] });
ok('登记过期 → 红', r.status === 1);
ok('过期条目被点名', (r.json?.unmatchedEntries || []).some((u) => u.id === 'ghost'), r.out.slice(-300));

// 4) maxLines 超限：必须红；没超：放行
const big = write('big.md', 'a\nb\nc\nd\ne\n');
r = run({ clauses: [{ id: 'lines', match: '乙不变式', kind: 'maxLines', target: big, max: 3 }] });
ok('行数超上限 → 红', r.status === 1, JSON.stringify(r.json?.broken));
r = run({ clauses: [{ id: 'lines', match: '乙不变式', kind: 'maxLines', target: big, max: 99 }] });
ok('行数没超 → 放行', r.status === 0);

// 5) file 类判据：存在就行
r = run({ clauses: [{ id: 'f', match: '删文件先问', kind: 'file', target: big }] });
ok('file 类判据存在 → 算有判据', r.status === 0 && (r.json?.covered || []).includes('f'));

// 6) 基线棘轮：有判据条款数掉下来必须红
fs.writeFileSync(BASELINE, JSON.stringify({ covered: 2 }), 'utf8');
r = run({ clauses: [{ id: 'f', match: '删文件先问', kind: 'file', target: big }] });
ok('有判据条款数低于基线 → 红', r.status === 1, r.out.slice(-200));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${fail ? '✗' : '✓'} ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);