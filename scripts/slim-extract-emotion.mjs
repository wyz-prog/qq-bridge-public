// C-2 抽取装置（codemod）：从 bridge.js 逐字节搬 2 个情绪域函数到 emotion-domain.js，
// 主文件原位留薄包装 + 惰性工厂。仅本轮一次性使用，写完可留作复现证据。
// 并发保护：写入前重新读 bridge.js 比对 SHA，若期间被别的会话改动则拒绝写入。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bridgePath = join(root, 'src', 'bridge.js');
const modulePath = join(root, 'src', 'emotion/emotion-domain.js');
let src = readFileSync(bridgePath, 'utf8');
const sha0 = createHash('sha256').update(src).digest('hex');
if (src.includes("from './emotion-domain.js'")) throw new Error('已抽取过，拒绝重复执行');

// 68 项依赖：slim-fn-deps.mjs 扫描 31+52 后剔除假依赖 a/k/t/v/m（箭头回调参数）并去重。
// 已核对：全部在 bridge.js 有声明；两个函数体内没有任何依赖被赋值（无可变依赖）。
const DEPS = [
  'ABANDON_HINTS', 'ABANDON_HINTS_LIGHT', 'CIRCLE', 'FAREWELL_HINT', 'ROOT', 'STATE_DIR',
  'allowsWarmth', 'applyEmotionEvents', 'bondStageStore', 'buildAppraisalHint', 'buildCircleLine',
  'buildEmotionPrompt', 'buildIntimacyToneLine', 'buildOrganicLines', 'buildOwnerBondLine',
  'buildRelationStanceLine', 'cfg', 'circleOf', 'clearRupture', 'comfortSampleLine', 'comfortTail',
  'decideAbandonStance', 'detectAbandon', 'detectFarewell', 'detectTone', 'emotionKeyOf',
  'emotionShadow', 'emotionStore', 'evaluateInterrupt', 'fs', 'getSocialV2State',
  'intimacyCurrentOfV2', 'intimacyDetailOfV2', 'isOwnerPrivateKey', 'isSoftSignal',
  'kickMindWebSearch', 'loadConfig', 'log', 'mindStore', 'noteRupture', 'outreachNoteFor',
  'path', 'peopleEmotion', 'pickFormRule', 'pickSceneHints', 'pushAutonomousEvent', 'readFocus',
  'readRupture', 'relationshipDynamicsBlock', 'relationshipFor', 'resolveAffinityConfig',
  'resolveAppraisalConfig', 'resolveDispositionConfig', 'resolveEmotionConfig',
  'resolveIntimacyEmotionConfig', 'resolveMindConfig', 'resolveNegativeBondStage',
  'resolveOwnerBondConfig', 'ruptureTail', 'social', 'socialV2', 'stageGateOpen',
  'stageInstruction', 'stanceOf', 'tenderizeCfg', 'tierInstruction', 'tierStore', 'tierVerifier',
].map((x) => x.trim()).sort();

const FUNCS = [
  { name: 'updateEmotionForMessage', args: "key, sender, text, isOwner, quoteTargetIsSelf, media = [], senderQq = ''", callArgs: 'key, sender, text, isOwner, quoteTargetIsSelf, media, senderQq' },
  { name: 'buildEmotionLine', args: "key, reason, qq = ''", callArgs: 'key, reason, qq' },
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
  const before = src.slice(Math.max(0, hit.index - 6), hit.index);
  const start = /async\s+$/.test(before) ? hit.index - before.match(/async\s+$/)[0].length : hit.index;
  const tail = clean(src.slice(start));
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
  return { start, end: start + j, raw: src.slice(start, start + j) };
}

const edits = [];
const extracted = [];
const bodyHashes = {};
for (const f of FUNCS) {
  const loc = locate(f.name);
  if (!loc.raw.endsWith('}')) throw new Error(`${f.name} 截取异常`);
  extracted.push(loc.raw);
  bodyHashes[f.name] = createHash('sha256').update(loc.raw).digest('hex');
  edits.push({
    start: loc.start, end: loc.end,
    text: `  function ${f.name}(${f.args}) {\n    return getEmotionDomain().${f.name}(${f.callArgs});\n  }`,
  });
}

const moduleText = `// 精简批次 C-2：情绪域，从 bridge.js 逐字节抽取（createEmotionDomain 工厂）。
// 依赖全部显式注入；主体由 scripts/slim-extract-emotion.mjs 生成，手改请同步更新指纹判据。
export function createEmotionDomain(deps) {
  const {
    ${DEPS.join(', ')},
  } = deps;

${extracted.join('\n\n')}

  return { ${FUNCS.map((f) => f.name).join(', ')} };
}
`;

const factoryBlock = `  // C-2 情绪域惰性装配：首次调用时 main() 的依赖已全部初始化（避开 TDZ）。
  let __emotionDomain = null;
  function getEmotionDomain() {
    if (!__emotionDomain) __emotionDomain = createEmotionDomain({
      ${DEPS.join(', ')},
    });
    return __emotionDomain;
  }

`;

const importLines = readFileSync(bridgePath, 'utf8').split('\n');
let lastImport = -1, lastImportEnd = 0;
for (let i = 0; i < importLines.length; i++) {
  if (/^import\s/.test(importLines[i])) { lastImport = i; lastImportEnd = importLines.slice(0, i + 1).join('\n').length; }
}
if (lastImport < 0) throw new Error('找不到 import 区');
edits.push({ start: lastImportEnd, end: lastImportEnd, text: "\nimport { createEmotionDomain } from './emotion-domain.js';" });
edits.push({ start: edits[0].start, end: edits[0].start, text: factoryBlock });

edits.sort((a, b) => b.start - a.start);
let out = src;
for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

// 并发保护：写入前确认 bridge.js 没被别的会话改过
const nowSrc = readFileSync(bridgePath, 'utf8');
if (createHash('sha256').update(nowSrc).digest('hex') !== sha0) {
  throw new Error('bridge.js 在抽取期间被并发修改，拒绝写入以免覆盖他人改动');
}

writeFileSync(modulePath, moduleText, 'utf8');
writeFileSync(bridgePath, out, 'utf8');
console.log(`抽取 ${extracted.length} 个函数 → emotion-domain.js ${moduleText.split('\n').length} 行`);
console.log(`bridge.js ${src.split('\n').length} → ${out.split('\n').length} 行（净减 ${src.split('\n').length - out.split('\n').length}）`);
console.log('MODULE_SHA=' + createHash('sha256').update(moduleText).digest('hex'));
for (const [k, v] of Object.entries(bodyHashes)) console.log('BODY_SHA ' + k + '=' + v);
