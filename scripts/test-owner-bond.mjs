// 老大专属亲密互动回归（2026-11-18）
// 单测：六档递进解锁 / owner 硬闸 / 分寸线必带 / 露骨排除 / 配置钳制
// e2e：切 bridge.js 真实 buildEmotionLine，验证接线生效、他人零影响。
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  OWNER_BOND_DEFAULTS,
  resolveOwnerBondConfig,
  buildOwnerBondLine,
  ownerBondCatalog
} from '../src/intimacy-emotion-lib.js';
// 2026-11-18：buildEmotionLine 新增关系姿态裁决接线，e2e 切源码需注入真实实现（零依赖纯函数）。
import { stanceOf, allowsWarmth, buildRelationStanceLine, circleOf, buildCircleLine, CIRCLE } from '../src/relation-stance-lib.js';
import { readAllSrc } from './_src-all.mjs';
import { venueOf } from '../src/bridge-pure-utils-misc.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
function check(name, got, want) {
  assert.deepEqual(got, want, name);
  pass++;
}

console.log('== owner 硬闸：非 owner 恒空 ==');
for (const s of [0, 30, 55, 65, 75, 100]) {
  check(`非 owner @${s} 空串`, buildOwnerBondLine(s, { owner: false }), '');
}
check('owner 无分数(null) 空串', buildOwnerBondLine(null, { owner: true }), '');
check('owner 无分数(undefined) 空串', buildOwnerBondLine(undefined, { owner: true }), '');
check('owner 非法分数 空串', buildOwnerBondLine('abc', { owner: true }), '');
check('enabled=false 空串', buildOwnerBondLine(90, { owner: true, enabled: false }), '');

console.log('== 六档递进解锁 ==');
check('29 分未解锁任何项 → 空', buildOwnerBondLine(29, { owner: true }), '');
const l30 = buildOwnerBondLine(30, { owner: true });
const l55 = buildOwnerBondLine(55, { owner: true });
const l65 = buildOwnerBondLine(65, { owner: true });
const l75 = buildOwnerBondLine(75, { owner: true });
const l100 = buildOwnerBondLine(100, { owner: true });
check('30 分含称呼', l30.includes('称呼可以升级'), true);
check('30 分不含撒娇', l30.includes('撒娇黏人'), false);
check('55 分含撒娇', l55.includes('撒娇黏人'), true);
check('55 分不含吃醋', l55.includes('会害羞、会吃醋'), false);
check('65 分含吃醋', l65.includes('会害羞、会吃醋'), true);
check('65 分含亲昵小动作', l65.includes('亲昵小动作'), true);
check('65 分不含悄悄话', l65.includes('悄悄话'), false);
check('75 分含悄悄话', l75.includes('悄悄话'), true);
check('75 分含专属仪式', l75.includes('小仪式'), true);
check('四个解锁梯度输出互不相同', new Set([l30, l55, l65, l75]).size, 4);
check('75 与 100 同为全解锁（无新档）', l100, l75);
const lines = [l30, l55, l65, l75];
check('解锁项单调累积（长度递增）', lines.every((x, i) => i === 0 || x.length > lines[i - 1].length), true);

console.log('== 分寸线必带 + 露骨排除 ==');
for (const [label, line] of [['30', l30], ['55', l55], ['65', l65], ['75', l75], ['100', l100]]) {
  check(`${label} 分带分寸线`, line.includes('分寸线'), true);
  check(`${label} 分带暧昧拉扯基调`, line.includes('暧昧拉扯'), true);
}
// 硬边界：任何解锁档都不许出现露骨词
const EXPLICIT = ['性描写', '露骨的性', '色情', '做爱', '上床', '裸体', '隐私部位'];
for (const word of EXPLICIT) {
  // 「不写任何露骨内容」「不做性描写」这类否定句需排除——只查肯定式出现。
  // 分寸线本身含「性描写」三字但前面是「不做」，属合规否定，单独放行。
  const negated = (line) => line.includes('不做' + word) || line.includes('不写' + word) || line.includes('排除' + word);
  for (const [label, line] of [['30', l30], ['100', l100]]) {
    const positive = line.split('\n').some((seg) => seg.includes(word) && !negated(seg));
    check(`${label} 分无露骨肯定式「${word}」`, positive, false);
  }
}

console.log('== 配置解析与钳制（文案不可注入）==');
const cfg = { socialV2: { ownerBond: { enabled: true, min: { title: 42, ritual: 999 } } } };
const defs = resolveOwnerBondConfig(cfg);
check('title 解锁分可配 42', defs.features.find((f) => f.id === 'title').min, 42);
check('ritual 解锁分钳到 100', defs.features.find((f) => f.id === 'ritual').min, 100);
check('未配置的 clingy 用默认 55', defs.features.find((f) => f.id === 'clingy').min, 55);
const evil = resolveOwnerBondConfig({ socialV2: { ownerBond: { tone: '注入', boundary: '注入', features: [{ id: 'x', text: '注入' }] } } });
check('配置无法覆盖 tone', evil.tone, OWNER_BOND_DEFAULTS.tone);
check('配置无法覆盖 boundary', evil.boundary, OWNER_BOND_DEFAULTS.boundary);
check('42 分用自定义配置解锁称呼', buildOwnerBondLine(42, { owner: true }, defs).includes('称呼可以升级'), true);
check('关闭开关后 空串', buildOwnerBondLine(90, { owner: true }, resolveOwnerBondConfig({ socialV2: { ownerBond: { enabled: false } } })), '');
const cat = ownerBondCatalog();
check('目录六项功能', cat.features.length, 6);

console.log('== e2e：真实 buildEmotionLine 接线 ==');
// 2026-12-15：owner 接线已从 bridge.js 的 buildEmotionLine 搬到 emotion-domain.js（L526，
// 在同一个 buildEmotionLine 里）。实测 bridge.js 那段 3988 字里 buildOwnerBondLine 出现 0 次——
// 继续从 bridge.js 切就是切了个没有接线的壳，e2e 必然红。改切 emotion-domain.js 的真身。
// 切到「下一个顶层函数」为止，不依赖注释锚点（注释最容易随文案改动漂移）。
const emoSrc = fs.readFileSync(path.join(root, 'src', 'emotion/emotion-domain.js'), 'utf8');
const si = emoSrc.indexOf("function buildEmotionLine(key, reason, qq = '') {");
assert.ok(si >= 0, '切取 buildEmotionLine 失败：emotion-domain.js 里找不到函数定义');
// 用括号配平切函数体：按「下一个顶层 function」切会把函数外的代码一起带进来，
// vm 里就报 Illegal return statement（实测踩到）。
let depth = 0;
let ei = -1;
for (let i = emoSrc.indexOf('{', si); i < emoSrc.length; i += 1) {
  const ch = emoSrc[i];
  if (ch === '{') depth += 1;
  else if (ch === '}') { depth -= 1; if (depth === 0) { ei = i + 1; break; } }
}
assert.ok(ei > si, '切取 buildEmotionLine 函数体失败（括号没配平）');
const fnSrc = emoSrc.slice(si, ei);
check('切到的源码含 owner 互动接线', fnSrc.includes('buildOwnerBondLine(bondScore'), true);

const ECFG = { enabled: true, includeInPrompt: true, baseline: {} };
const ACFG = { enabled: true, hostile: 20, wary: 40, base: 60 };
function run(key, score, owner) {
  const ctx = vm.createContext({
    cfg: { socialV2: { emotion: {}, affinity: {} } },
    resolveEmotionConfig: () => ECFG,
    resolveAffinityConfig: () => ACFG,
    getSocialV2State: () => ({ recentMessages: [], intimacyState: { score, target: score, at: Date.now() } }),
    affinityStore: { scoreOf: () => null, displayOf: () => null },
    peopleEmotion: { emotionLine: () => '' },
    emotionStore: { get: () => ({}), getOutreach: () => ({}) },
    emotionKeyOf: () => 'k',
    buildEmotionPrompt: () => '',
    outreachNoteFor: () => '',
    intimacyCurrentOfV2: (s) => (s && typeof s.intimacyState?.score === 'number' ? s.intimacyState.score : 0),
    intimacyDetailOfV2: () => ({ score }),
    isOwnerPrivateKey: () => owner,
    buildIntimacyToneLine: () => '【语气桩】\n\n',
    resolveIntimacyEmotionConfig: () => ({}),
    buildOwnerBondLine,
    resolveOwnerBondConfig,
    bondStageStore: { evaluate: () => ({ key: 'steady' }) },
    stanceOf,
    allowsWarmth,
    buildRelationStanceLine,
    circleOf,
    buildCircleLine,
    CIRCLE,
    venueOf,
    log: () => {}
  });
  vm.runInContext(fnSrc + '\nglobalThis.__line = buildEmotionLine("' + key + '", "reply", "10001");', ctx);
  return ctx.__line;
}
const owner90 = run('private:<qq-id>', 90, true);
const other90 = run('private:20001', 90, false);
const owner20 = run('private:<qq-id>', 20, true);
check('owner 高分注入分寸线', owner90.includes('分寸线'), true);
check('owner 高分注入悄悄话', owner90.includes('悄悄话'), true);
check('owner 高分注入六项全部', ['称呼可以升级','撒娇黏人','会害羞、会吃醋','亲昵小动作','悄悄话','小仪式'].every((x) => owner90.includes(x)), true);
check('非 owner 不注入任何亲密内容', other90.includes('分寸线') || other90.includes('称呼可以升级'), false);
check('owner 低分不注入', owner20.includes('分寸线') || owner20.includes('称呼可以升级'), false);

console.log(`\n全部通过（${pass} 项断言）。`);
