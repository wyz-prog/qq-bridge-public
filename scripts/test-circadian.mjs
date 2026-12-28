// 昼夜节律（困倦曲线）测试
//
// 口径（2026-10-30 老大二次定稿）：她是「熬夜鱼」，正常该疲惫的时间是**凌晨 2 点左右**，
// 这里的"疲惫时间"= 她最困、该去睡的时点，所以 2 点本身就是曲线峰值。要满足：
//   · 23 点~0 点还在正常聊天区间，不能被判「困到不想接话」；
//   · 1 点压线，2 点见顶（>=90），3 点后才回落；
//   · 3~7 点整夜仍很困（中途叫醒是懵的），上午回血慢，中午到下午最精神。

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

import {
  CIRCADIAN_FATIGUE,
  circadianFatigueTarget,
  resolveEmotionConfig
} from '../src/emotion/emotion-lib.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
// 2026-12-16：曲线与注释已从 emotion-lib.js 拆到 emotion-core.js（emotion-lib 只剩 re-export），
// 只读 emotion-lib.js 会找不到注释而假红。这里把两处拼起来，抗后续再拆。
const source = ['src/emotion/emotion-lib.js', 'src/emotion/emotion-core.js']
  .map((p) => fs.readFileSync(path.join(ROOT, p), 'utf8'))
  .join('\n');

// 固定某天，只改时分，避免跨日干扰
const at = (h, m = 0) => new Date(2026, 9, 30, h, m, 0, 0).getTime();
const f = (h, m = 0) => Math.round(circadianFatigueTarget(at(h, m), null));
const RELUCTANCE_FATIGUE = resolveEmotionConfig({}).reluctance.fatigue; // 默认 70

console.log('\n[1] 曲线形状');
check('曲线是 24 个 0~100 的数', () => {
  assert.strictEqual(CIRCADIAN_FATIGUE.length, 24);
  for (const v of CIRCADIAN_FATIGUE) assert.ok(Number.isFinite(v) && v >= 0 && v <= 100, `异常值 ${v}`);
});

console.log('\n[2] 熬夜鱼口径：深夜不该"该睡了"');
check(`23 点还不到疲惫阈值（${f(23)} < ${RELUCTANCE_FATIGUE}）`, () => {
  assert.ok(f(23) < RELUCTANCE_FATIGUE, `23 点 ${f(23)}，被当成该困了`);
});
check(`0 点仍在聊天区间（${f(0)} < ${RELUCTANCE_FATIGUE}）`, () => {
  assert.ok(f(0) < RELUCTANCE_FATIGUE);
});
check(`1 点压线但还没越线（${f(1)} < ${RELUCTANCE_FATIGUE}）`, () => {
  assert.ok(f(1) < RELUCTANCE_FATIGUE, `1 点 ${f(1)} 就跨阈值了，熬夜鱼不该这么早闭嘴`);
});

console.log('\n[3] 疲惫时间落在凌晨 2 点（2 点本身就是峰值）');
check(`2 点是全天最高（${f(2)}）`, () => {
  const peak = Math.max(...CIRCADIAN_FATIGUE);
  assert.strictEqual(CIRCADIAN_FATIGUE.indexOf(peak), 2, `峰值落在 ${CIRCADIAN_FATIGUE.indexOf(peak)} 点，不是 2 点`);
  assert.ok(f(2) >= 90, `2 点只有 ${f(2)}，不够困`);
});
check(`3 点开始回落（${f(3)} <= ${f(2)} 且 4~7 点仍 >= 75）`, () => {
  assert.ok(f(3) <= f(2), '3 点不该比 2 点还困');
  for (let h = 4; h <= 7; h++) assert.ok(f(h) >= 75, `${h} 点掉到 ${f(h)}，整夜应该是懵的`);
});
check(`跨阈值发生在 1:00~2:00 之间（不是 23 点，也不是 4 点）`, () => {
  let cross = null;
  for (let m = 0; m < 120; m++) {
    const h = 1 + Math.floor(m / 60);
    if (f(h, m % 60) >= RELUCTANCE_FATIGUE) { cross = `${h}:${String(m % 60).padStart(2, '0')}`; break; }
  }
  assert.ok(cross !== null, '1~2 点这一整段都没跨过阈值');
});
check(`23 点整点到 0:59，全程没跨阈值`, () => {
  for (let m = 0; m < 120; m += 15) {
    const h = 23 + Math.floor(m / 60);
    const mm = m % 60;
    assert.ok(f(h % 24, mm) < RELUCTANCE_FATIGUE, `${h % 24}:${String(mm).padStart(2, '0')} 超了`);
  }
});

console.log('\n[4] 峰值与白天');
check(`2 点是峰值、不是 4~5 点（${f(2)} / ${f(4)} / ${f(5)}）`, () => {
  assert.ok(f(2) > f(4) && f(2) > f(5), '峰值应该在 2 点，4~5 点只能低于它');
});
check(`12~17 点最精神（全部 < 35）`, () => {
  for (let h = 12; h <= 17; h++) assert.ok(f(h) < 35, `${h} 点 ${f(h)} 偏高`);
});
check(`22 点→凌晨 2 点单调递增（不会忽高忽低）`, () => {
  for (let h = 22; h < 26; h++) {
    const a = f(h % 24);
    const b = f((h + 1) % 24);
    assert.ok(a < b, `${h % 24}→${(h + 1) % 24} 没递增`);
  }
});

console.log('\n[5] 配置与开关');
check('config 里给 24 个数就覆盖默认曲线', () => {
  const custom = new Array(24).fill(50);
  custom[3] = 99;
  // 层级：config.socialV2.emotion.circadian（resolveEmotionConfig 就是这个口径）
  const ecfg = resolveEmotionConfig({ socialV2: { emotion: { circadian: { hours: custom } } } });
  const v = circadianFatigueTarget(at(3), ecfg);
  assert.strictEqual(Math.round(v), 99);
});
check('circadian.enabled=false → 返回 null（完全交给事件驱动）', () => {
  const ecfg = resolveEmotionConfig({ socialV2: { emotion: { circadian: { enabled: false } } } });
  assert.strictEqual(circadianFatigueTarget(at(3), ecfg), null);
});
check('插值是连续的（整点之间不跳变）', () => {
  const a = f(1, 0);
  const b = f(1, 30);
  const c = f(2, 0);
  assert.ok(b > a && b < c, `1:00 ${a} / 1:30 ${b} / 2:00 ${c} 不单调`);
});
check('源码注释已同步新口径（峰值在 2 点）', () => {
  assert.ok(!/23 点后开始爬/.test(source), '还留着旧注释');
  assert.ok(/凌晨 2 点/.test(source), '注释里应写明新口径');
  assert.ok(/2 点 94|2 点见顶/.test(source), '注释里应写明 2 点是峰值');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
console.log(`参考：阈值 ${RELUCTANCE_FATIGUE} · 23:00=${f(23)} 01:00=${f(1)} 02:00=${f(2)} 02:30=${f(2, 30)} 05:00=${f(5)}`);
process.exit(fail === 0 ? 0 : 1);
