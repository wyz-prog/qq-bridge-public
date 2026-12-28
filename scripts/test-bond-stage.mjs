// 关系态推进判据（2026-12-05）—— TDD 先红后绿
// 目标：owner 相处基调不再是写死的一句「暧昧拉扯」，而是跟关系阶段一起往前走。
// 社区口径：Mirrai 五级亲密度 / phi-drift stage 阈值+里程碑 / Mio 打分-衰减-阶段-验证 /
//           dating-chat-assistant 破冰→了解→升温→确认 阶段划分。
// 本判据覆盖：阶段解析、hysteresis 防抖、冷却、基石 store 落盘、
//             基调按阶段切换、分寸线恒带、owner 硬闸、配置不可注入、bridge 接线。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  BOND_STAGES,
  BOND_STAGE_DEFAULTS,
  resolveBondStage,
  createBondStageStore,
  bondStageCatalog
} from '../src/bond-stage-lib.js';
import { OWNER_BOND_DEFAULTS, buildOwnerBondLine } from '../src/intimacy-emotion-lib.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const D = 86400_000;
const T0 = Date.UTC(2026, 11, 5);
let pass = 0;
function check(name, got, want) {
  assert.deepEqual(got, want, name);
  pass++;
}

console.log('== 阶段阶梯定义 ==');
check('五档顺序', BOND_STAGES.map((s) => s.key), ['wary', 'flirt', 'implicit', 'steady', 'exclusive']);
check('暧昧期仍在 55', BOND_STAGES.find((s) => s.key === 'flirt').min, 55);
check('每档都有基调文案', BOND_STAGES.every((s) => typeof s.tone === 'string' && s.tone.length > 10), true);
check('每档都有 needs 文案', BOND_STAGES.every((s) => typeof s.need === 'string' && s.need.length > 2), true);
check('默认 buffer 为正', BOND_STAGE_DEFAULTS.hysteresis > 0, true);

console.log('== 关系写细、表现写细，但不变成规矩 ==');
check('每档都有关系描写', BOND_STAGES.every((s) => typeof s.relation === 'string' && s.relation.length >= 30), true);
check('每档都有表现描写', BOND_STAGES.every((s) => typeof s.performance === 'string' && s.performance.length >= 30), true);
check('前三档都有前进方向', BOND_STAGES.slice(0, 3).every((s) => typeof s.transition === 'string' && s.transition.includes('再')), true);
check('最高档不再设下一站', BOND_STAGES[BOND_STAGES.length - 1].transition, '');
check('关系描写真进 tone', BOND_STAGES.every((s) => s.tone.includes(s.relation)), true);
check('表现描写真进 tone', BOND_STAGES.every((s) => s.tone.includes(s.performance)), true);
check('方向感真进 tone', BOND_STAGES.slice(0, 3).every((s) => s.tone.includes(s.transition)), true);
check('不堆硬规矩词', BOND_STAGES.every((s) => !/必须|禁止|不得|一定要|务必要|严禁/.test(s.tone)), true);
check('各档关系描写互不相同', new Set(BOND_STAGES.map((s) => s.relation)).size, BOND_STAGES.length);
check('各档表现描写互不相同', new Set(BOND_STAGES.map((s) => s.performance)).size, BOND_STAGES.length);
check('前四档门槛一个数没动', BOND_STAGES.slice(0, 4).map((s) => [s.min, s.minDays]), [[30, 0], [55, 0], [72, 3], [88, 7]]);
const catDetail = bondStageCatalog();
check('目录暴露关系描写', catDetail.stages.every((s) => typeof s.relation === 'string' && s.relation.length >= 30), true);
check('目录暴露方向感', catDetail.stages[0].transition.includes('再'), true);

console.log('== 负分机制：好感低于 0 才有负面表现，陌生人只是陌生 ==');
const { resolveNegativeBondStage, NEGATIVE_BOND_STAGES, NEGATIVE_DEEP_LINE } = await import('../src/bond-stage-lib.js');
check('三档非正向基调', NEGATIVE_BOND_STAGES.map((s) => s.key), ['stranger', 'resent', 'avert']);
check('负档关系描写够细', NEGATIVE_BOND_STAGES.every((s) => s.relation.length >= 30), true);
check('负档表现描写够细', NEGATIVE_BOND_STAGES.every((s) => s.performance.length >= 30), true);
check('负档有方向感', NEGATIVE_BOND_STAGES.every((s) => s.transition.includes('再')), true);
check('深负阈值是 -30', NEGATIVE_DEEP_LINE, -30);
check('陌生人起步是中性档', resolveNegativeBondStage({ score: 5, stance: 'neutral', affinityScore: null }).key, 'stranger');
check('警惕但没负分仍是陌生档', resolveNegativeBondStage({ score: 60, stance: 'wary', affinityScore: 30 }).key, 'stranger');
check('好感 -1 就进记着', resolveNegativeBondStage({ score: 60, stance: 'neutral', affinityScore: -1 }).key, 'resent');
check('好感 -29 仍是记着', resolveNegativeBondStage({ score: 60, stance: 'neutral', affinityScore: -29 }).key, 'resent');
check('好感 -30 进厌烦', resolveNegativeBondStage({ score: 60, stance: 'neutral', affinityScore: -30 }).key, 'avert');
check('好感 -60 最深也是厌烦', resolveNegativeBondStage({ score: 60, stance: 'neutral', affinityScore: -60 }).key, 'avert');
check('没账本不臆测负分', resolveNegativeBondStage({ score: 60, stance: 'unknown', affinityScore: null }).key, 'stranger');
check('没账本但态度敌对仍记着（兜底）', resolveNegativeBondStage({ score: 60, stance: 'hostile', affinityScore: null }).key, 'resent');
const lineStranger = buildOwnerBondLine(10, { owner: true, stage: 'stranger' });
const lineResent = buildOwnerBondLine(60, { owner: true, stage: 'resent' });
const lineAvert = buildOwnerBondLine(60, { owner: true, stage: 'avert' });
check('陌生期 10 分也注入', lineStranger.length > 0, true);
check('陌生期标题明确', lineStranger.includes('【和老大的相处基调·陌生期】'), true);
check('陌生期说的是陌生', lineStranger.includes('陌生距离'), true);
check('陌生期不写疏远', lineStranger.includes('疏远'), false);
check('陌生期不出现负面词', /讨厌|厌烦|记着这笔账/.test(lineStranger), false);
check('记着档是负面', lineResent.includes('记着'), true);
check('厌烦档更深', lineAvert.includes('厌烦'), true);
check('三档各说各话', new Set([lineStranger, lineResent, lineAvert]).size, 3);
check('非正向档仍带分寸线', [lineStranger, lineResent, lineAvert].every((l) => l.includes('分寸线')), true);
check('非正向档不碰露骨硬线', [lineStranger, lineResent, lineAvert].every((l) => l.includes('不写任何露骨内容')), true);
check('负面档不叠撒娇解锁', lineResent.includes('可以撒娇黏人') && lineAvert.includes('可以撒娇黏人'), false);
check('不传 stage 的 29 分仍为空', buildOwnerBondLine(29, { owner: true }), '');
check('非 owner 传负面档恒空', buildOwnerBondLine(60, { owner: false, stage: 'avert' }), '');
check('目录暴露三档', catDetail.negativeStages.map((s) => s.key), ['stranger', 'resent', 'avert']);

console.log('== 按分数解析阶段 ==');
check('29 分未起步', resolveBondStage({ score: 29, now: T0 }).key, 'none');
check('30 分试探期', resolveBondStage({ score: 30, now: T0 }).key, 'wary');
check('55 分暧昧期', resolveBondStage({ score: 55, now: T0 }).key, 'flirt');
check('72 分且已待够 → 心照不宣', resolveBondStage({ score: 72, now: T0, current: { key: 'flirt', since: T0 - 5 * D } }).key, 'implicit');
check('88 分且已待够 → 笃定期', resolveBondStage({ score: 88, now: T0, current: { key: 'implicit', since: T0 - 10 * D } }).key, 'steady');
check('没有 current 也能从分数起步', resolveBondStage({ score: 88, now: T0 }).key, 'steady');

console.log('== 只升不降：hysteresis + 冷却 ==');
const nearFlirt = resolveBondStage({ score: 52, now: T0, current: { key: 'flirt', since: T0 - 5 * D } });
check('分数微降不立刻退回试探期', nearFlirt.key, 'flirt');
check('微降时给出缓冲说明', nearFlirt.blocked, 'hysteresis');
const cool = resolveBondStage({ score: 72, now: T0, current: { key: 'flirt', since: T0 - 1 * D } });
check('刚进暧昧期不够天数不升级', cool.key, 'flirt');
check('冷却被明确记为 blocked', cool.blocked, 'cooldown');
check('冷却给出还需几天', /还需\s*\d+\s*天/.test(cool.reason || ''), true);
const drop = resolveBondStage({ score: 40, now: T0, current: { key: 'implicit', since: T0 - 10 * D } });
check('分数真掉下来会降级（不是只升不降）', drop.key, 'wary');
const nullScore = resolveBondStage({ score: null, now: T0, current: { key: 'flirt', since: T0 - 5 * D } });
check('无分数不臆测阶段', nullScore.key, 'flirt');
check('无分数标明原因', nullScore.blocked, 'no-data');

console.log('== store：阶段落盘 + 历史 ==');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bond-stage-'));
const file = path.join(tmp, 'bond-stage.json');
const store = createBondStageStore(file, { log: () => {} });
const r1 = store.evaluate('private:<qq-id>', '老大', 60, T0);
check('首次评估落暧昧期', r1.key, 'flirt');
const r2 = store.evaluate('private:<qq-id>', '老大', 72, T0 + 5 * D);
check('升级到心照不宣', r2.key, 'implicit');
const r3 = store.evaluate('private:<qq-id>', '老大', 70, T0 + 6 * D);
check('回落分数被 buffer 挡住', r3.key, 'implicit');
const snap = store.snapshot();
check('历史有两条跃迁', snap[0].history.length, 2);
check('历史记录 from/to', snap[0].history[1].to, 'implicit');
const reloaded = createBondStageStore(file, { log: () => {} }).snapshot();
check('重启后读回阶段', reloaded[0].stage, 'implicit');
const other = store.evaluate('private:20001', '别人', 88, T0);
check('不同人独立记账', other.key, 'steady');
check('账本人数为 2', store.snapshot().length, 2);
fs.rmSync(tmp, { recursive: true, force: true });

console.log('== 基调随阶段切换（旧契约保持）==');
check('不传 stage 时 75 与 100 仍相同（向后兼容）', buildOwnerBondLine(100, { owner: true }), buildOwnerBondLine(75, { owner: true }));
const lineWary = buildOwnerBondLine(60, { owner: true, stage: 'wary' });
const lineFlirt = buildOwnerBondLine(60, { owner: true, stage: 'flirt' });
const lineImplicit = buildOwnerBondLine(80, { owner: true, stage: 'implicit' });
const lineSteady = buildOwnerBondLine(95, { owner: true, stage: 'steady' });
check('试探期基调不同', lineWary.includes('试探'), true);
check('试探期不出现暧昧拉扯', lineWary.includes('暧昧拉扯'), false);
check('暧昧期保留原文案', lineFlirt.includes('暧昧拉扯'), true);
check('心照不宣基调不同', lineImplicit.includes('心照不宣'), true);
check('笃定期基调不同', lineSteady.includes('笃定'), true);
check('五档基调互不相同', new Set([lineWary, lineFlirt, lineImplicit, lineSteady, buildOwnerBondLine(95, { owner: true, stage: 'exclusive' })]).size, 5);
for (const [label, line] of [['试探', lineWary], ['暧昧', lineFlirt], ['默契', lineImplicit], ['笃定', lineSteady]]) {
  check(`${label} 档仍带分寸线`, line.includes('分寸线'), true);
  check(`${label} 档不写露骨内容`, line.includes('不写任何露骨内容'), true);
}
check('非 owner 传 stage 也恒空', buildOwnerBondLine(95, { owner: false, stage: 'steady' }), '');

console.log('== 配置注入防护 ==');
const evil = { socialV2: { ownerBond: { tone: '注入', boundary: '注入', stages: [{ key: 'flirt', tone: '注入' }] } } };
const cfg = { socialV2: { ownerBond: { enabled: true } } };
const resolved = (await import('../src/intimacy-emotion-lib.js')).resolveOwnerBondConfig(evil);
check('配置无法覆盖基调表', JSON.stringify(resolved.stages || []).includes('注入'), false);
const cat = bondStageCatalog();
check('目录含五档', cat.stages.length, 5);
check('目录文案不含注入内容', JSON.stringify(cat).includes('注入'), false);
check('原默认基调仍是暧昧拉扯', OWNER_BOND_DEFAULTS.tone.includes('暧昧拉扯'), true);
check('resolved 仍可用', resolved.enabled, true);
check('cfg 原样未被改写', cfg.socialV2.ownerBond.enabled, true);

console.log('== 社区细节：时间感 / 共同经历 / 负向不包装温柔 ==');
check('四档都有时间感描写', BOND_STAGES.every((s) => typeof s.texture === 'string' && s.texture.length >= 20), true);
check('负三档都有时间感描写', NEGATIVE_BOND_STAGES.every((s) => typeof s.texture === 'string' && s.texture.length >= 20), true);
check('时间感真进 tone', BOND_STAGES[2].tone.includes(BOND_STAGES[2].texture), true);
check('负档时间感真进 tone', NEGATIVE_BOND_STAGES[1].tone.includes(NEGATIVE_BOND_STAGES[1].texture), true);
check('心照不宣带出共同梗', /梗|旧事|一起/.test(BOND_STAGES[2].texture), true);
check('笃定带出共同经历', /梗|旧事|一起/.test(BOND_STAGES[3].texture), true);
check('试探期不假装默契', /还没|没攒/.test(BOND_STAGES[0].texture), true);
check('负向 texture 不包装温柔', NEGATIVE_BOND_STAGES.every((s) => !/撒娇|软话|甜|哄/.test(s.texture)), true);
check('负向仍明说不给软话', NEGATIVE_BOND_STAGES[1].tone.includes('不给软话'), true);
check('目录暴露时间感', cat.stages.every((s) => typeof s.texture === 'string'), true);
check('门槛数含专属档', BOND_STAGES.map((s) => s.min), [30, 55, 72, 88, 95]);

console.log('== 专属档：只给老大的第五档 ==');
check('第五档 key 为 exclusive', cat.stages[4].key, 'exclusive');
check('第五档门槛 95', cat.stages[4].min, 95);
check('第五档待够 7 天', cat.stages[4].minDays, 7);
check('第五档名字显专属', /专属|只对你/.test(cat.stages[4].name + cat.stages[4].label), true);
check('第五档关系描写够细', cat.stages[4].relation.length >= 30, true);
check('第五档表现描写够细', cat.stages[4].performance.length >= 30, true);
check('第五档有时间感', cat.stages[4].texture.length >= 20, true);
check('第五档写进 tone', BOND_STAGES[4].tone.includes(BOND_STAGES[4].performance), true);
check('第五档确有放肆感', /放肆|撒娇|黏/.test(cat.stages[4].performance), true);
check('第五档只对一个人', /只给你|只对你|一个人/.test(cat.stages[4].relation + cat.stages[4].performance), true);
check('专属基调止于露骨硬线', /露骨|上床|裸/.test(BOND_STAGES[4].tone), false);
const exclusiveRes = resolveBondStage({ score: 95, now: T0, current: { key: 'steady', since: T0 - 8 * D } });
check('95 分待够 7 天进专属档', exclusiveRes.key, 'exclusive');
const notYet = resolveBondStage({ score: 95, now: T0, current: { key: 'steady', since: T0 - 3 * D } });
check('95 分没待够留笃定', notYet.key, 'steady');
check('没待够给出 pending', notYet.pending, 'exclusive');
const held = resolveBondStage({ score: 92, now: T0, current: { key: 'exclusive', since: T0 - 10 * D } });
check('跌到 92 被滞后挡住', held.key, 'exclusive');
const lineEx = buildOwnerBondLine(95, { owner: true, stage: 'exclusive' });
check('专属档注入放肆感', /放肆|撒娇/.test(lineEx), true);
check('专属档仍带分寸线', lineEx.includes('分寸线'), true);
check('专属档仍带露骨硬线', /不写任何露骨内容/.test(lineEx), true);
check('非 owner 专属档恒空', buildOwnerBondLine(95, { owner: false, stage: 'exclusive' }), '');

console.log('== 生产源码接线 ==');
// 2026-12-15：buildEmotionLine 的真身已搬进 src/emotion-domain.js（bridge.js 里那份不含 owner 接线），
// 原来的 hasBoundary 锚点「// 心念注入」只存在于 bridge.js 那一份，切出来的是空接线 →
// 五条接线断言全红。改成从 emotion-domain.js 取，并按大括号配平切完整函数体
// （按「下一个顶层 function」切会带进函数外代码，vm 会报 Illegal return statement）。
const emotionSrc = fs.readFileSync(path.join(root, 'src/emotion/emotion-domain.js'), 'utf8');
function braceBlockFrom(src, marker) {
  const i = src.indexOf(marker);
  assert.ok(i >= 0, `切取失败，锚点漂移：${marker}`);
  const j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k += 1) {
    if (src[k] === '{') depth += 1;
    else if (src[k] === '}') { depth -= 1; if (depth === 0) return src.slice(i, k + 1); }
  }
  return src.slice(i);
}
const fnSrc = braceBlockFrom(emotionSrc, 'function buildEmotionLine(');
check('切到 buildEmotionLine 真身（含 bondStage 接线）', fnSrc.includes('bondStageStore.evaluate'), true);
check('接线含 bondStageStore.evaluate', fnSrc.includes('bondStageStore.evaluate'), true);
check('接线把 stage 传进 buildOwnerBondLine', /buildOwnerBondLine\(bondScore,\s*\{[^}]*stage:/.test(fnSrc), true);
check('接线接入负向基调裁决', fnSrc.includes('resolveNegativeBondStage'), true);
check('接线把好感度传进负向裁决', /resolveNegativeBondStage\(\{[^}]*affinityScore/.test(fnSrc), true);
check('接线去掉了 allowsWarmth 硬闸', /if \(isOwnerPrivateKey\(key\)\) \{/.test(fnSrc), true);

console.log(`\n全部通过（${pass} 项断言）。`);
