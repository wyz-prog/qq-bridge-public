// 静态检查：每个 bridgeHarness() 句柄都必须 h.close()，且要 close 在「一定会执行」的路径上
//
// 背景（2026-11-07）：bridge.js 启动时会对 config.json 挂 fs.watchFile，其 StatWatcher 会
// 一直占着事件循环。harness.close() 现在会 fs.unwatchFile 摘掉它；但**前提是测试真的调了
// close()**，而且**错误路径上也调到了**。漏调的症状：进程跑完不退出 → 审计把它当超时判红
// （表现像"测试崩了"），很难第一时间想到是句柄没关。
//
// 判据（2026-11-08 升级为「路径级」）：
//   1) 找出文件里 `X = await bridgeHarness(...)` 的所有句柄变量 X（含 const/let/var）；
//   2) 每个 X 必须在文件里出现 `X.close(`；
//   3) 看每次 close 落在哪种块里，分档：
//        OK(finally)  —— 在 finally 里：最好，成功/失败都关
//        OK(swallow)  —— 在`try { await h.close(); } catch {}`里：标准"吞掉关闭错误"写法
//        OK(tail)     —— 顶层/函数尾无条件执行：正常路径能关（抛异常时靠进程非 0 退出）
//        WARN(cond)   —— 只在 if/else/for/while 分支里：能拿到绿，但别的分支漏句柄
//        WARN(try)    —— 在 try 里、且前面还有别的语句：前面一抛就跳过 close
//   4) 完全没 close：有 process.exit 兜底记 WARN（进程能退，运行期漏句柄）；
//      连 exit 都没有记 ERROR（会挂到外层 timeout）。
//
// 实现：先把注释/字符串遮成空格（长度不变、索引不漂），再做 {} 配平，
// 这样块归属判断不会被字符串里的花括号、注释里的关键字带偏。
//
// 退出码：有 ERROR → 1；只有 WARN/INFO → 0（不阻断，只提示）；全绿 → 0。

import fs from 'node:fs';
import path from 'node:path';

// ---- 把注释与字符串替换成空格，保持长度与索引不变 ----
function maskCommentsAndStrings(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  let state = 'code'; // code | line | block | sq | dq | tpl
  const blank = (k, ch) => { out[k] = ch === '\n' ? '\n' : ' '; };
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (state === 'code') {
      if (c === '/' && c2 === '/') { blank(i); blank(i + 1); i += 2; state = 'line'; continue; }
      if (c === '/' && c2 === '*') { blank(i); blank(i + 1); i += 2; state = 'block'; continue; }
      if (c === '"') { blank(i); i++; state = 'dq'; continue; }
      if (c === "'") { blank(i); i++; state = 'sq'; continue; }
      if (c === '`') { blank(i); i++; state = 'tpl'; continue; }
      i++; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; i++; continue; }
      blank(i); i++; continue;
    }
    if (state === 'block') {
      if (c === '*' && c2 === '/') { blank(i); blank(i + 1); i += 2; state = 'code'; continue; }
      blank(i, c); i++; continue;
    }
    if (state === 'dq' || state === 'sq' || state === 'tpl') {
      const quote = state === 'dq' ? '"' : state === 'sq' ? "'" : '`';
      if (c === '\\') { blank(i, c); if (i + 1 < n) blank(i + 1, src[i + 1]); i += 2; continue; }
      if (c === quote) { blank(i); i++; state = 'code'; continue; }
      blank(i, c); i++; continue;
    }
  }
  return out.join('');
}

// 从 `{` 所在位置往前，判断这个块是什么块
function blockKind(masked, openIdx) {
  let j = openIdx - 1;
  while (j >= 0 && /\s/.test(masked[j])) j--;
  if (j < 0) return 'block';
  if (masked[j] === '>') { // 可能是 =>
    let k = j - 1;
    while (k >= 0 && /\s/.test(masked[k])) k--;
    if (masked[k] === '=') return 'arrow';
  }
  if (masked[j] === ')') { // if (...)/for (...)/while (...)/function (...) { ... }
    let depth = 0;
    let k = j;
    for (; k >= 0; k--) {
      if (masked[k] === ')') depth++;
      else if (masked[k] === '(') { depth--; if (depth === 0) break; }
    }
    const head = masked.slice(Math.max(0, k - 24), k);
    const w = /([A-Za-z_$][\w$]*)\s*$/.exec(head);
    return w ? w[1] : 'call';
  }
  const head = masked.slice(Math.max(0, j - 24), j + 1);
  const w = /([A-Za-z_$][\w$]*)\s*$/.exec(head);
  return w ? w[1] : 'block';
}

function findBlocks(masked) {
  const stack = [];
  const blocks = [];
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if (c === '{') stack.push(i);
    else if (c === '}') {
      const open = stack.pop();
      if (open === undefined) continue;
      blocks.push({ open, close: i, kind: blockKind(masked, open) });
    }
  }
  return blocks;
}

// 按「最内层优先」返回包住 idx 的所有块
function enclosingBlocks(blocks, idx) {
  return blocks
    .filter((b) => b.open < idx && idx < b.close)
    .sort((a, b) => (a.close - a.open) - (b.close - b.open));
}

const COND = new Set(['if', 'else', 'for', 'while', 'switch', 'case']);

// 判断一次 close 的可靠性档位
function classifyClose(masked, blocks, idx) {
  const chain = enclosingBlocks(blocks, idx);
  const kinds = chain.map((b) => b.kind);
  if (kinds.includes('finally')) return { level: 'ok', label: 'finally' };
  if (kinds.some((k) => COND.has(k))) return { level: 'warn', label: 'cond', kinds };
  const tryIdx = kinds.indexOf('try');
  if (tryIdx !== -1) {
    // 看最内层 try 块里、close 之前还有没有别的语句（有就可能在它那抛，从而跳过 close）
    const tryBlock = chain[tryIdx];
    // 注意去掉 `await`：`try { await h.close(); } catch {}` 这种标准写法里，
    // close 前面唯一的"词"就是 await，不能算"还有别的语句"。
    const before = masked
      .slice(tryBlock.open + 1, idx)
      .replace(/\s+/g, '')
      .replace(/^(await)?/, '')
      .replace(/^;/, '');
    if (before === '') return { level: 'ok', label: 'swallow' };
    return { level: 'warn', label: 'try', kinds };
  }
  return { level: 'ok', label: 'tail' };
}

const dir = path.join(process.cwd(), 'scripts');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort();

const rows = [];
let errors = 0;
let warns = 0;
const okLabels = { finally: 0, swallow: 0, tail: 0 };

for (const f of files) {
  const full = path.join(dir, f);
  const src = fs.readFileSync(full, 'utf8');
  if (!/audit-bridge-harness/.test(src)) continue; // 只用 harness 的脚本才相关
  if (f === 'lint-harness-close.mjs') continue; // 本脚本自身不跑 harness（只做文本分析）

  const masked = maskCommentsAndStrings(src);
  const blocks = findBlocks(masked);

  // 句柄变量：X = await bridgeHarness(...)（负向后顾，排除 obj.X = 这类）
  // 注意在 masked 上匹配：注释里写的示例代码不算数
  const vars = new Set();
  let assignedCalls = 0;
  const reAssign = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=\s*await\s+bridgeHarness\s*\(/g;
  let m;
  while ((m = reAssign.exec(masked))) { vars.add(m[1]); assignedCalls++; }

  // 内联用法：await bridgeHarness() 没赋给变量（无法静态追 close）。
  // 注意不能拿「调用数 − 变量个数」算：同一个变量名在循环/辅助函数里赋值多次时，
  // 变量是 Set 只算 1 个，调用却有 N 次，会全部误报成"没赋给变量"。
  const callCount = (masked.match(/(?<![\w$.])bridgeHarness\s*\(/g) || []).length;
  // 工厂写法 `const mk = () => bridgeHarness({...})` 不是立即调用，不算内联
  const factoryCalls = (masked.match(/=>\s*bridgeHarness\s*\(/g) || []).length;
  const inlineCalls = Math.max(0, callCount - assignedCalls - factoryCalls);

  const missing = [];
  const risky = [];
  const landed = [];
  for (const v of vars) {
    // 允许可选链 h?.close()；也允许属性访问 a.h.close()（句柄常从函数返回后挂在对象上关闭）
    const closeRe = new RegExp(`(?<![\\w$])${v.replace(/[$]/g, '\\$&')}\\s*\\??\\.\\s*close\\s*\\(`, 'g');
    const hits = [];
    let mm;
    while ((mm = closeRe.exec(masked))) hits.push(mm.index);
    if (!hits.length) { missing.push(v); continue; }
    // 同一个变量多次 close：取最稳的那次
    const levels = hits.map((idx) => classifyClose(masked, blocks, idx));
    const warn = levels.find((l) => l.level === 'warn');
    if (warn) risky.push(`${v}.close() 在 ${warn.label} 路径上`);
    else landed.push(levels[0].label);
  }

  const hasExit = /process\.exit\s*\(/.test(src);

  if (missing.length) {
    if (hasExit) warns++;
    else errors++;
    rows.push({
      f,
      status: hasExit ? 'WARN' : 'ERROR',
      detail: `句柄 ${missing.join(',')} 未 close()${hasExit ? '（靠 process.exit 兜底）' : '（无 exit 兜底，会挂）'}`,
    });
  } else if (risky.length) {
    warns++;
    rows.push({ f, status: 'WARN', detail: risky.join('；') });
  } else if (inlineCalls > 0) {
    rows.push({ f, status: 'INFO', detail: `${inlineCalls} 处 bridgeHarness() 未赋给变量，无法静态确认 close` });
  } else if (vars.size > 0) {
    const label = landed.includes('finally') ? 'finally' : landed.includes('swallow') ? 'swallow' : 'tail';
    okLabels[label]++;
    rows.push({ f, status: 'OK', detail: `${vars.size} 个句柄已 close()（${landed.join('/')}）` });
  }
}

const pad = (s, n) => String(s).padEnd(n);
console.log('bridgeHarness 句柄 close() 检查（路径级）');
console.log('='.repeat(78));
for (const r of rows) {
  const mark = r.status === 'OK' ? '✓' : r.status === 'ERROR' ? '✗' : r.status === 'WARN' ? '⚠' : 'ℹ';
  console.log(`${mark} ${pad(r.status, 5)} ${pad(r.f, 34)} ${r.detail}`);
}
console.log('='.repeat(78));
console.log(`共检查 ${rows.length} 个用到 harness 的脚本：ERROR ${errors} · WARN ${warns}`);
console.log(`close 落位：finally ${okLabels.finally} · swallow ${okLabels.swallow} · tail ${okLabels.tail}`);
if (errors) process.exitCode = 1;
