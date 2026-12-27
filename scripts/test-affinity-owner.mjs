// 好感账本老大入账回归（2026-11-17）：owner 能被记账、读回、计入亲密度。
// 用测试专用临时文件，不碰真实 state/affinity.json。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAffinityStore, resolveAffinityConfig, classifyMessage } from '../src/affinity/affinity-lib.js';
import { bridgeSource } from './lib/bridge-source.mjs';

// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = bridgeSource();

// 从线上 bridge.js 切出 updateAffinityForMessage（含 owner 放开），注入 stub 跑
const start = src.indexOf('  function updateAffinityForMessage(key, sender, text, isOwner) {');
if (start < 0) throw new Error('锚点失效：找不到 updateAffinityForMessage');
const tail = src.slice(start);
const nextDoc = tail.indexOf('\n  // ── 情绪记账', 10);
if (nextDoc < 0) throw new Error('锚点失效：找不到函数段结束');
const fnSrc = tail.slice(0, nextDoc);

const tmp = path.join(os.tmpdir(), `affinity-owner-test-${process.pid}.json`);
try { fs.unlinkSync(tmp); } catch {}

const store = createAffinityStore(tmp);
const acfg = resolveAffinityConfig({ socialV2: { affinity: {} } });
const logs = [];
const updateAffinityForMessage = new Function(
  'resolveAffinityConfig', 'classifyMessage', 'affinityStore', 'cfg', 'log', 'ROAST_TARGET_WORDS', 'ROAST_TARGET_RE',
  `${fnSrc}\nreturn updateAffinityForMessage;`
)(() => acfg, classifyMessage, store, {}, (s) => logs.push(s), ['你', '小吉', '鲸鱼', '模型'], /你|小吉|鲸鱼|模型/);

const KEY = 'private:<qq-id>';
const OWNER = '梧桐片月';

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
}

console.log('== 老大入账：写入 ==');
check('老大此前无分', store.scoreOf(KEY, OWNER, acfg), null);
updateAffinityForMessage(KEY, OWNER, '小吉真棒，谢谢你', true);
check('老大被夸落盘 +2', store.scoreOf(KEY, OWNER, acfg), 62);
check('账本文件已生成', fs.existsSync(tmp), true);
updateAffinityForMessage(KEY, OWNER, '你真聪明，夸夸你', true);
check('再夸一次 +2', store.scoreOf(KEY, OWNER, acfg), 64);

console.log('== 老大入账：攻击同步扣分 ==');
updateAffinityForMessage(KEY, OWNER, '你是不是傻逼', true);
const afterAttack = store.scoreOf(KEY, OWNER, acfg);
check('老大攻击掉分（脏话-26）', afterAttack, 38);

console.log('== 读取端口径：不再排除 isOwner ==');
// 按函数边界切段断言，不按行号（行号会随注释增减漂移）
function sliceBetween(a, b, text = src) {
  const i = text.indexOf(a);
  const j = i < 0 ? -1 : text.indexOf(b, i + a.length);
  if (i < 0 || j < 0) throw new Error(`锚点失效：${a} / ${b}`);
  return text.slice(i, j);
}
// 2026-12-16：好感度情绪调制整段已从 bridge.js 搬到 src/emotion-domain.js（拆大文件第二十几刀），
// 这里还去 bridge.js 里找，必然「锚点失效」。改成到真源文件里切，断言内容不变。
const domainSrc = fs.readFileSync(new URL('../src/emotion/emotion-domain.js', import.meta.url), 'utf8');
const emotionSection = sliceBetween('// ── 好感度 × 情绪', '// 「暖」线', domainSrc);
const grudgeSection = sliceBetween('function buildAffinityNudgeLine(key, st) {', '// ── 对话收尾识别');
const noOwnerFilter = /\.filter\(\(m\) => m && !m\.isSelf && String\(m\.sender \?\? ''\) !== '我'\)/;
check('情绪调制读取不过滤 owner', noOwnerFilter.test(emotionSection) && !emotionSection.includes('!m.isOwner'), true);
check('记仇提示读取不过滤 owner', noOwnerFilter.test(grudgeSection) && !grudgeSection.includes('!m.isOwner'), true);
check('写入端不再 return on isOwner', /if \(!acfg\.enabled\) return;/.test(fnSrc), true);

console.log('== 怼人硬保护仍在（不该被入账冲破）==');
const { buildRoastNudge } = await import('../src/roast-lib.js');
const ownerNudge = buildRoastNudge({ types: ['dirty'], isGroup: false, isOwner: true, attackCount: 3, tierFloor: 2 });
check('老大怼人档仍为0（无火力全开文案）', ownerNudge.includes('怼人模式开'), false);
check('老大仍有软提醒', ownerNudge.includes('他是老大'), true);

console.log('== 亲密度第①项能吃到分 ==');
const score = store.scoreOf(KEY, OWNER, acfg);
const affinityPart = Math.max(-30, Math.min(40, score / 2.5));
check('好感 38 → 亲密度 affinity 分项 15.2', affinityPart, 15.2);
check('老大私聊新 target = 25+25+50+15.2 = 115 → 封顶100', Math.round(Math.min(100, 25 + 25 + 50 + affinityPart)), 100);

try { fs.unlinkSync(tmp); } catch {}
console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
