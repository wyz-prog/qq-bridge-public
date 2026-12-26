// 防复发检查的核心逻辑：node:test 的 test()/it()/describe() 回调里禁止直接写 process.exitCode。
// 背景：node --test --experimental-test-coverage 下，测试中途改 exitCode 会让 IPC 消息不完整，
// runner 报 `Unable to deserialize cloned data due to invalid or unsupported version`
// （看着像 node 版本问题，实际是本进程把通道写脏了）。12-19 在 test-butler-watchlist 栽过一次。
// 允许的写法：回调内先 `const before = process.exitCode;`，收尾再 `process.exitCode = before;`（先存后还）。
import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';

const OWNERS = new Set(['test', 'it', 'describe']);

function walk(node, fn) {
  if (!node || typeof node.type !== 'string') return;
  fn(node);
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'start' || k === 'end' || k === 'parent') continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c, fn); }
    else if (v && typeof v.type === 'string') walk(v, fn);
  }
}

// 单个源码里找「回调内直接写 exitCode」
export function scanSource(src, fileName = '<inline>') {
  const bad = [];
  let testCalls = 0;
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true }); }
  catch { return { bad, testCalls, parsed: false }; } // 语法错交给 syntax gate

  const lines = src.split(/\r?\n/);
  const seen = new Set(); // describe 里套 it 时，同一处会被内外两层各扫一遍，按行去重
  walk(ast, (n) => {
    if (n.type !== 'CallExpression') return;
    const callee = n.callee;
    const name = callee?.type === 'Identifier' ? callee.name
      : callee?.type === 'MemberExpression' && callee.property?.type === 'Identifier' ? callee.property.name : null;
    if (!OWNERS.has(name)) return;
    testCalls++;

    const saved = new Set();
    walk(n, (m) => {
      if (m.type === 'VariableDeclarator' && m.id?.type === 'Identifier'
        && m.init?.type === 'MemberExpression' && m.init.object?.name === 'process'
        && m.init.property?.name === 'exitCode') saved.add(m.id.name);
    });

    walk(n, (m) => {
      if (m.type !== 'AssignmentExpression') return;
      const L = m.left;
      if (!(L?.type === 'MemberExpression' && L.object?.name === 'process' && L.property?.name === 'exitCode')) return;
      const R = m.right;
      if (R?.type === 'Identifier' && saved.has(R.name)) return; // 先存后还，安全
      const key = `${fileName}:${m.loc.start.line}`;
      if (seen.has(key)) return;
      seen.add(key);
      bad.push(`${key}  ${(lines[m.loc.start.line - 1] || '').trim().slice(0, 80)}`);
    });
  });
  return { bad, testCalls, parsed: true };
}

// 扫目录下所有 test-*.mjs
export function scanDir(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^test-.*\.mjs$/.test(f));
  const bad = [];
  let checked = 0;
  let testCalls = 0;
  for (const f of files) {
    let src;
    try { src = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
    const r = scanSource(src, f);
    if (!r.parsed) continue;
    checked++;
    testCalls += r.testCalls;
    bad.push(...r.bad);
  }
  return { bad, checked, testCalls, files: files.length };
}