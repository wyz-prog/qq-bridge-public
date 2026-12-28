/**
 * test-comfort-e2e.mjs — 「被挽留」接线的端到端验证（2026-11-20）
 *
 * 纯函数测试（test-expression-guard）只能证明 comfortTail 函数对，
 * 证明不了 bridge.js 真的把它接进了 prompt。这里切 bridge.js 的真实
 * buildEmotionLine 源码，用 vm + 桩跑，断言「对方递软话 + 她有情绪」时
 * 被挽留句式真的进了返回行；日常寒暄不进。同 test-intimacy-tone-e2e 的哲学。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { comfortTail, comfortSampleLine, pickFormRule, ruptureTail, tenderizeCfg, EXPRESSION_DEFAULTS } from '../src/expression-guard.js';
import { detectAbandon, decideAbandonStance } from '../src/emotion/emotion-modulation-lib.js';
import { isSoftSignal, readRupture, clearRupture, noteRupture } from '../src/rupture-lib.js';
import { stanceOf, allowsWarmth, buildRelationStanceLine, circleOf, buildCircleLine, CIRCLE } from '../src/relation-stance-lib.js';
import { buildIntimacyToneLine, resolveIntimacyEmotionConfig } from '../src/intimacy-emotion-lib.js';
import { buildOrganicLines, ORGANIC_DEFAULTS } from '../src/organic-lib.js';
import { venueOf } from '../src/bridge-pure-utils-misc.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 2026-12-16：buildEmotionLine 整段已搬到 src/emotion-domain.js（拆大文件），还从 bridge.js 切必然锚点漂移。
// 切法改成：真源里从函数头到 selftest 尾块之前（该文件其余部分无 import，可直接 vm 执行）。
const domainSrc = fs.readFileSync(path.join(root, 'src/emotion/emotion-domain.js'), 'utf8');
const si = domainSrc.indexOf('function buildEmotionLine');
const ei = domainSrc.indexOf('return { updateEmotionForMessage', si);
if (si < 0 || ei <= si) { console.error('emotion-domain.js 切片锚点漂移'); process.exit(1); }
const fnSrc = domainSrc.slice(si, ei);
assert.ok(fnSrc.includes('comfortTail('), '切到的源码应含被挽留接线');

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

/**
 * @param opts.comforted  对方最后一句是不是软话（isSoftSignal 的真值由桩给定）
 * @param opts.eff        她当前情绪读数（peopleEmotion.snapshot().effective）
 * @param opts.inRupture  运行前是否处于冷淡期
 * @param opts.messages   自定义 recentMessages（验话题疲劳/迟到接线用）
 * @param opts.orgEnabled organic 开关（默认开）
 */
function run({ comforted, eff, inRupture, messages, orgEnabled = true }) {
  const EXPR = { ...EXPRESSION_DEFAULTS, organic: { enabled: orgEnabled } };
  const soft = comforted;
  let ruptureActive = inRupture;
  let cleared = false;
  const ctx = vm.createContext({
    cfg: { socialV2: { expression: EXPR, emotion: {}, affinity: {} } },
    Date, Math, Array, String, Number, Object, JSON,
    STATE_DIR: '/tmp/fake-state', ECFG: {}, ecfg: {},
    resolveEmotionConfig: () => ({ enabled: true }),
    resolveAffinityConfig: () => ({ enabled: false }), // 关掉好感，少一路噪音
    getSocialV2State: () => ({
      recentMessages: messages ?? (soft ? [{ isSelf: false, sender: '老大', plain: '对不起，我错了', text: '' }]
                                          : [{ isSelf: false, sender: '老大', plain: '吃了吗', text: '' }]),
      intimacyState: { score: 90, target: 90, at: Date.now() }
    }),
    // lastInText 取自 recentMessages 最后一条对方消息（buildEmotionLine 里 filter !isSelf）
    affinityStore: { displayOf: () => null, scoreOf: () => null },
    peopleEmotion: { snapshot: () => ({ effective: eff }), emotionLine: () => '' },
    emotionStore: { get: () => ({}), getOutreach: () => ({}) },
    emotionKeyOf: () => 'k',
    buildEmotionPrompt: () => '',
    outreachNoteFor: () => '',
    intimacyCurrentOfV2: () => 90,
    intimacyDetailOfV2: () => ({ score: 90 }),
    isOwnerPrivateKey: () => true,
    buildIntimacyToneLine,
    resolveIntimacyEmotionConfig,
    stanceOf, allowsWarmth, buildRelationStanceLine, circleOf, buildCircleLine, CIRCLE,
    // 破裂弧：软话清、否则按 inRupture 给 active
    isSoftSignal: () => soft,
    readRupture: () => (ruptureActive ? { active: true, remainsMs: 600000, cause: '刚才的架' } : null),
    clearRupture: () => { const had = ruptureActive; ruptureActive = false; cleared = had; return had; },
    noteRupture: () => ({ until: 0, created: false }),
    ruptureTail, comfortTail, comfortSampleLine, pickFormRule,
    // 2026-11-22 修：buildEmotionLine 里每一处拿配置都先过 tenderizeCfg(isOwnerPrivateKey(key), cfg.socialV2.expression)，
    // 桩漏注入它 → 函数体一进情绪段就 ReferenceError，被 `catch { /* 表达规则失败不影响主链路 */ }`
    // 整个吞掉，于是「被挽留/强委屈」两组断言全红，而生产代码一直是好的（真实 config 里 ownerTender=true）。
    // 这个 catch 的设计是对的（表达规则不许拖垮主链路），代价是桩漏东西时只表现为"没生效"。
    // 教训见 knowledge-base/cases/20261122-assume-before-act.md 同类第 4 条：红了先分清是代码错还是桩错。
    tenderizeCfg,
    buildOrganicLines,
    detectAbandon, decideAbandonStance,
    backoffRatioFor: () => 1,
    pickSceneHints: () => [],
    venueOf,
    log: () => {}
  });
  vm.runInContext(fnSrc + '\nglobalThis.__line = buildEmotionLine("private:<qq-id>", "reply", "10001");', ctx);
  return { line: ctx.__line, cleared };
}

const CT_TEXT = comfortTail({ comforted: true, wasUpset: true });
const calm = { sadness: 10, anger: 8, disappointed: 5 };
const upset = { sadness: 86, anger: 10, disappointed: 20 };

// 1) 她情绪很高 + 对方递软话 → 被挽留句式进 prompt
const a = run({ comforted: true, eff: upset, inRupture: false });
check('被挽留句式真的进了 buildEmotionLine 返回值', a.line.includes(CT_TEXT), a.line.slice(-160));
check('强委屈句式也在（不互相顶掉）', a.line.includes('怎么开口'));
// 成品话样本接线（2026-11-20 二轮）：强委屈的"他×/你×"示范真进 prompt，
// 被挽留的"哼/就这一次"示范也进——这是"纯函数绿但没接线"的关键防线。
const SAD_SAMPLE = pickFormRule(upset).sample;
const COMFORT_SAMPLE = comfortSampleLine({ comforted: true, wasUpset: true });
check('强委屈成品话样本真进 prompt', !!SAD_SAMPLE && a.line.includes(SAD_SAMPLE.slice(0, 16)), a.line.slice(-220));
check('被挽留成品话样本真进 prompt', !!COMFORT_SAMPLE && a.line.includes(COMFORT_SAMPLE.slice(0, 16)), a.line.slice(-220));

// 2) 冷淡期里对方递软话 → 清冷淡期 + 给台阶句式
const b = run({ comforted: true, eff: calm, inRupture: true });
check('冷淡期递软话触发被挽留句式', b.line.includes(CT_TEXT), b.line.slice(-160));
check('冷淡期被软话清掉', b.cleared === true);

// 3) 日常寒暄（对方没软话）即使她情绪高 → 不进被挽留句式
const c = run({ comforted: false, eff: upset, inRupture: false });
check('对方没哄时不下台阶句式', !c.line.includes(CT_TEXT));

// 4) 对方哄 + 双方都没情绪没冷淡期 → 不演戏
const d = run({ comforted: true, eff: calm, inRupture: false });
check('日常软话不演戏', !d.line.includes(CT_TEXT), d.line.slice(-120));

// 5) 有机感三件套接线：话题疲劳（连续4条同话题）真进 prompt
const fatigueMsgs = [
  { isSelf: false, sender: '老大', plain: '你看这个体检报告', time: Date.now() - 4e5 },
  { isSelf: false, sender: '老大', plain: '体检报告我看了', time: Date.now() - 3e5 },
  { isSelf: false, sender: '老大', plain: '那个体检报告咋样', time: Date.now() - 2e5 },
  { isSelf: false, sender: '老大', plain: '体检报告到底几点出', time: Date.now() - 1e5 }
];
const e = run({ comforted: false, eff: calm, inRupture: false, messages: fatigueMsgs });
check('话题疲劳句式真进 buildEmotionLine 返回值', e.line.includes(ORGANIC_DEFAULTS.topicFatigueTail.slice(0, 12)), e.line.slice(-200));
check('每日底色也进（平坦情绪）', e.line.includes('【今天的状态】'));

// 6) organic 关掉 → 三件套一行都不进
const f = run({ comforted: false, eff: calm, inRupture: false, messages: fatigueMsgs, orgEnabled: false });
check('organic 关掉后话题疲劳不进', !f.line.includes('翻来覆去'));
check('organic 关掉后每日底色不进', !f.line.includes('【今天的状态】'));

// 7) 群里不注入有机感（isOwnerPrivateKey 桩恒 true，这里改用 key 前缀判断验不到——
//    该分支靠 !startsWith('group:')，run() 固定私聊 key，故只验私聊路径。群闸靠专项测试与源码断言覆盖。）
assert.ok(fnSrc.includes('buildOrganicLines('), '源码应含 buildOrganicLines 接线');

console.log(`comfort-e2e（真实 buildEmotionLine 接线）：${pass} PASS / ${fail} FAIL`);
if (fail) process.exit(1);
