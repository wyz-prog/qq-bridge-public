// 虚拟验证（2026-12-05）：不碰真群、不写真账本，把关系态推进整条链路 dry-run 一遍。
// ① 真模块 + 临时账本：15 天虚拟交互轨迹，看升档/冷却/防抖/降档。
// ② 切真 bridge.js 的 buildEmotionLine：看算出的阶段有没有真进注入行。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createBondStageStore } from '../src/bond-stage-lib.js';
import { buildOwnerBondLine, resolveOwnerBondConfig } from '../src/intimacy-emotion-lib.js';
import { stanceOf, allowsWarmth, buildRelationStanceLine, circleOf, buildCircleLine, CIRCLE } from '../src/relation-stance-lib.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DAY = 86400_000;
const T0 = Date.UTC(2026, 11, 5);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bond-virtual-'));
const store = createBondStageStore(path.join(tmp, 'bond-stage.json'), { log: () => {} });
const KEY = 'private:<qq-id>';
let pass = 0;
const ok = (name, got, want) => { assert.deepEqual(got, want, name); pass++; };

// ── ① 虚拟交互轨迹 ────────────────────────────────────────────────────────
const steps = [
  { day: 0, score: 25, expect: 'none', note: '起点' },
  { day: 1, score: 30, expect: 'wary', note: '解锁试探期' },
  { day: 3, score: 55, expect: 'flirt', note: '进暧昧期' },
  { day: 4, score: 60, expect: 'flirt', note: '同档持平' },
  { day: 7, score: 72, expect: 'implicit', note: '待够 3 天 → 心照不宣' },
  { day: 8, score: 70, expect: 'implicit', note: '小跌 2 分，hysteresis 挡住' },
  { day: 12, score: 88, expect: 'implicit', note: '分数够但没待够 7 天 → 冷却' },
  { day: 15, score: 88, expect: 'steady', note: '待够 → 笃定期' },
  { day: 16, score: 80, expect: 'implicit', note: '真跌破 84 → 降档' }
];

console.log('=== 虚拟交互轨迹（真模块 + 临时账本，state/ 零写入）===');
console.log('天数 | 分数 | 阶段         | 阻塞         | 注入基调首句');
console.log('-----|------|--------------|--------------|--------------');
const rows = [];
for (const s of steps) {
  const r = store.evaluate(KEY, '老大', s.score, T0 + s.day * DAY);
  const line = buildOwnerBondLine(s.score, { owner: true, stage: r.key }, resolveOwnerBondConfig({}));
  const first = line ? line.split('\n')[0].replace('【和老大的相处基调·', '').split('】')[0] : '（不注入）';
  rows.push({ ...s, r, line, first });
  console.log(
    `${String(s.day).padStart(3)}  | ${String(s.score).padStart(4)} | ${(r.key + '(' + r.name + ')').padEnd(12)} | ${String(r.blocked || '—').padEnd(12)} | ${first}`
  );
  ok(`第 ${s.day} 天阶段`, r.key, s.expect);
}
ok('day0 分数不足不注入', rows[0].line, '');
ok('day7 升档明确', rows[4].r.blocked, '');
ok('day8 防抖原因', rows[5].r.blocked, 'hysteresis');
ok('day12 冷却原因', rows[6].r.blocked, 'cooldown');
ok('day16 真降档', rows[8].r.blocked, '');
const history = store.snapshot()[0].history;
ok('历史跃迁 5 次', history.length, 5);
ok('跃迁链', history.map((h) => h.to).join('→'), 'wary→flirt→implicit→steady→implicit');

// ── ② 注入层虚拟验证：切真 bridge.js ────────────────────────────────────
const bridgeSrc = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8');
const si = bridgeSrc.indexOf("  function buildEmotionLine(key, reason, qq = '') {");
const ei = bridgeSrc.indexOf('  // 心念注入', si);
assert.ok(si >= 0 && ei > si, '切 buildEmotionLine 失败，锚点漂移');
const fnSrc = bridgeSrc.slice(si, ei);

console.log('\n=== 注入层虚拟验证（切真 bridge.js，mock 只替外部依赖）===');
function run(score, stage) {
  const ctx = vm.createContext({
    cfg: { socialV2: { emotion: {}, affinity: {} } },
    resolveEmotionConfig: () => ({ enabled: true, includeInPrompt: true, baseline: {} }),
    resolveAffinityConfig: () => ({ enabled: true, hostile: 20, wary: 40, base: 60 }),
    getSocialV2State: () => ({ recentMessages: [], intimacyState: { score, target: score, at: Date.now() } }),
    affinityStore: { scoreOf: () => null, displayOf: () => null },
    peopleEmotion: { emotionLine: () => '' },
    emotionStore: { get: () => ({}), getOutreach: () => ({}) },
    emotionKeyOf: () => 'k',
    buildEmotionPrompt: () => '',
    outreachNoteFor: () => '',
    intimacyCurrentOfV2: () => score,
    intimacyDetailOfV2: () => ({ score }),
    isOwnerPrivateKey: () => true,
    buildIntimacyToneLine: () => '【语气桩】\n\n',
    resolveIntimacyEmotionConfig: () => ({}),
    buildOwnerBondLine,
    resolveOwnerBondConfig,
    bondStageStore: { evaluate: () => ({ key: stage }) },
    stanceOf,
    allowsWarmth,
    buildRelationStanceLine,
    circleOf,
    buildCircleLine,
    CIRCLE,
    log: () => {}
  });
  vm.runInContext(fnSrc + '\nglobalThis.__line = buildEmotionLine("' + KEY + '", "reply", "10001");', ctx);
  return ctx.__line;
}
for (const [score, stage, token] of [[30, 'wary', '试探期'], [55, 'flirt', '暧昧拉扯'], [72, 'implicit', '心照不宣'], [88, 'steady', '笃定']]) {
  const out = run(score, stage);
  ok(`${stage} 基调进 prompt`, out.includes(token), true);
  ok(`${stage} 分寸线随行压上`, out.includes('分寸线'), true);
  console.log(`  ${String(score).padStart(3)} 分 / ${stage.padEnd(8)} → prompt 含「${token}」✓  分寸线 ✓`);
}
const other = (() => {
  const ctx = vm.createContext({
    cfg: { socialV2: {} }, resolveEmotionConfig: () => ({ enabled: true, includeInPrompt: true, baseline: {} }),
    resolveAffinityConfig: () => ({ enabled: true }), getSocialV2State: () => ({ recentMessages: [] }),
    affinityStore: { scoreOf: () => null, displayOf: () => null }, peopleEmotion: { emotionLine: () => '' },
    emotionStore: { get: () => ({}), getOutreach: () => ({}) }, emotionKeyOf: () => 'k',
    buildEmotionPrompt: () => '', outreachNoteFor: () => '', intimacyCurrentOfV2: () => 99,
    intimacyDetailOfV2: () => ({ score: 99 }), isOwnerPrivateKey: () => false,
    buildIntimacyToneLine: () => '', resolveIntimacyEmotionConfig: () => ({}),
    buildOwnerBondLine, resolveOwnerBondConfig, bondStageStore: { evaluate: () => ({ key: 'steady' }) },
    stanceOf, allowsWarmth, buildRelationStanceLine, circleOf, buildCircleLine, CIRCLE, log: () => {}
  });
  vm.runInContext(fnSrc + '\nglobalThis.__line = buildEmotionLine("private:20001", "reply", "10002");', ctx);
  return ctx.__line;
})();
ok('非 owner 零基调', /相处基调|分寸线/.test(other), false);
console.log('  非 owner 99 分 → 无基调、无分寸线 ✓');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n虚拟验证完成：${pass} 项断言全过，state/ 与真群零改动。`);
