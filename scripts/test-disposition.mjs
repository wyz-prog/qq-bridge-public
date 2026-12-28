// 性情沉淀层（nurture）回归测试：临时目录隔离，不碰生产 state。
// 测真实源码（import src/disposition-lib.js），验证"后天影响"的核心机制。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DISPOSITION_DEFAULTS, AXES, resolveDispositionConfig,
  loadDisposition, applyEmotionEvents, buildDispositionLine,
  describeDisposition, resetDisposition
} from '../src/disposition-lib.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
let pass = 0, fail = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`); }
};
const truthy = (name, v) => check(name, !!v, true);
const makeDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'disp-test-'));
const at = 1795250000000;

console.log('\n=== 1. 配置解析 ===');
{
  const d = resolveDispositionConfig({});
  check('默认开启', d.enabled, true);
  check('默认步长 0.03', d.step, 0.03);
  check('关闭开关生效', resolveDispositionConfig({ socialV2: { disposition: { enabled: false } } }).enabled, false);
  check('异常步长回默认', resolveDispositionConfig({ socialV2: { disposition: { step: -5 } } }).step, 0.03);
  check('minEvidence 至少 1', resolveDispositionConfig({ socialV2: { disposition: { minEvidence: 0 } } }).minEvidence, 1);
}

console.log('\n=== 2. 空库 / 损坏文件不崩 ===');
{
  const dir = makeDir();
  const st = loadDisposition(dir);
  check('六维齐全', Object.keys(st.axes).length, 6);
  check('初始全基线', st.axes.guard.value, 0.5);
  fs.writeFileSync(path.join(dir, 'disposition.json'), '{坏掉的json');
  check('损坏文件退回基线', loadDisposition(dir).axes.trust.value, 0.5);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== 3. 单次攻击：不会立刻改口（minEvidence 闸）===');
{
  const dir = makeDir();
  applyEmotionEvents(dir, [{ type: 'attack', strength: 1 }], { at });
  const st = loadDisposition(dir);
  truthy('guard 上升', st.axes.guard.value > 0.5);
  truthy('tenderness 下降', st.axes.tenderness.value < 0.5);
  check('单次evidence=1', st.axes.guard.evidence, 1);
  check('单次不注入（证据不足）', buildDispositionLine(dir), '');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== 4. 攒够证据才显形 ===');
{
  const dir = makeDir();
  const dcfg = { ...DISPOSITION_DEFAULTS, minEvidence: 3 };
  // 三次 comfort，间隔大于窗口（各自独立），把 tenderness 推上去
  applyEmotionEvents(dir, [{ type: 'comfort', strength: 1 }], { dcfg, at });
  applyEmotionEvents(dir, [{ type: 'comfort', strength: 1 }], { dcfg, at: at + 7200000 });
  applyEmotionEvents(dir, [{ type: 'comfort', strength: 1 }], { dcfg, at: at + 14400000 });
  const st = loadDisposition(dir, dcfg);
  check('三次后 evidence=3', st.axes.tenderness.evidence, 3);
  truthy('tenderness 明显上升', st.axes.tenderness.value > 0.57);
  const line = buildDispositionLine(dir, dcfg);
  truthy('三次后注入非空', line.length > 0);
  truthy('注入含"肯撒娇服软"', line.includes('肯撒娇服软'));
  truthy('注入是第一人称口吻', line.includes('你待人的感觉有点变了'));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== 5. 重复递减（不三次一模一样）===');
{
  const dirA = makeDir(), dirB = makeDir();
  const dcfg = { ...DISPOSITION_DEFAULTS, dampPerRepeat: 0.6, repeatWindowMs: 1800000 };
  // A：三次 attack 都在 30 分钟窗口内
  applyEmotionEvents(dirA, [{ type: 'attack', strength: 1 }], { dcfg, at });
  applyEmotionEvents(dirA, [{ type: 'attack', strength: 1 }], { dcfg, at: at + 60000 });
  applyEmotionEvents(dirA, [{ type: 'attack', strength: 1 }], { dcfg, at: at + 120000 });
  // B：三次 attack 间隔很久（每次都当第一次）
  applyEmotionEvents(dirB, [{ type: 'attack', strength: 1 }], { dcfg, at });
  applyEmotionEvents(dirB, [{ type: 'attack', strength: 1 }], { dcfg, at: at + 7200000 });
  applyEmotionEvents(dirB, [{ type: 'attack', strength: 1 }], { dcfg, at: at + 14400000 });
  const gA = loadDisposition(dirA, dcfg).axes.guard.value;
  const gB = loadDisposition(dirB, dcfg).axes.guard.value;
  truthy(`连续重复的冲击小于分散的 (${gA.toFixed(3)} < ${gB.toFixed(3)})`, gA < gB);
  // 第三次单独看增量应该远小于第一次
  const dirC = makeDir();
  const r1 = applyEmotionEvents(dirC, [{ type: 'attack', strength: 1 }], { dcfg, at });
  const r3 = applyEmotionEvents(dirC, [{ type: 'attack', strength: 1 }], { dcfg, at: at + 60000 });
  truthy('第一次冲击 > 第三次', Math.abs(r1.touched[0].delta) > Math.abs(r3.touched[0].delta));
  fs.rmSync(dirA, { recursive: true, force: true });
  fs.rmSync(dirB, { recursive: true, force: true });
  fs.rmSync(dirC, { recursive: true, force: true });
}

console.log('\n=== 6. 封顶 + 极慢回归基线（不会变成另一个人）===');
{
  const dir = makeDir();
  const dcfg = { ...DISPOSITION_DEFAULTS, minEvidence: 1 };
  // 连推 200 次，验证封顶
  let t = at;
  for (let i = 0; i < 200; i++) applyEmotionEvents(dir, [{ type: 'attack_dirty', strength: 1.5 }], { dcfg, at: t + i * 3600000 });
  const g = loadDisposition(dir, dcfg).axes.guard.value;
  truthy(`guard 封顶 <= 0.92 (${g.toFixed(3)})`, g <= 0.9200001);
  // 放 30 天后读一次（drift 只在 apply 时计算，这里用一次无害事件触发）
  const before = g;
  applyEmotionEvents(dir, [], { dcfg, at: t + 200 * 3600000 + 30 * 86400000 });
  const after = loadDisposition(dir, dcfg).axes.guard.value;
  truthy(`30 天回归一点但不翻脸 (${before.toFixed(3)}→${after.toFixed(3)})`, after < before && after > 0.7);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== 6b. 六维都有真实信号源（无死维度）===');
{
  const dir = makeDir();
  applyEmotionEvents(dir, [{ type: 'comfort', strength: 1 }], { at });
  const st = loadDisposition(dir);
  truthy('comfort 也推动 playfulness', st.axes.playfulness.value > 0.5);
  check('playfulness 拿到证据', st.axes.playfulness.evidence, 1);
  fs.rmSync(dir, { recursive: true, force: true });
  // 2026-11-27 新增两维：被呛会敏感、被哄会长好奇——都必须真的动，否则就是死维度
  const dir2 = makeDir();
  applyEmotionEvents(dir2, [{ type: 'attack', strength: 1 }], { at });
  truthy('attack 推高敏感', loadDisposition(dir2).axes.sensitivity.value > 0.5);
  applyEmotionEvents(dir2, [{ type: 'comfort', strength: 1 }], { at: at + 7200000 });
  truthy('comfort 推高好奇', loadDisposition(dir2).axes.curiosity.value > 0.5);
  fs.rmSync(dir2, { recursive: true, force: true });
}

console.log('\n=== 7. 未知事件忽略 / 关闭开关不写 ===');
{
  const dir = makeDir();
  applyEmotionEvents(dir, [{ type: 'unknown_xyz', strength: 1 }], { at });
  check('未知事件不改任何维度', loadDisposition(dir).axes.guard.evidence, 0);
  const off = { ...DISPOSITION_DEFAULTS, enabled: false };
  applyEmotionEvents(dir, [{ type: 'attack', strength: 1 }], { dcfg: off, at });
  check('关闭时不写盘', loadDisposition(dir).axes.guard.value, 0.5);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== 8. 只注入最偏的 2 个维度 ===');
{
  const dir = makeDir();
  const dcfg = { ...DISPOSITION_DEFAULTS, minEvidence: 1, injectTopN: 2 };
  // 堆 comfort 让 tenderness 明显偏高（间隔拉大避免重复递减），堆 attack 让 guard 明显偏高
  for (let i = 0; i < 8; i++) {
    applyEmotionEvents(dir, [{ type: 'comfort', strength: 1 }], { dcfg, at: at + i * 7200000 });
  }
  for (let i = 0; i < 8; i++) {
    applyEmotionEvents(dir, [{ type: 'attack', strength: 1 }], { dcfg, at: at + (8 + i) * 7200000 });
  }
  const line = buildDispositionLine(dir, dcfg);
  truthy('注入非空', line.length > 0);
  const segs = line.split('你待人的感觉有点变了：')[1]?.split('。')[0]?.split('；') || [];
  truthy(`最多 2 段（实际 ${segs.length}）`, segs.length >= 1 && segs.length <= 2);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== 9. 管理员视图 / 重置 ===');
{
  const dir = makeDir();
  const dcfg = { ...DISPOSITION_DEFAULTS, minEvidence: 1 };
  applyEmotionEvents(dir, [{ type: 'comfort', strength: 1 }], { dcfg, at });
  const desc = describeDisposition(dir, dcfg);
  check('视图六维', Object.keys(desc.axes).length, 6);
  truthy('视图带 deviation', typeof desc.axes.tenderness.deviation === 'number');
  const r = resetDisposition(dir, ['tenderness'], { dcfg, note: '测试重置' });
  check('重置成功', r.ok, true);
  check('维度回基线', loadDisposition(dir, dcfg).axes.tenderness.value, 0.5);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== 10. 日常底噪（chatBoost）按天限额，不会越聊越推不动 ===');
{
  const dir = makeDir();
  const dcfg = { ...DISPOSITION_DEFAULTS, minEvidence: 1 };
  // 同一天连聊 10 轮：只应计 2 次，且第 2 次与第 1 次增量相同（不吃 repeat damp）
  const r1 = applyEmotionEvents(dir, [{ type: 'chatBoost', strength: 1 }], { dcfg, at });
  const r2 = applyEmotionEvents(dir, [{ type: 'chatBoost', strength: 1 }], { dcfg, at: at + 60000 });
  for (let i = 3; i <= 10; i++) applyEmotionEvents(dir, [{ type: 'chatBoost', strength: 1 }], { dcfg, at: at + i * 60000 });
  const t1 = r1.touched.find((x) => x.axis === 'tenderness')?.delta;
  const t2 = r2.touched.find((x) => x.axis === 'tenderness')?.delta;
  check('第 2 次增量 = 第 1 次（不吃 damp）', t2, t1);
  const st = loadDisposition(dir, dcfg);
  check('同一天 evidence 只累计 2 次', st.axes.tenderness.evidence, 2);
  truthy(`一天 10 轮后真的往前挪了 (${st.axes.tenderness.value.toFixed(4)})`, st.axes.tenderness.value > 0.51);
  // 隔一天再聊：限额重置，又能计 2 次
  applyEmotionEvents(dir, [{ type: 'chatBoost', strength: 1 }], { dcfg, at: at + 86400000 });
  check('跨天后 evidence 继续长', loadDisposition(dir, dcfg).axes.tenderness.evidence, 3);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
