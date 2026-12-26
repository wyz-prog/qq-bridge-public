// 对方情绪余温状态账测试（2026-11-19）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPeerEmotionState, decay, resolvePeerStateConfig, PEER_STATE_DEFAULTS } from '../src/peer-emotion-state-lib.js';

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
  console.log(`  ✓ ${label}`);
}
function close(a, b, tol, label) {
  assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} vs ${b}`);
  passed++;
  console.log(`  ✓ ${label}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'peerstate-'));
const NOW = 1_700_000_000_000;

console.log('── 半衰期公式（含 02:55 反刍加时）──');
const noRumination = { ...PEER_STATE_DEFAULTS, ruminationBoost: 0 };
close(decay(8, NOW, NOW, 4 * 3600e3, noRumination), 8, 0.001, 'elapsed=0 不衰减');
close(decay(8, NOW, NOW + 4 * 3600e3, 4 * 3600e3, noRumination), 4, 0.001, '纯衰减：一个半衰期→减半（反刍关）');
ok(decay(8, NOW, NOW + 4 * 3600e3, 4 * 3600e3) > 4, '反刍开：高强度一个半衰期退不到一半（退得慢）');
ok(decay(8, NOW, NOW + 4 * 3600e3, 8 * 3600e3) > decay(8, NOW, NOW + 4 * 3600e3, 2 * 3600e3), '长半衰期退得慢');

console.log('── 配置解析 ──');
const parsed = resolvePeerStateConfig({ socialV2: { peerEmotionState: { staleDays: 2, minShow: 5 } } });
ok(parsed.staleDays === 2 && parsed.minShow === 5, 'config 覆盖生效');
ok(resolvePeerStateConfig({}).file === PEER_STATE_DEFAULTS.file, '缺省 file 正确');
// 衰减曲线用低阈值实例（minShow=1），避免被注入阈值截断；注入阈值另测。
// riseTau 设为 1ms≈瞬时——本测试验的是「余温基础」（衰减/融合/隔离），
// 渐起(rise)与反扑(rebound)行为由 test-peer-emotion-dynamics 专门覆盖，别在这里绑死。
const cfg = { ...PEER_STATE_DEFAULTS, file: 'peerstate-low.json', minShow: 1, staleDays: 2, riseTauMs: 1, riseTauStrongMs: 1 };

console.log('── 余温融合（核心）──');
const st = createPeerEmotionState(tmp, cfg);
// 第一句：发火（ anger 半衰期 4h，强度 8）。tau=1ms，先推进 10s 让它渐起到位再断言。
st.observe('10001', { key: 'anger', intensity: 8, halfLifeMs: 4 * 3600e3 }, NOW);
close(st.current('10001', NOW + 10e3).intensity, 8, 0.01, '渐起到位→强度 8');
// 30 分钟后：平静话没新情绪，余温仍在（没被抹掉）
const halfHour = NOW + 30 * 60e3;
const curHalf = st.current('10001', halfHour);
ok(curHalf && curHalf.key === 'anger', '30min 后余温仍在（不被平静话抹掉）');
ok(curHalf.intensity > 6 && curHalf.intensity < 8, '30min 后有所衰减但未归零');
// 4 小时后：退到一个半衰期（反刍加时下退不到一半，仍可见）
ok(st.current('10001', NOW + 4 * 3600e3).intensity > 4, '4h 后仍有余温（反刍加时，退得慢）');

console.log('── 负面余温比正面久 ──');
st.observe('10002', { key: 'joy', intensity: 8, halfLifeMs: 2 * 3600e3 }, NOW); // joy 半衰期 2h
const negAfter = st.current('10001', NOW + 4 * 3600e3).intensity;
st.current('10002', NOW + 10e3); // 让 joy 也渐起到位（写回）
const posAfter = st.current('10002', NOW + 4 * 3600e3).intensity;
ok(negAfter > posAfter, '同样 4h 后，愤怒余温 > 开心余温（负面惯性更强）');

console.log('── 新情绪覆盖 + 加温 ──');
st.observe('10001', { key: 'joy', intensity: 6, halfLifeMs: 2 * 3600e3 }, NOW + 5 * 3600e3);
ok(st.current('10001', NOW + 5 * 3600e3 + 10e3).intensity >= 5, '新情绪进入后仍有读数');

console.log('── 跨 QQ 隔离 ──');
st.observe('10003', { key: 'sadness', intensity: 7, halfLifeMs: 8 * 3600e3 }, NOW);
ok(st.current('10001', NOW + 10e3) !== null && st.current('10003', NOW + 10e3).key === 'sadness', '不同 QQ 各自独立');

console.log('── 余温注入行 ──');
const line = st.buildResidualLine('10005', { key: 'anger' }, NOW); // 10005 无记录
ok(line === '', '无余温→空串');
st.observe('10006', { key: 'anger', intensity: 8, halfLifeMs: 4 * 3600e3 }, NOW);
const line2 = st.buildResidualLine('10006', { key: 'sadness' }, NOW + 60e3); // 本句读 sadness，但余温是 anger
ok(line2.includes('气头上'), '本句情绪≠余温→注入余温提示');
ok(!line2.includes('anger'), '注入行不暴露内部 key');
const line3 = st.buildResidualLine('10006', { key: 'anger' }, NOW + 60e3); // 本句就是 anger
ok(line3 === '', '本句=余温同一情绪→不重复注入');

console.log('── 落盘 + GC ──');
ok(fs.existsSync(path.join(tmp, cfg.file)), '状态文件已落盘');
const raw = JSON.parse(fs.readFileSync(path.join(tmp, cfg.file), 'utf8'));
ok(raw.peers && Object.keys(raw.peers).length >= 3, '多个 QQ 条目已持久化');
st.clear('10001');
ok(st.current('10001', NOW) === null, 'clear 单个 QQ 生效');
st.clear();
ok(st.current('10003', NOW) === null, 'clear 全部生效');
// GC：过期条目
st.observe('20001', { key: 'joy', intensity: 8, halfLifeMs: 2 * 3600e3 }, NOW);
st.gc(); // 用真实 Date.now()（远大于 NOW）→ 应被清
ok(st.current('20001', Date.now()) === null, 'GC 清除过期条目');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n✓ 对方情绪余温账全部通过：${passed} 项断言`);
