// 对方情绪动力学测试（2026-11-19 02:55）：渐起 + 反刍慢退 + 反扑收敛
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPeerEmotionState, decay, rise, resolvePeerStateConfig, PEER_STATE_DEFAULTS } from '../src/peer-emotion-state-lib.js';

let passed = 0;
function ok(cond, label) { assert.ok(cond, label); passed++; console.log(`  ✓ ${label}`); }
function close(a, b, tol, label) { assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} vs ${b}`); passed++; console.log(`  ✓ ${label}`); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'emodyn-'));
const NOW = 1_700_000_000_000;
// 测试用配置：半衰期缩短便于快速验证，tau 也缩短（否则要等几小时）
const cfg = {
  ...PEER_STATE_DEFAULTS, file: 'dyn.json', minShow: 1, staleDays: 3,
  riseTauMs: 1000, riseTauStrongMs: 4000, hardAt: 7,
  reboundAt: 0.55, reboundGain: 0.45, reboundDecay: 0.6, reboundMax: 3,
};

console.log('── 渐起 rise（来得慢，不瞬时拉满）──');
const st = createPeerEmotionState(tmp, cfg);
st.observe('10001', { key: 'anger', intensity: 8, halfLifeMs: 4 * 3600e3 }, NOW);
const t0 = st.current('10001', NOW).intensity;
ok(t0 < 8, '刚读到强情绪→不是瞬时拉满（还在渐起）');
ok(t0 > 0, '但已经开始升起（不是 0）');
const t1s = st.current('10001', NOW + 1000).intensity;
ok(t1s > t0, '1 秒后继续升');
const tFull = st.current('10001', NOW + 20000).intensity;
close(tFull, 8, 0.5, '足够久后→逼近目标 8');
// 强情绪 rise 更慢（用独立实例，比相同时间内的「剩余差距」，避免顺序污染）
const stWeak = createPeerEmotionState(tmp, { ...cfg, file: 'dynWeak.json' });
const stStrong = createPeerEmotionState(tmp, { ...cfg, file: 'dynStrong.json' });
stWeak.observe('w', { key: 'joy', intensity: 4, halfLifeMs: 2 * 3600e3 }, NOW);   // 弱：tau=1000
stStrong.observe('s', { key: 'anger', intensity: 8, halfLifeMs: 4 * 3600e3 }, NOW); // 强：tau=4000
// 各查 1 秒后的完成度：(当前-起点)/(目标-起点)，起点=目标的30%
const weakDone = (stWeak.current('w', NOW + 1000).intensity - 1.2) / (4 - 1.2);
const strongDone = (stStrong.current('s', NOW + 1000).intensity - 2.4) / (8 - 2.4);
ok(weakDone > strongDone, `强情绪渐起更慢（1s 完成度 弱${weakDone.toFixed(2)} > 强${strongDone.toFixed(2)}）`);

console.log('── 反刍慢退（退得慢，强度越高越黏）──');
const sA = createPeerEmotionState(tmp, { ...cfg, file: 'decayA.json' });
const sB = createPeerEmotionState(tmp, { ...cfg, file: 'decayB.json' });
sA.observe('1', { key: 'sadness', intensity: 8, halfLifeMs: 3600e3 }, NOW);
sB.observe('2', { key: 'sadness', intensity: 3, halfLifeMs: 3600e3 }, NOW);
// 先让两者都升到目标
const aFull = sA.current('1', NOW + 30000).intensity;
const bFull = sB.current('2', NOW + 30000).intensity;
const aLater = sA.current('1', NOW + 30000 + 3600e3).intensity;
const bLater = sB.current('2', NOW + 30000 + 3600e3).intensity;
ok(aLater / aFull > bLater / bFull, '高强度情绪退得更慢（反刍加时）');
ok(decay(8, NOW, NOW + 3600e3, 3600e3, cfg) > 8 * 0.5, '反刍加时后半衰期>基准（退不到一半）');

console.log('── 反扑 rebound（人的情绪反扑，收敛不横跳）──');
const st3 = createPeerEmotionState(tmp, { ...cfg, file: 'reb.json' });
st3.observe('30001', { key: 'anger', intensity: 9, halfLifeMs: 30 * 60e3 }, NOW);
st3.current('30001', NOW + 30000); // 升到峰值
// 退到中段（低于峰值 55%）：9 * 0.5^(t/hl_eff)，反刍加时 hl≈30min*1.5=45min，退到<5 约需 40min
const midT = NOW + 45 * 60e3;
const midLevel = st3.current('30001', midT).intensity;
ok(midLevel < 9 * cfg.reboundAt, `已退到中段（${midLevel.toFixed(1)}<4.95）`);
// 同类信号再刺激 → 触发反扑
const before = midLevel;
st3.observe('30001', { key: 'anger', intensity: 6, halfLifeMs: 30 * 60e3 }, midT);
const after = st3.current('30001', midT + 20000).intensity; // 给渐起时间
ok(after > before, `反扑抬升（${before.toFixed(1)}→${after.toFixed(1)}）`);
// 反扑幅度递减：第二次反扑的抬升应小于第一次
st3.current('30001', midT + 90 * 60e3); // 再退到中段
const before2 = st3.current('30001', midT + 90 * 60e3).intensity;
st3.observe('30001', { key: 'anger', intensity: 6, halfLifeMs: 30 * 60e3 }, midT + 90 * 60e3);
const after2 = st3.current('30001', midT + 90 * 60e3 + 20000).intensity;
ok((after2 - before2) < (after - before), '第二次反扑幅度 < 第一次（逐次递减→收敛）');
// 次数封顶：连扑多次后不再反扑
for (let i = 0; i < 6; i++) {
  const t = midT + (150 + i * 90) * 60e3;
  st3.observe('30001', { key: 'anger', intensity: 6, halfLifeMs: 30 * 60e3 }, t);
}
const rawRec = JSON.parse(fs.readFileSync(path.join(tmp, 'reb.json'), 'utf8')).peers['30001'].emotions.anger;
ok(rawRec.rebounds <= cfg.reboundMax, `反扑次数封顶 ≤${cfg.reboundMax}（实际 ${rawRec.rebounds}）`);

console.log('── 反扑注入行（同情绪也显示，带窗口）──');
const st5 = createPeerEmotionState(tmp, { ...cfg, file: 'rebline.json' });
st5.observe('70001', { key: 'anger', intensity: 9, halfLifeMs: 30 * 60e3 }, NOW);
st5.current('70001', NOW + 30000);
st5.current('70001', NOW + 45 * 60e3); // 退到中段
// 同类刺激触发反扑
st5.observe('70001', { key: 'anger', intensity: 6, halfLifeMs: 30 * 60e3 }, NOW + 45 * 60e3);
const reboundLine = st5.buildResidualLine('70001', { key: 'anger' }, NOW + 45 * 60e3 + 30000);
ok(reboundLine.includes('反扑'), '反扑行触发（本句同情绪也显示）');
ok(!reboundLine.includes('anger'), '反扑行不暴露内部 key');
const expiredLine = st5.buildResidualLine('70001', { key: 'anger' }, NOW + 45 * 60e3 + 5 * 60e3);
ok(!expiredLine.includes('反扑'), '反扑窗口过期后不再显示');

console.log('── 反扑只在同类触发 ──');
const st4 = createPeerEmotionState(tmp, { ...cfg, file: 'reb2.json' });
st4.observe('40001', { key: 'anger', intensity: 9, halfLifeMs: 30 * 60e3 }, NOW);
st4.observe('40001', { key: 'joy', intensity: 8, halfLifeMs: 2 * 3600e3 }, NOW + 30000);
// 不同情绪并存，anger 不该被 joy 触发反扑
const angerRec = JSON.parse(fs.readFileSync(path.join(tmp, 'reb2.json'), 'utf8')).peers['40001'].emotions.anger;
ok(angerRec.rebounds === 0, '别的情绪不触发 anger 反扑（只同类）');

console.log('── 旧目标不复活（2026-11-27 修）──');
const st6 = createPeerEmotionState(tmp, { ...cfg, file: 'stale.json' });
// 读到 9 分后就没有新消息，risingAt 永远停在当时的时刻
st6.observe('80001', { key: 'anger', intensity: 9, halfLifeMs: 30 * 60e3 }, NOW);
const dayLater = st6.current('80001', NOW + 24 * 3600e3);
ok(dayLater === null || dayLater.intensity < 1, `一天后余温应退净（实际 ${dayLater ? dayLater.intensity.toFixed(2) : 'null'}）`);

console.log('── 接口兼容 / 落盘 / GC ──');
ok(st.current('99999', NOW) === null, '无记录→null');
ok(st.observe('', { key: 'anger' }, NOW) === null, '空 QQ→null');
ok(st.observe('1', null, NOW) === null, '空读数→null');
ok(fs.existsSync(path.join(tmp, cfg.file)), '状态文件落盘');
// 旧格式兼容：手写一条旧账
const legacy = { version: 1, updatedAt: NOW, peers: { '50001': { emotions: { joy: { intensity: 7, at: NOW, halfLifeMs: 2 * 3600e3 } }, lastAt: NOW } } };
fs.writeFileSync(path.join(tmp, 'legacy.json'), JSON.stringify(legacy));
const stL = createPeerEmotionState(tmp, { ...cfg, file: 'legacy.json' });
const legacyCur = stL.current('50001', NOW + 1000);
ok(legacyCur && legacyCur.intensity > 0, '旧账格式能读（不丢历史余温）');
stL.clear('50001');
ok(stL.current('50001', NOW) === null, 'clear 生效');
// GC
st.observe('60001', { key: 'joy', intensity: 5, halfLifeMs: 2 * 3600e3 }, NOW);
st.gc(); // 用真实 now → NOW 的条目过期
ok(st.current('60001', Date.now()) === null, 'GC 清过期条目');

console.log('── 配置解析 ──');
const parsed = resolvePeerStateConfig({ socialV2: { peerEmotionState: { riseTauMs: 2000, reboundGain: 0.3 } } });
ok(parsed.riseTauMs === 2000 && parsed.reboundGain === 0.3, 'config 覆盖生效');
ok(resolvePeerStateConfig({}).file === PEER_STATE_DEFAULTS.file, '缺省值正确');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n✓ 情绪动力学全部通过：${passed} 项断言`);
