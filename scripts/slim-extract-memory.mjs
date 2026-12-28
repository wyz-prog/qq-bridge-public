// B-2 抽取装置（codemod）：从 bridge.js 逐字节搬 3 个记忆域函数到 memory-domain.js，
// 主文件原位留薄包装 + 惰性工厂。仅本轮一次性使用，写完可留作复现证据。
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bridgePath = join(root, 'src', 'bridge.js');
const modulePath = join(root, 'src', 'memory/memory-domain.js');
let src = readFileSync(bridgePath, 'utf8');
if (src.includes("from './memory-domain.js'")) throw new Error('已抽取过，拒绝重复执行');

const DEPS = [
  'cfg', 'clearPendingWakeDrainV2', 'compactModelMessage', 'decayTopics', 'describeAge',
  'getSocialV2State', 'inferTopicExpiry', 'isSystemNotice', 'isPrivateKey', 'isTimerWakeReason',
  'localClockText', 'log', 'looksLikeDrafting', 'lookupMemberUid', 'memoryStrength',
  'pendingWakeStats', 'pendingWakeTtlMsV2', 'privateBatchWindowMs', 'readThroughSeqV2',
  'redactKnownTokensOnly', 'reinforceMemory', 'resolveForgetConfig', 'saveSocialV2State',
  'scheduleReplyCheckV2', 'scheduleWakeV2', 'selfDisplayName', 'setupSleepTimerV2',
  'topicImportance', 'topicLabel', 'topicSimilarity', 'truncateText', 'turnDeliveredSeqs',
  'v2ToolEnabled', 'wakePriorityV2',
].sort();

const FUNCS = [
  { name: 'appendMemoryV2', args: 'st, category, content, extra' },
  { name: 'buildWakeSnapshotV2', args: 'key' },
  { name: 'replayPendingWakeReasonsV2', args: 'key, opts' },
];

// 字符串/注释置空（保持长度），供括号配对用
function clean(text) {
  let out = '', i = 0, prev = '';
  const n = text.length;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '/') { while (i < n && text[i] !== '\n') { out += ' '; i++; } }
    else if (c === '/' && d === '*') {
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
      let tpl = 0;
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
        if (text[i] === '`' && tpl === 0) { out += ' '; i++; break; }
        if (text[i] === '$' && text[i + 1] === '{') { tpl++; out += '  '; i += 2; continue; }
        if (text[i] === '}' && tpl > 0) { tpl--; out += ' '; i++; continue; }
        out += (tpl > 0 && text[i] !== '\n') ? text[i] : ' '; i++;
      }
    } else if (c === '/' && /[(,=:[!&|?{};]/.test(prev)) {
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

function locate(name) {
  const re = new RegExp(`\\bfunction\\s+${name}\\s*\\(`);
  const hit = re.exec(src);
  if (!hit) throw new Error(`找不到 ${name}`);
  const tail = clean(src.slice(hit.index));
  // 先跳过参数表（默认参数里可能有 {}，不能当函数体）
  let paren = tail.indexOf('(');
  let pd = 0;
  for (; paren < tail.length; paren++) {
    if (tail[paren] === '(') pd++;
    else if (tail[paren] === ')') { pd--; if (pd === 0) { paren++; break; } }
  }
  let j = tail.indexOf('{', paren);
  let depth = 0;
  for (; j < tail.length; j++) {
    if (tail[j] === '{') depth++;
    else if (tail[j] === '}') { depth--; if (depth === 0) { j++; break; } }
  }
  return { start: hit.index, end: hit.index + j, raw: src.slice(hit.index, hit.index + j) };
}

const edits = [];
const extracted = [];
for (const f of FUNCS) {
  const loc = locate(f.name);
  if (!loc.raw.endsWith('}')) throw new Error(`${f.name} 截取异常`);
  extracted.push(loc.raw);
  edits.push({
    start: loc.start, end: loc.end,
    text: `  function ${f.name}(${f.args}) {\n    return getMemoryDomain().${f.name}(${f.args});\n  }`,
  });
}

const moduleText = `// 精简批次 B-2：记忆/快照域，从 bridge.js 逐字节抽取（createMemoryDomain 工厂）。
// 依赖全部显式注入；主体由 scripts/slim-extract-memory.mjs 生成，手改请同步更新指纹判据。
export function createMemoryDomain(deps) {
  const {
    ${DEPS.join(', ')},
  } = deps;

${extracted.join('\n\n')}

  return { ${FUNCS.map((f) => f.name).join(', ')} };
}
`;

const factoryBlock = `  // B-2 记忆域惰性装配：首次调用时 main() 的依赖已全部初始化（避开 TDZ）。
  let __memoryDomain = null;
  function getMemoryDomain() {
    if (!__memoryDomain) __memoryDomain = createMemoryDomain({
      ${DEPS.join(', ')},
    });
    return __memoryDomain;
  }

`;

const importLines = src.split('\n');
let lastImport = -1, lastImportEnd = 0;
for (let i = 0; i < importLines.length; i++) {
  if (/^import\s/.test(importLines[i])) { lastImport = i; lastImportEnd = importLines.slice(0, i + 1).join('\n').length; }
}
if (lastImport < 0) throw new Error('找不到 import 区');
edits.push({ start: lastImportEnd, end: lastImportEnd, text: "\nimport { createMemoryDomain } from './memory-domain.js';" });
edits.push({ start: edits[0].start, end: edits[0].start, text: factoryBlock });

edits.sort((a, b) => b.start - a.start);
let out = src;
for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

writeFileSync(modulePath, moduleText, 'utf8');
writeFileSync(bridgePath, out, 'utf8');
console.log(`抽取 ${extracted.length} 个函数 → memory-domain.js ${moduleText.split('\n').length} 行`);
console.log(`bridge.js ${src.split('\n').length} → ${out.split('\n').length} 行（净减 ${src.split('\n').length - out.split('\n').length}）`);
