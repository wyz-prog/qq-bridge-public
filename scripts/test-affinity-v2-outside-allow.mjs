// 好感账本二代链路 + 白名单外只读记账回归（2026-11-23）
// 两类断言：① 调用点在 reserved2 的 return 之前（治「账本从没生效」）；
//           ② 白名单外在准入门前只读记账且不唤醒（治「名单外也想记」）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAffinityStore, resolveAffinityConfig, classifyMessage } from '../src/affinity/affinity-lib.js';
import { bridgeSource } from './lib/bridge-source.mjs';

// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = bridgeSource();
let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
}

// ── 结构断言：按函数/注释锚点切，不按行号 ──────────────────────────────────
const hStart = src.indexOf('  async function handleIncoming(kind, id, event, cfg) {');
if (hStart < 0) throw new Error('锚点失效：handleIncoming');
const gateAt = src.indexOf('if (!modeAllowed(key, kind, id, cfg, currentMode))', hStart);
const v2At = src.indexOf("if (currentMode === 'reserved2') {", hStart);
const v2End = src.indexOf('[reserved2] 消息已入未读', v2At);
if (gateAt < 0 || v2At < 0 || v2End < 0 || v2End < gateAt) throw new Error('锚点失效：v2 分支/准入闸');

console.log('== 二代链路必须记账（账本曾因 return 前置而全空）==');
const v2Section = src.slice(v2At, v2End);
check('reserved2 分支 return 前调用好感记账', v2Section.includes('updateAffinityForMessage('), true);
check('reserved2 分支仍在情绪记账旁', v2Section.includes('updateEmotionForMessage('), true);

// 2026-11-26：语义影子 + 多轴五轴曾挂在一代 appendRecentMessage 里，
// 而线上跑的是二代分支（提前 return）→ 影子/五轴/阶梯在生产上永远是空的。
// 现在两条分支统一走 recordRelationshipSignals，这里钉住，别再只挂一条。
check('reserved2 分支调用关系侧记账（影子+多轴）', v2Section.includes('recordRelationshipSignals('), true);
const armStart = src.indexOf('  function appendRecentMessage(');
const armEnd = src.indexOf('\n  }', armStart);
check('一代路径也调用关系侧记账', armStart >= 0 && src.slice(armStart, armEnd > 0 ? armEnd : armStart + 4000).includes('recordRelationshipSignals('), true);
check('关系侧记账是共用函数（只定义一次）', (src.match(/function recordRelationshipSignals\(/g) || []).length, 1);

// 2026-11-27：五轴模型自评影子挂在共用记账函数里——同样钉住，别让它只在一代路径上。
check('共用记账函数里调用了轴自评影子', (src.slice(src.indexOf('function recordRelationshipSignals('), src.indexOf('function appendRecentMessage('))).includes('axisSelfEval.judgeMessage('), true);
check('轴自评是影子（不改账）', src.includes('只记录不改账') || src.includes('不改账'), true);

console.log('== 白名单外只读分支 ==');
const preGate = src.slice(hStart, gateAt);
check('准入闸之前有好感记账分支', preGate.includes('白名单外只读好感记账'), true);
const outsideStart = preGate.indexOf('白名单外只读好感记账');
const outside = outsideStart < 0 ? '' : preGate.slice(outsideStart);
check('名单外分支记账', outside.includes('updateAffinityForMessage('), true);
check('名单外分支尊重 deny 名单', outside.includes('cfg.deny'), true);
check('名单外分支不唤醒 agent', outside.includes('scheduleWakeV2'), false);
check('名单外分支不写二代未读队列', outside.includes('appendSocialV2Message'), false);

// ── 行为断言：名单外 key 真能入账，且用临时文件不碰真实 state ─────────────
const start = src.indexOf('  function updateAffinityForMessage(key, sender, text, isOwner) {');
const tail = src.slice(start);
const nextDoc = tail.indexOf('\n  // ── 情绪记账', 10);
if (start < 0 || nextDoc < 0) throw new Error('锚点失效：updateAffinityForMessage');
const fnSrc = tail.slice(0, nextDoc);
const tmp = path.join(os.tmpdir(), `affinity-outside-test-${process.pid}.json`);
try { fs.unlinkSync(tmp); } catch {}
const store = createAffinityStore(tmp);
const acfg = resolveAffinityConfig({ socialV2: { affinity: {} } });
const updateAffinityForMessage = new Function(
  'resolveAffinityConfig', 'classifyMessage', 'affinityStore', 'cfg', 'log', 'ROAST_TARGET_WORDS', 'ROAST_TARGET_RE',
  `${fnSrc}\nreturn updateAffinityForMessage;`
)(() => acfg, classifyMessage, store, {}, () => {}, ['你', '小吉', '鲸鱼', '模型'], /你|小吉|鲸鱼|模型/);

console.log('== 行为：名单外会话可被记账 ==');
const OUT_KEY = 'private:<qq-id>';
check('名单外此前无分', store.scoreOf(OUT_KEY, '路人甲', acfg), null);
updateAffinityForMessage(OUT_KEY, '路人甲', '小吉真棒，谢谢你', false);
check('名单外被夸 +2 落盘', store.scoreOf(OUT_KEY, '路人甲', acfg), 62);
check('名单外账本文件已生成', fs.existsSync(tmp), true);
updateAffinityForMessage(OUT_KEY, '路人甲', '你是不是傻逼', false);
check('名单外被骂 -26', store.scoreOf(OUT_KEY, '路人甲', acfg), 36);

try { fs.unlinkSync(tmp); } catch {}
console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
