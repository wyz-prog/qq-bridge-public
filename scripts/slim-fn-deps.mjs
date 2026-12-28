// 大型函数外移前的轻量依赖扫描（社区 codemod 思路的本地实现）
// 不做 AST 变换，只做：定位函数 → 跳过字符串/注释的括号配对 → 词法扫描自由变量。
// 用法: node scripts/slim-fn-deps.mjs appendMemoryV2 buildWakeSnapshotV2 ...
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'src', 'bridge.js'), 'utf8');
const names = process.argv.slice(2);

// 括号配对 / 词法扫描共用的状态机：返回 normal 段的字符流（字符串与注释换成空格）
function clean(text) {
  let out = '';
  let i = 0;
  let prev = ''; // 最近一个有效（非空白、非被跳过）字符
  const n = text.length;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && text[i] !== '\n') { out += ' '; i++; }
    } else if (c === '/' && d === '*') {
      out += '  '; i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { out += text[i] === '\n' ? '\n' : ' '; i++; }
      out += '  '; i += 2;
    } else if (c === "'" || c === '"') {
      const q = c; out += ' '; i++;
      while (i < n) {
        if (text[i] === '\\') { out += '  '; i += 2; continue; }
        if (text[i] === q) { out += ' '; i++; break; }
        out += text[i] === '\n' ? '\n' : ' '; i++;
      }
    } else if (c === '`') {
      out += ' '; i++;
      let tplDepth = 0;
      while (i < n) {
        if (text[i] === '\\') { out += '  '; i += 2; continue; }
        if (text[i] === "'" || text[i] === '"') {
          const q = text[i]; out += ' '; i++;
          while (i < n) {
            if (text[i] === '\\') { out += '  '; i += 2; continue; }
            if (text[i] === q) { out += ' '; i++; break; }
            out += ' '; i++;
          }
          continue;
        }
        if (text[i] === '`' && tplDepth === 0) { out += ' '; i++; break; }
        if (text[i] === '$' && text[i + 1] === '{') { tplDepth++; out += '  '; i += 2; continue; }
        if (text[i] === '}' && tplDepth > 0) { tplDepth--; out += ' '; i++; continue; }
        out += (tplDepth > 0 && text[i] !== '\n') ? text[i] : ' '; i++;
      }
    } else if (c === '/' && /[(,=:[!&|?{};]/.test(prev)) {
      // 正则字面量：跳过（否则 /mark_read/ 里的词会被当成自由变量）
      out += ' '; i++;
      let inClass = false;
      while (i < n) {
        if (text[i] === '\\') { out += '  '; i += 2; continue; }
        if (text[i] === '[') inClass = true;
        else if (text[i] === ']') inClass = false;
        else if (text[i] === '/' && !inClass) {
          out += ' '; i++;
          while (i < n && /[a-z]/i.test(text[i])) { out += ' '; i++; }
          break;
        }
        out += text[i] === '\n' ? '\n' : ' '; i++;
      }
    } else { out += c; if (!/\s/.test(c)) prev = c; i++; }
  }
  return out;
}

const BUILTINS = new Set(`await async break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof let new null of return super switch this throw true try typeof var void while with yield
undefined NaN Infinity globalThis process console JSON Math Date Object Array String Number Boolean Promise Symbol BigInt RegExp Error TypeError RangeError Map Set WeakMap WeakSet Intl Reflect Proxy
arguments eval static get set constructor from as default`.split(/\s+/).filter(Boolean));

function declNames(code) {
  const set = new Set();
  // 普通声明 + 解构声明
  const re = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*|[{][^}]*[}]|[\[][^\]]*[\]])/g;
  let m;
  while ((m = re.exec(code))) {
    const g = m[1];
    if (g[0] === '{' || g[0] === '[') {
      for (const part of g.slice(1, -1).split(',')) {
        const t = part.trim().replace(/^\.\.\./, '').split(/[:=]/)[0].trim();
        if (/^[A-Za-z_$][\w$]*$/.test(t)) set.add(t);
      }
    } else set.add(g);
  }
  // 函数/类声明 + catch 参数
  for (const re2 of [/\bfunction\s+([A-Za-z_$][\w$]*)/g, /\bclass\s+([A-Za-z_$][\w$]*)/g, /\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g]) {
    while ((m = re2.exec(code))) set.add(m[1]);
  }
  return set;
}

for (const name of names) {
  const re = new RegExp(`\\bfunction\\s+${name}\\s*\\(`);
  const hit = re.exec(src);
  if (!hit) { console.log(`${name}: NOT FOUND`); continue; }
  const tail = clean(src.slice(hit.index)); // 与截取段等长
  const openParen = hit[0].length - 1;
  // 参数结束：配对 ()
  let depth = 0, j = openParen, params = '';
  for (; j < tail.length; j++) {
    const c = tail[j];
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) { params = tail.slice(openParen + 1, j); j++; break; } }
  }
  // 函数体开始/结束：配对 {}
  while (tail[j] !== '{' && j < tail.length) j++;
  depth = 0;
  for (; j < tail.length; j++) {
    const c = tail[j];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { j++; break; } }
  }
  const raw = src.slice(hit.index, hit.index + j);
  const code = clean(raw);
  const locals = declNames(code);
  // 参数（简单名/默认值/解构）
  for (const part of params.split(',')) {
    const t = part.trim().replace(/^\.\.\./, '').split(/[=:]/)[0].trim();
    if (/^[A-Za-z_$][\w$]*$/.test(t)) locals.add(t);
  }
  const free = new Set();
  for (const m of code.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const t = m[0];
    if (BUILTINS.has(t) || locals.has(t)) continue;
    if (m.index > 0 && code[m.index - 1] === '.') continue; // 属性名
    if (code[m.index + t.length] === ':') continue; // 对象键
    free.add(t);
  }
  const lines = raw.split('\n').length;
  console.log(`\n${name}: ${lines} 行, 自由变量 ${free.size} 个`);
  console.log('  ' + [...free].sort().join(', '));
}
